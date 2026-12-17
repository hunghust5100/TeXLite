import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  getProjectBuildDir,
  getProjectSrcDir,
  resolveSafeSrcPath,
} from '../files.js';
import { getExpectedPdfPath } from './runner.js';

export interface ForwardSyncResult {
  page: number; // 1-based
  x: number; // PDF pt from left
  y: number; // PDF pt from top
  width: number;
  height: number;
}

export interface InverseSyncResult {
  file: string; // POSIX relative path inside src/
  line: number; // 1-based
  column: number;
}

function getSynctexPath(projectId: string, mainFile: string): string {
  const buildDir = getProjectBuildDir(projectId);
  const baseName = path.basename(mainFile, path.extname(mainFile));
  return path.join(buildDir, `${baseName}.synctex.gz`);
}

function normalizeInputToProjectRel(
  projectId: string,
  rawInput: string,
): string | null {
  const srcDir = path.resolve(getProjectSrcDir(projectId));
  const realSrc = fs.existsSync(srcDir) ? fs.realpathSync(srcDir) : srcDir;

  const cleaned = rawInput.trim().replace(/\\/g, '/');
  if (!cleaned) return null;

  const candidateAbs = path.isAbsolute(cleaned)
    ? path.resolve(cleaned)
    : path.resolve(srcDir, cleaned);

  let realCandidate = candidateAbs;
  if (fs.existsSync(candidateAbs)) {
    realCandidate = fs.realpathSync(candidateAbs);
  }

  if (
    realCandidate !== realSrc &&
    !realCandidate.startsWith(realSrc + path.sep)
  ) {
    return null;
  }

  const rel = path.relative(realSrc, realCandidate).replace(/\\/g, '/');
  if (!rel || rel.startsWith('..') || rel.startsWith('.')) return null;
  return rel;
}

function runSynctexCli(
  args: string[],
  cwd: string,
): Promise<{ ok: true; stdout: string } | { ok: false; missingBinary: boolean; error: string }> {
  return new Promise((resolve) => {
    execFile(
      'synctex',
      args,
      { cwd, timeout: 5000, maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          const code = (err as NodeJS.ErrnoException).code;
          if (code === 'ENOENT') {
            resolve({ ok: false, missingBinary: true, error: 'synctex binary not found' });
            return;
          }
          resolve({
            ok: false,
            missingBinary: false,
            error: stderr?.trim() || err.message,
          });
          return;
        }
        resolve({ ok: true, stdout });
      },
    );
  });
}

// ---- Pure-Node .synctex.gz fallback parser (used when synctex CLI isn't installed) ----
interface ParsedSynctexNode {
  page: number;
  tag: number;
  line: number;
  x: number; // pt from left
  y: number; // pt from top
  w: number;
  h: number;
}

