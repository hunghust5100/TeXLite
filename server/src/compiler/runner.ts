import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import type { CompilerEngine } from '../db.js';
import {
  getProjectBuildDir,
  getProjectSrcDir,
  resolveSafeSrcPath,
} from '../files.js';
import { detectCompilerFromSource } from './detect.js';
import { parseLatexLog, type CompileDiagnostic } from './log-parser.js';

export interface CompileRunResult {
  success: boolean;
  durationMs: number;
  pdfPath: string | null;
  diagnostics: CompileDiagnostic[];
  rawLog: string;
  timedOut: boolean;
}

const MAX_LOG_CHARS = 120_000;

export function getExpectedPdfPath(projectId: string, mainFile: string): string {
  const buildDir = getProjectBuildDir(projectId);
  const baseName = path.basename(mainFile, path.extname(mainFile));
  return path.join(buildDir, `${baseName}.pdf`);
}

export async function runLatexCompile(
  projectId: string,
  compiler: CompilerEngine,
  mainFile: string,
): Promise<CompileRunResult> {
  const startedAt = Date.now();
  const srcDir = getProjectSrcDir(projectId);
  const buildDir = getProjectBuildDir(projectId);
  fs.mkdirSync(buildDir, { recursive: true });

  const { relPath: safeMainFile, absPath: mainAbsPath } = resolveSafeSrcPath(
    projectId,
    mainFile,
  );
  if (!fs.existsSync(mainAbsPath)) {
    return {
      success: false,
      durationMs: Date.now() - startedAt,
      pdfPath: null,
      diagnostics: [
        {
          file: safeMainFile,
          line: null,
          severity: 'error',
          message: `Không tìm thấy file biên dịch chính "${safeMainFile}".`,
        },
      ],
      rawLog: `File not found: ${safeMainFile}`,
      timedOut: false,
    };
  }

  // Clean .build/ automatically if compiler engine or mainFile changed
  // so stale xelatex/pdflatex .aux & .fdb_latexmk artifacts never corrupt output
  const engineStampPath = path.join(buildDir, '.engine');
  const currentStamp = `${compiler}:${safeMainFile}`;
  const prevStamp = fs.existsSync(engineStampPath)
    ? fs.readFileSync(engineStampPath, 'utf8').trim()
    : '';
  if (prevStamp !== currentStamp) {
    for (const entry of fs.readdirSync(buildDir)) {
      fs.rmSync(path.join(buildDir, entry), { recursive: true, force: true });
    }
    fs.writeFileSync(engineStampPath, currentStamp);
  }

  let engineMismatchWarning: CompileDiagnostic | null = null;
  try {
    const mainContent = fs.readFileSync(mainAbsPath, 'utf8');
    const recommended = detectCompilerFromSource(mainContent);
    if (recommended === 'pdflatex' && compiler !== 'pdflatex') {
      engineMismatchWarning = {
        file: safeMainFile,
        line: null,
        severity: 'warning',
        message: `Tệp sử dụng gói vietnam/inputenc (chuẩn pdfLaTeX) nhưng đang biên dịch bằng ${compiler} — có thể lỗi dấu tiếng Việt. Hãy chọn Compiler: pdfLaTeX.`,
      };
    } else if (recommended === 'xelatex' && compiler === 'pdflatex') {
      engineMismatchWarning = {
        file: safeMainFile,
        line: null,
        severity: 'warning',
        message: `Tệp sử dụng fontspec/polyglossia (chuẩn XeLaTeX) nhưng đang biên dịch bằng pdfLaTeX. Hãy chọn Compiler: XeLaTeX.`,
      };
    }
  } catch {
    // ignore read error
  }

  const engineFlag =
    compiler === 'xelatex'
      ? '-xelatex'
      : compiler === 'lualatex'
        ? '-lualatex'
        : '-pdf';

  const args = [
    engineFlag,
    '-synctex=1',
    '-no-shell-escape',
    '-interaction=nonstopmode',
    '-file-line-error',
    '-outdir=.build',
    safeMainFile,
  ];

  // Trailing colon tells kpathsea to read our texmf.cnf first, then fall back to system defaults
  const texmfCnf = `${config.texmfDir}:`;

  return await new Promise<CompileRunResult>((resolve) => {
    let output = '';
    let timedOut = false;

    const child = spawn('latexmk', args, {
      cwd: srcDir,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        TEXMFCNF: texmfCnf,
        openin_any: 'p',
        openout_any: 'p',
        shell_escape: 'f',
      },
    });

    const appendChunk = (chunk: Buffer) => {
      if (output.length < MAX_LOG_CHARS) {
        output += chunk.toString('utf8');
        if (output.length > MAX_LOG_CHARS) {
          output = output.slice(0, MAX_LOG_CHARS) + '\n... [log truncated] ...';
        }
      }
    };

    child.stdout?.on('data', appendChunk);
    child.stderr?.on('data', appendChunk);

    const timer = setTimeout(() => {
      timedOut = true;
      if (child.pid) {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          child.kill('SIGKILL');
        }
      }
    }, config.compileTimeoutMs);

    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({
        success: false,
        durationMs: Date.now() - startedAt,
        pdfPath: null,
        diagnostics: [
          {
            file: safeMainFile,
            line: null,
            severity: 'error',
            message: `Không thể khởi chạy latexmk: ${err.message}`,
          },
        ],
        rawLog: err.message,
        timedOut: false,
      });
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      const durationMs = Date.now() - startedAt;
      const pdfPath = getExpectedPdfPath(projectId, safeMainFile);
      const pdfExists = fs.existsSync(pdfPath);

      // Prefer reading the TeX .log file for richer error details if present
      const logFilePath = path.join(
        buildDir,
        `${path.basename(safeMainFile, path.extname(safeMainFile))}.log`,
      );
      let combinedForParsing = output;
      if (fs.existsSync(logFilePath)) {
        try {
          const logContent = fs.readFileSync(logFilePath, 'utf8');
          combinedForParsing = `${output}\n${logContent.slice(-60_000)}`;
        } catch {
          // ignore read errors
        }
      }

      const diagnostics = parseLatexLog(combinedForParsing);
      if (engineMismatchWarning) {
        diagnostics.unshift(engineMismatchWarning);
      }
      if (timedOut) {
        diagnostics.unshift({
          file: safeMainFile,
          line: null,
          severity: 'error',
          message: `Quá thời gian biên dịch (${Math.round(config.compileTimeoutMs / 1000)}s). Kiểm tra vòng lặp macro hoặc ảnh quá lớn.`,
        });
      }

      const success = !timedOut && code === 0 && pdfExists;
      if (!success && diagnostics.filter((d) => d.severity === 'error').length === 0) {
        diagnostics.unshift({
          file: safeMainFile,
          line: null,
          severity: 'error',
          message: `Biên dịch thất bại (mã thoát ${code ?? 'unknown'}). Xem Raw Log để biết chi tiết.`,
        });
      }

      resolve({
        success,
        durationMs,
        pdfPath: pdfExists ? pdfPath : null,
        diagnostics,
        rawLog: output.trim() || '(Không có log đầu ra)',
        timedOut,
      });
    });
  });
}
