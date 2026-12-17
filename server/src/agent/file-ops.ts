import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { wsHub } from '../collab/ws-hub.js';
import { yjsStore } from '../collab/yjs-store.js';
import { config } from '../config.js';
import { getProjectById } from '../db.js';
import {
  getDirectorySizeBytes,
  getProjectRootDir,
  getProjectTree,
  isTextFile,
  resolveSafeSrcPath,
  writeFileAtomic,
  type FileTreeNode,
} from '../files.js';

const ALLOWED_IMAGE_UPLOAD_EXTS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.svg',
  '.pdf',
  '.eps',
  '.bmp',
  '.tif',
  '.tiff',
]);

export interface ManifestFileEntry {
  path: string;
  kind: 'text' | 'image' | 'binary';
  size: number;
  sha256: string;
}

export interface PatchEdit {
  // Option 1: target string replacement
  target?: string;
  replacement: string;
  replaceAll?: boolean;
  // Option 2: 1-based inclusive line range replacement
  startLine?: number;
  endLine?: number;
}

export interface SearchMatch {
  file: string;
  line: number;
  text: string;
}

export function sha256Text(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

export function sha256Buffer(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function flattenFiles(nodes: FileTreeNode[]): FileTreeNode[] {
  const out: FileTreeNode[] = [];
  for (const node of nodes) {
    if (node.type === 'file') out.push(node);
    else if (node.children) out.push(...flattenFiles(node.children));
  }
  return out;
}

export function getProjectManifest(projectId: string) {
  const project = getProjectById(projectId);
  if (!project) throw new Error('Không tìm thấy đồ án.');

  const tree = getProjectTree(projectId);
  const flat = flattenFiles(tree);
  const files: ManifestFileEntry[] = [];

  for (const node of flat) {
    const { absPath } = resolveSafeSrcPath(projectId, node.path);
    if (node.kind === 'text') {
      const text = yjsStore.getEffectiveText(projectId, node.path);
      const buf = Buffer.from(text, 'utf8');
      files.push({
        path: node.path,
        kind: 'text',
        size: buf.length,
        sha256: sha256Buffer(buf),
      });
    } else {
      const buf = fs.readFileSync(absPath);
      files.push({
        path: node.path,
        kind: node.kind ?? 'binary',
        size: buf.length,
        sha256: sha256Buffer(buf),
      });
    }
  }

  return {
    projectId: project.id,
    name: project.name,
    compiler: project.compiler,
    mainFile: project.main_file,
    pdfVersion: project.pdf_version,
    lastCompileStatus: project.last_compile_status,
    files,
  };
}

export function readProjectTextFile(
  projectId: string,
  relPath: string,
  options: { startLine?: number; endLine?: number; numbered?: boolean } = {},
) {
  const { relPath: normalized, absPath } = resolveSafeSrcPath(projectId, relPath);
  if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) {
    throw new Error(`Không tìm thấy tệp "${normalized}".`);
  }
  if (!isTextFile(normalized)) {
    throw new Error(`"${normalized}" không phải tệp văn bản.`);
  }

  const fullText = yjsStore.getEffectiveText(projectId, normalized);
  const sha256 = sha256Text(fullText);
  const allLines = fullText.split(/\r?\n/);
  const totalLines = allLines.length;

  const startLine = Math.max(1, options.startLine ?? 1);
  const endLine = Math.min(totalLines, options.endLine ?? totalLines);
  const slice = allLines.slice(startLine - 1, endLine);

  const content = options.numbered
    ? slice.map((line, i) => `${startLine + i}: ${line}`).join('\n')
    : slice.join('\n');

  return {
    path: normalized,
    content,
    totalLines,
    startLine,
    endLine,
    sha256,
  };
}

export function writeProjectTextFile(
  projectId: string,
  relPath: string,
  content: string,
  options: { expectedSha256?: string } = {},
) {
  const { relPath: normalized, absPath } = resolveSafeSrcPath(projectId, relPath);
  if (!isTextFile(normalized)) {
    throw new Error(
      `"${normalized}" không phải phần mở rộng tệp văn bản được hỗ trợ (.tex, .bib, .cls, .sty, .txt, .md, ...).`,
    );
  }

  const existed = fs.existsSync(absPath);
  if (existed && options.expectedSha256) {
    const current = yjsStore.getEffectiveText(projectId, normalized);
    const actualSha = sha256Text(current);
    if (actualSha !== options.expectedSha256) {
      const err = new Error(
        `Xung đột phiên bản (sha256 mismatch): tệp "${normalized}" đã bị thay đổi. Hãy đọc lại tệp trước khi ghi.`,
      ) as Error & { statusCode?: number };
      err.statusCode = 409;
      throw err;
    }
  }

  const currentProjectSize = getDirectorySizeBytes(getProjectRootDir(projectId));
  const incomingBytes = Buffer.byteLength(content, 'utf8');
  const maxBytes = config.maxProjectSizeMb * 1024 * 1024;
  if (currentProjectSize + incomingBytes > maxBytes) {
    throw new Error(
      `Vượt quá dung lượng tối đa mỗi đồ án (${config.maxProjectSizeMb} MB).`,
    );
  }

  yjsStore.applyTextUpdate(projectId, normalized, content);

  if (!existed) {
    const tree = getProjectTree(projectId);
    wsHub.broadcastToProject(projectId, { type: 'fs:changed', tree });
  }

  return {
    path: normalized,
    created: !existed,
    sha256: sha256Text(content),
    totalLines: content.split(/\r?\n/).length,
  };
}

export function writeProjectBinaryFile(
  projectId: string,
  relPath: string,
  contentBase64: string,
) {
  const { relPath: normalized, absPath } = resolveSafeSrcPath(projectId, relPath);
  const ext = path.extname(normalized).toLowerCase();
  if (!ALLOWED_IMAGE_UPLOAD_EXTS.has(ext)) {
    throw new Error(
      `Định dạng "${ext || '(không có đuôi)'}" không được hỗ trợ cho upload ảnh. Hỗ trợ: ${Array.from(ALLOWED_IMAGE_UPLOAD_EXTS).join(', ')}.`,
    );
  }

  // Strip optional data URI prefix (e.g. data:image/png;base64,...)
  const cleaned = contentBase64
    .trim()
    .replace(/^data:[^;]+;base64,/i, '')
    .replace(/\s+/g, '');

  if (!cleaned || !/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned) || cleaned.length % 4 !== 0) {
    throw new Error('Chuỗi contentBase64 không hợp lệ.');
  }

  const buffer = Buffer.from(cleaned, 'base64');
  if (buffer.length === 0) {
    throw new Error('Dữ liệu ảnh trống.');
  }

  const maxUploadBytes = config.maxUploadMb * 1024 * 1024;
  if (buffer.length > maxUploadBytes) {
    throw new Error(
      `Kích thước tệp (${(buffer.length / (1024 * 1024)).toFixed(2)} MB) vượt quá giới hạn ${config.maxUploadMb} MB.`,
    );
  }

  const existed = fs.existsSync(absPath);
  const prevSize = existed ? fs.statSync(absPath).size : 0;
  const currentProjectSize = getDirectorySizeBytes(getProjectRootDir(projectId));
  const maxProjectBytes = config.maxProjectSizeMb * 1024 * 1024;
  if (currentProjectSize - prevSize + buffer.length > maxProjectBytes) {
    throw new Error(
      `Vượt quá dung lượng tối đa mỗi đồ án (${config.maxProjectSizeMb} MB).`,
    );
  }

  writeFileAtomic(absPath, buffer);
  const tree = getProjectTree(projectId);
  wsHub.broadcastToProject(projectId, { type: 'fs:changed', tree });

  return {
    path: normalized,
    created: !existed,
    sizeBytes: buffer.length,
    sha256: sha256Buffer(buffer),
    latexSnippet: `\\includegraphics[width=0.8\\textwidth]{${normalized}}`,
  };
}

