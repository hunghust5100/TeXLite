import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { PROJECT_TEMPLATES, type TemplateId } from './templates/index.js';

export interface FileTreeNode {
  name: string;
  path: string; // POSIX relative path inside src/
  type: 'file' | 'folder';
  size?: number;
  kind?: 'text' | 'image' | 'binary';
  children?: FileTreeNode[];
}

const TEXT_EXTENSIONS = new Set([
  '.tex',
  '.bib',
  '.bst',
  '.cls',
  '.sty',
  '.dtx',
  '.ins',
  '.txt',
  '.md',
  '.json',
  '.csv',
  '.yaml',
  '.yml',
  '.cfg',
  '.def',
  '.clo',
]);

const IMAGE_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.svg',
]);

export function classifyFileKind(relPath: string): 'text' | 'image' | 'binary' {
  const ext = path.extname(relPath).toLowerCase();
  if (TEXT_EXTENSIONS.has(ext)) return 'text';
  if (IMAGE_EXTENSIONS.has(ext)) return 'image';
  return 'binary';
}

export function isTextFile(relPath: string): boolean {
  return classifyFileKind(relPath) === 'text';
}

export function getProjectRootDir(projectId: string): string {
  if (!/^[a-zA-Z0-9_-]+$/.test(projectId)) {
    throw new Error('Invalid project ID');
  }
  return path.join(config.projectsDir, projectId);
}

export function getProjectSrcDir(projectId: string): string {
  return path.join(getProjectRootDir(projectId), 'src');
}

export function getProjectBuildDir(projectId: string): string {
  return path.join(getProjectSrcDir(projectId), '.build');
}

export function normalizeRelPath(input: string): string {
  if (typeof input !== 'string') {
    throw new Error('Đường dẫn không hợp lệ.');
  }
  if (input.includes('\0')) {
    throw new Error('Đường dẫn chứa ký tự không hợp lệ.');
  }
  const replaced = input.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
  if (!replaced) {
    throw new Error('Đường dẫn không được để trống.');
  }
  const parts = replaced.split('/');
  for (const part of parts) {
    if (
      !part ||
      part === '.' ||
      part === '..' ||
      part.startsWith('.') ||
      /[<>:"|?*]/.test(part)
    ) {
      throw new Error(`Tên tệp/thư mục không hợp lệ: "${part}"`);
    }
  }
  return parts.join('/');
}

export function resolveSafeSrcPath(projectId: string, relPath: string): {
  relPath: string;
  absPath: string;
} {
  const normalized = normalizeRelPath(relPath);
  const srcDir = path.resolve(getProjectSrcDir(projectId));
  const absPath = path.resolve(srcDir, normalized);

  if (absPath !== srcDir && !absPath.startsWith(srcDir + path.sep)) {
    throw new Error('Đường dẫn vượt ra ngoài thư mục dự án.');
  }

  // Also check existing parent/target against symlink escape
  if (fs.existsSync(srcDir)) {
    const realSrc = fs.realpathSync(srcDir);
    let checkPath = absPath;
    while (!fs.existsSync(checkPath) && checkPath !== srcDir) {
      checkPath = path.dirname(checkPath);
    }
    if (fs.existsSync(checkPath)) {
      const realCheck = fs.realpathSync(checkPath);
      if (realCheck !== realSrc && !realCheck.startsWith(realSrc + path.sep)) {
        throw new Error('Phát hiện liên kết (symlink) vượt ra ngoài thư mục dự án.');
      }
    }
  }

  return { relPath: normalized, absPath };
}

export function initProjectWorkspace(projectId: string, templateId: TemplateId): void {
  const srcDir = getProjectSrcDir(projectId);
  const buildDir = getProjectBuildDir(projectId);
  fs.mkdirSync(srcDir, { recursive: true });
  fs.mkdirSync(buildDir, { recursive: true });

  const template = PROJECT_TEMPLATES[templateId] || PROJECT_TEMPLATES['vn-report-xelatex'];
  for (const file of template.files) {
    const { absPath } = resolveSafeSrcPath(projectId, file.path);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, file.content);
  }
}

export function removeProjectWorkspace(projectId: string): void {
  const rootDir = getProjectRootDir(projectId);
  if (fs.existsSync(rootDir)) {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
}

export function getProjectTree(projectId: string): FileTreeNode[] {
  const srcDir = getProjectSrcDir(projectId);
  if (!fs.existsSync(srcDir)) return [];

  function walk(dirAbs: string, relPrefix: string): FileTreeNode[] {
    const entries = fs.readdirSync(dirAbs, { withFileTypes: true });
    const nodes: FileTreeNode[] = [];

    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      if (entry.isSymbolicLink()) continue;

      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      const abs = path.join(dirAbs, entry.name);

      if (entry.isDirectory()) {
        nodes.push({
          name: entry.name,
          path: rel,
          type: 'folder',
          children: walk(abs, rel),
        });
      } else if (entry.isFile()) {
        const stat = fs.statSync(abs);
        nodes.push({
          name: entry.name,
          path: rel,
          type: 'file',
          size: stat.size,
          kind: classifyFileKind(rel),
        });
      }
    }

    nodes.sort((a, b) => {
      if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
      return a.name.localeCompare(b.name, 'vi');
    });

    return nodes;
  }

  return walk(srcDir, '');
}

export function getDirectorySizeBytes(dirPath: string): number {
  if (!fs.existsSync(dirPath)) return 0;
  let total = 0;
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const abs = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      total += getDirectorySizeBytes(abs);
    } else if (entry.isFile()) {
      total += fs.statSync(abs).size;
    }
  }
  return total;
}

export function writeFileAtomic(absPath: string, content: string | Buffer): void {
  const dir = path.dirname(absPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`,
  );
  fs.writeFileSync(tmpPath, content);
  fs.renameSync(tmpPath, absPath);
}

export function readTextFileSafe(projectId: string, relPath: string): string {
  const { absPath } = resolveSafeSrcPath(projectId, relPath);
  if (!fs.existsSync(absPath)) return '';
  return fs.readFileSync(absPath, 'utf8');
}