function parseSynctexGzFallback(gzPath: string): {
  inputs: Map<number, string>;
  nodes: ParsedSynctexNode[];
} {
  const raw = zlib.gunzipSync(fs.readFileSync(gzPath)).toString('latin1');
  const lines = raw.split(/\r?\n/);
  const inputs = new Map<number, string>();
  const nodes: ParsedSynctexNode[] = [];

  let unit = 1;
  let mag = 1000;
  let currentPage = 0;

  // Scale factor from synctex integer units to TeX bp (1 pt = 65536 sp; 72/72.27 bp/pt)
  const toPt = (val: number) => (val * unit * (mag / 1000)) / 65536;

  const inputRe = /^Input:(\d+):(.+)$/;
  const boxRe = /^[\[\(vhkgrx](\d+),(\d+)(?:,\d+)?:(-?\d+),(-?\d+)(?::(-?\d+),(-?\d+),(-?\d+))?/;

  for (const line of lines) {
    if (!line) continue;
    if (line.startsWith('Input:')) {
      const m = line.match(inputRe);
      if (m) inputs.set(Number(m[1]), m[2].trim());
      continue;
    }
    if (line.startsWith('Unit:')) {
      unit = Number(line.slice(5)) || 1;
      continue;
    }
    if (line.startsWith('Magnification:')) {
      mag = Number(line.slice(14)) || 1000;
      continue;
    }
    if (line.startsWith('{')) {
      const p = Number.parseInt(line.slice(1), 10);
      if (Number.isFinite(p) && p > 0) currentPage = p;
      continue;
    }
    if (line.startsWith('}')) {
      currentPage = 0;
      continue;
    }
    if (currentPage > 0) {
      const ch = line[0];
      if (
        ch === '[' ||
        ch === '(' ||
        ch === 'v' ||
        ch === 'h' ||
        ch === 'x' ||
        ch === 'k' ||
        ch === 'g'
      ) {
        const m = line.match(boxRe);
        if (m) {
          const tag = Number(m[1]);
          const srcLine = Number(m[2]);
          const x = toPt(Number(m[3]));
          const y = toPt(Number(m[4]));
          const w = m[5] ? Math.abs(toPt(Number(m[5]))) : 120;
          const h = m[6] ? Math.abs(toPt(Number(m[6]))) : 12;
          if (srcLine > 0 && x >= 0 && y >= 0) {
            nodes.push({ page: currentPage, tag, line: srcLine, x, y, w, h });
          }
        }
      }
    }
  }

  return { inputs, nodes };
}

export async function synctexForward(
  projectId: string,
  mainFile: string,
  sourceFile: string,
  line: number,
  column = 1,
): Promise<ForwardSyncResult> {
  const synctexPath = getSynctexPath(projectId, mainFile);
  const pdfPath = getExpectedPdfPath(projectId, mainFile);
  if (!fs.existsSync(synctexPath) || !fs.existsSync(pdfPath)) {
    throw new Error(
      'Chưa có dữ liệu SyncTeX. Hãy nhấn Ctrl+S để biên dịch lại một lần.',
    );
  }

  const srcDir = getProjectSrcDir(projectId);
  const { relPath: safeSource, absPath: absSource } = resolveSafeSrcPath(
    projectId,
    sourceFile,
  );
  const safeLine = Math.max(1, Math.floor(line));
  const safeCol = Math.max(0, Math.floor(column));

  // Try native synctex CLI first (with absolute path, then relative path)
  const cli = await runSynctexCli(
    ['view', '-i', `${safeLine}:${safeCol}:${absSource}`, '-o', pdfPath],
    srcDir,
  );

  if (cli.ok) {
    const parsed = parseSynctexViewOutput(cli.stdout);
    if (parsed) return parsed;

    // Retry with ./relative path (some TeX engines record ./chapters/foo.tex)
    const cliRel = await runSynctexCli(
      ['view', '-i', `${safeLine}:${safeCol}:./${safeSource}`, '-o', pdfPath],
      srcDir,
    );
    if (cliRel.ok) {
      const parsedRel = parseSynctexViewOutput(cliRel.stdout);
      if (parsedRel) return parsedRel;
    }
  }

  // Fallback to pure-Node parser (also handles slight path normalization differences)
  const { inputs, nodes } = parseSynctexGzFallback(synctexPath);
  const matchingTags = new Set<number>();
  for (const [tag, inputPath] of inputs.entries()) {
    const rel = normalizeInputToProjectRel(projectId, inputPath);
    if (rel === safeSource) matchingTags.add(tag);
  }

  if (matchingTags.size === 0) {
    throw new Error(
      `Tệp "${safeSource}" chưa được đưa vào bản biên dịch PDF hiện tại.`,
    );
  }

  let best: ParsedSynctexNode | null = null;
  let bestDist = Infinity;
  for (const node of nodes) {
    if (!matchingTags.has(node.tag)) continue;
    const dist = Math.abs(node.line - safeLine);
    if (dist < bestDist) {
      bestDist = dist;
      best = node;
      if (dist === 0) break;
    }
  }

  if (!best) {
    throw new Error('Không tìm thấy vị trí tương ứng trong PDF.');
  }

  return {
    page: best.page,
    x: best.x,
    y: best.y,
    width: Math.max(best.w, 80),
    height: Math.max(best.h, 14),
  };
}

function parseSynctexViewOutput(stdout: string): ForwardSyncResult | null {
  const pageMatch = stdout.match(/^Page:(\d+)/m);
  if (!pageMatch) return null;
  const page = Number.parseInt(pageMatch[1], 10);
  if (!Number.isFinite(page) || page < 1) return null;

  const num = (key: string, fallback: number) => {
    const m = stdout.match(new RegExp(`^${key}:(-?[\\d.]+)`, 'm'));
    return m ? Number.parseFloat(m[1]) : fallback;
  };

  const x = num('h', num('x', 72));
  const y = num('v', num('y', 72));
  const width = Math.max(num('W', 120), 60);
  const height = Math.max(num('H', 14), 12);
  return { page, x, y, width, height };
}

export async function synctexInverse(
  projectId: string,
  mainFile: string,
  page: number,
  x: number,
  y: number,
): Promise<InverseSyncResult> {
  const synctexPath = getSynctexPath(projectId, mainFile);
  const pdfPath = getExpectedPdfPath(projectId, mainFile);
  if (!fs.existsSync(synctexPath) || !fs.existsSync(pdfPath)) {
    throw new Error(
      'Chưa có dữ liệu SyncTeX. Hãy nhấn Ctrl+S để biên dịch lại một lần.',
    );
  }

  const srcDir = getProjectSrcDir(projectId);
  const safePage = Math.max(1, Math.floor(page));
  const safeX = Number.isFinite(x) ? Math.max(0, x) : 72;
  const safeY = Number.isFinite(y) ? Math.max(0, y) : 72;

  const cli = await runSynctexCli(
    [
      'edit',
      '-o',
      `${safePage}:${safeX.toFixed(2)}:${safeY.toFixed(2)}:${pdfPath}`,
    ],
    srcDir,
  );

  if (cli.ok) {
    const inputMatch = cli.stdout.match(/^Input:(.+)$/m);
    const lineMatch = cli.stdout.match(/^Line:(-?\d+)/m);
    const colMatch = cli.stdout.match(/^Column:(-?\d+)/m);
    if (inputMatch && lineMatch) {
      const rel = normalizeInputToProjectRel(projectId, inputMatch[1]);
      const lineNum = Number.parseInt(lineMatch[1], 10);
      if (rel && lineNum > 0) {
        return {
          file: rel,
          line: lineNum,
          column: colMatch ? Math.max(0, Number.parseInt(colMatch[1], 10)) : 0,
        };
      }
    }
  }

  // Fallback to pure-Node parser (also recovers if synctex CLI hit a system macro)
  const { inputs, nodes } = parseSynctexGzFallback(synctexPath);
  const projectTags = new Map<number, string>();
  for (const [tag, inputPath] of inputs.entries()) {
    const rel = normalizeInputToProjectRel(projectId, inputPath);
    if (rel) projectTags.set(tag, rel);
  }

  let best: ParsedSynctexNode | null = null;
  let bestScore = Infinity;

  for (const node of nodes) {
    if (node.page !== safePage) continue;
    if (!projectTags.has(node.tag)) continue;

    // Prioritize vertical proximity (lines) over horizontal offset
    const dy = Math.abs(node.y - safeY);
    const dx =
      safeX >= node.x && safeX <= node.x + node.w
        ? 0
        : Math.min(Math.abs(node.x - safeX), Math.abs(node.x + node.w - safeX));
    const score = dy * 4 + dx;
    if (score < bestScore) {
      bestScore = score;
      best = node;
    }
  }

  if (!best) {
    throw new Error(
      'Không xác định được dòng LaTeX tương ứng tại vị trí này (hãy bấm vào đoạn nội dung chữ).',
    );
  }

  return {
    file: projectTags.get(best.tag)!,
    line: best.line,
    column: 0,
  };
}