export function patchProjectTextFile(
  projectId: string,
  relPath: string,
  edits: PatchEdit[],
  options: { expectedSha256?: string } = {},
) {
  if (!Array.isArray(edits) || edits.length === 0) {
    throw new Error('Danh sách edits không được để trống.');
  }

  const { relPath: normalized, absPath } = resolveSafeSrcPath(projectId, relPath);
  if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) {
    throw new Error(`Không tìm thấy tệp "${normalized}".`);
  }
  if (!isTextFile(normalized)) {
    throw new Error(`"${normalized}" không phải tệp văn bản.`);
  }

  let text = yjsStore.getEffectiveText(projectId, normalized);
  if (options.expectedSha256) {
    const actualSha = sha256Text(text);
    if (actualSha !== options.expectedSha256) {
      const err = new Error(
        `Xung đột phiên bản (sha256 mismatch) ở "${normalized}". Hãy đọc lại tệp trước khi patch.`,
      ) as Error & { statusCode?: number };
      err.statusCode = 409;
      throw err;
    }
  }

  let appliedCount = 0;

  for (let i = 0; i < edits.length; i++) {
    const edit = edits[i];
    if (typeof edit.replacement !== 'string') {
      throw new Error(`Edit #${i + 1}: thiếu trường "replacement" dạng chuỗi.`);
    }

    if (typeof edit.target === 'string' && edit.target.length > 0) {
      if (!text.includes(edit.target)) {
        throw new Error(
          `Edit #${i + 1}: không tìm thấy đoạn target trong "${normalized}".`,
        );
      }
      if (edit.replaceAll) {
        const parts = text.split(edit.target);
        appliedCount += parts.length - 1;
        text = parts.join(edit.replacement);
      } else {
        const idx = text.indexOf(edit.target);
        const secondIdx = text.indexOf(edit.target, idx + edit.target.length);
        if (secondIdx !== -1) {
          throw new Error(
            `Edit #${i + 1}: target xuất hiện nhiều lần trong "${normalized}". Hãy cung cấp ngữ cảnh dài hơn hoặc đặt replaceAll: true.`,
          );
        }
        text =
          text.slice(0, idx) +
          edit.replacement +
          text.slice(idx + edit.target.length);
        appliedCount += 1;
      }
    } else if (
      typeof edit.startLine === 'number' &&
      typeof edit.endLine === 'number'
    ) {
      const lines = text.split('\n');
      const start = Math.floor(edit.startLine);
      const end = Math.floor(edit.endLine);
      if (start < 1 || end < start || end > lines.length) {
        throw new Error(
          `Edit #${i + 1}: khoảng dòng ${start}..${end} không hợp lệ (tệp có ${lines.length} dòng).`,
        );
      }
      const replacementLines =
        edit.replacement === '' ? [] : edit.replacement.split('\n');
      lines.splice(start - 1, end - start + 1, ...replacementLines);
      text = lines.join('\n');
      appliedCount += 1;
    } else {
      throw new Error(
        `Edit #${i + 1}: cần cung cấp "target" hoặc cặp "startLine" + "endLine".`,
      );
    }
  }

  yjsStore.applyTextUpdate(projectId, normalized, text);

  return {
    path: normalized,
    appliedCount,
    sha256: sha256Text(text),
    totalLines: text.split(/\r?\n/).length,
  };
}

export function searchProjectFiles(
  projectId: string,
  query: string,
  options: { caseSensitive?: boolean; maxResults?: number } = {},
): SearchMatch[] {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const maxResults = Math.min(Math.max(options.maxResults ?? 100, 1), 300);
  const needle = options.caseSensitive ? trimmed : trimmed.toLowerCase();

  const tree = getProjectTree(projectId);
  const flat = flattenFiles(tree).filter((n) => n.kind === 'text');
  const matches: SearchMatch[] = [];

  for (const node of flat) {
    const content = yjsStore.getEffectiveText(projectId, node.path);
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const hay = options.caseSensitive ? lines[i] : lines[i].toLowerCase();
      if (hay.includes(needle)) {
        matches.push({
          file: node.path,
          line: i + 1,
          text: lines[i].slice(0, 240),
        });
        if (matches.length >= maxResults) return matches;
      }
    }
  }

  return matches;
}
