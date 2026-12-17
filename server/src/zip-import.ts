import fs from 'node:fs';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { yjsStore } from './collab/yjs-store.js';
import { detectCompilerFromSource } from './compiler/detect.js';
import { config } from './config.js';
import type { CompilerEngine } from './db.js';
import {
  getDirectorySizeBytes,
  getProjectRootDir,
  getProjectSrcDir,
  isTextFile,
  normalizeRelPath,
  resolveSafeSrcPath,
  writeFileAtomic,
} from './files.js';

export interface ZipImportResult {
  importedCount: number;
  files: string[];
  detectedMainFile: string | null;
  detectedCompiler: CompilerEngine | null;
}

const MAX_ZIP_ENTRIES = 500;

function isIgnoredEntry(rawName: string): boolean {
  const clean = rawName.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!clean) return true;
  const segments = clean.split('/').filter(Boolean);
  if (segments.length === 0) return true;
  for (const seg of segments) {
    if (
      seg === '__MACOSX' ||
      seg === '.DS_Store' ||
      seg === '.git' ||
      seg === '.build' ||
      seg.startsWith('.')
    ) {
      return true;
    }
  }
  return false;
}

function findMainTexFile(
  projectId: string,
  importedFiles: string[],
): string | null {
  const texFiles = importedFiles.filter((f) => f.toLowerCase().endsWith('.tex'));
  if (texFiles.length === 0) return null;

  // 1. Prefer root main.tex if present
  const rootMain = texFiles.find((f) => f.toLowerCase() === 'main.tex');
  if (rootMain) return rootMain;

  // 2. Check root-level .tex files containing \documentclass
  const rootTex = texFiles.filter((f) => !f.includes('/'));
  const nestedTex = texFiles.filter((f) => f.includes('/'));

  for (const candidate of [...rootTex, ...nestedTex]) {
    try {
      const { absPath } = resolveSafeSrcPath(projectId, candidate);
      const content = fs.readFileSync(absPath, 'utf8');
      if (/\\documentclass\b/.test(content)) {
        return candidate;
      }
    } catch {
      // skip unreadable
    }
  }

  return rootTex[0] || texFiles[0] || null;
}

export function extractZipIntoProject(
  projectId: string,
  zipBuffer: Buffer,
  options: { mode: 'merge' | 'replace' } = { mode: 'merge' },
): ZipImportResult {
  let zip: AdmZip;
  try {
    zip = new AdmZip(zipBuffer);
  } catch {
    throw new Error('Tệp ZIP không hợp lệ hoặc bị hỏng.');
  }

  const rawEntries = zip.getEntries();

  // Explicit Zip Slip check BEFORE filtering
  for (const entry of rawEntries) {
    const raw = entry.entryName.replace(/\\/g, '/');
    if (
      raw.startsWith('/') ||
      raw.includes('\0') ||
      raw.split('/').some((seg) => seg === '..')
    ) {
      throw new Error(`Phát hiện đường dẫn không an toàn trong tệp ZIP: "${entry.entryName}"`);
    }
  }

  const validEntries = rawEntries.filter(
    (e) => !e.isDirectory && !isIgnoredEntry(e.entryName),
  );

  if (validEntries.length === 0) {
    throw new Error('Tệp ZIP không chứa tệp hợp lệ nào.');
  }

  if (validEntries.length > MAX_ZIP_ENTRIES) {
    throw new Error(
      `Tệp ZIP chứa quá nhiều tệp (${validEntries.length}, tối đa ${MAX_ZIP_ENTRIES}).`,
    );
  }

  // Detect single top-level wrapper folder (e.g. Overleaf/GitHub exports)
  const splitPaths = validEntries.map((e) =>
    e.entryName.replace(/\\/g, '/').replace(/^\/+/, '').split('/').filter(Boolean),
  );
  let stripTopFolder = false;
  if (splitPaths.every((parts) => parts.length >= 2)) {
    const firstRoot = splitPaths[0][0];
    if (splitPaths.every((parts) => parts[0] === firstRoot)) {
      stripTopFolder = true;
    }
  }

  // Pre-validate all target paths & total uncompressed size (Zip Slip + Zip Bomb defense)
  const planned: Array<{ relPath: string; buffer: Buffer }> = [];
  let totalUncompressedBytes = 0;
  const maxBytes = config.maxProjectSizeMb * 1024 * 1024;
  const existingSize =
    options.mode === 'replace'
      ? 0
      : getDirectorySizeBytes(getProjectRootDir(projectId));

  for (let i = 0; i < validEntries.length; i++) {
    const entry = validEntries[i];
    const parts = stripTopFolder ? splitPaths[i].slice(1) : splitPaths[i];
    if (parts.length === 0) continue;

    // Skip symlinks stored in zip unix attributes
    const unixMode = (entry.header.attr >>> 16) & 0o170000;
    if (unixMode === 0o120000) continue;

    const relPath = normalizeRelPath(parts.join('/'));
    // Ensure path stays within src/
    resolveSafeSrcPath(projectId, relPath);

    const data = entry.getData();
    totalUncompressedBytes += data.length;
    if (existingSize + totalUncompressedBytes > maxBytes) {
      throw new Error(
        `Dung lượng sau giải nén vượt quá giới hạn ${config.maxProjectSizeMb} MB mỗi đồ án.`,
      );
    }

    planned.push({ relPath, buffer: data });
  }

  const srcDir = getProjectSrcDir(projectId);
  fs.mkdirSync(srcDir, { recursive: true });

  if (options.mode === 'replace') {
    yjsStore.dropProjectDocs(projectId);
    // Clean all existing files & .build inside src/
    for (const existing of fs.readdirSync(srcDir)) {
      fs.rmSync(path.join(srcDir, existing), { recursive: true, force: true });
    }
  }

  const importedFiles: string[] = [];
  for (const item of planned) {
    const { relPath, absPath } = resolveSafeSrcPath(projectId, item.relPath);
    writeFileAtomic(absPath, item.buffer);
    if (options.mode === 'merge' && isTextFile(relPath)) {
      yjsStore.syncDiskReplaceIfLoaded(projectId, relPath);
    }
    importedFiles.push(relPath);
  }

  const detectedMainFile = findMainTexFile(projectId, importedFiles);
  let detectedCompiler: CompilerEngine | null = null;
  if (detectedMainFile) {
    try {
      const { absPath } = resolveSafeSrcPath(projectId, detectedMainFile);
      detectedCompiler = detectCompilerFromSource(fs.readFileSync(absPath, 'utf8'));
    } catch {
      detectedCompiler = null;
    }
  }
  return {
    importedCount: importedFiles.length,
    files: importedFiles,
    detectedMainFile,
    detectedCompiler,
  };
}
