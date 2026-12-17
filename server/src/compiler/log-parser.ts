export interface CompileDiagnostic {
  file: string;
  line: number | null;
  severity: 'error' | 'warning';
  message: string;
}

/**
 * Parses LaTeX output produced with `-file-line-error` alongside standard `!` errors
 * and LaTeX warnings into structured diagnostics.
 */
export function parseLatexLog(rawLog: string): CompileDiagnostic[] {
  const diagnostics: CompileDiagnostic[] = [];
  const seen = new Set<string>();
  const lines = rawLog.split(/\r?\n/);

  const fileLineErrorRe = /^(?:\.\/)?([^:\n]+\.(?:tex|sty|cls|bib|bbl|aux)):(\d+):\s*(.+)$/;
  const bangErrorRe = /^!\s+(.+)$/;
  const lineNumRe = /^l\.(\d+)\s*(.*)$/;
  const latexWarnRe = /^LaTeX(?: Warning| Font Warning)?:\s*(.+)$/;
  const pkgWarnRe = /^Package\s+([^\s]+)\s+Warning:\s*(.+)$/;

  const pushUnique = (item: CompileDiagnostic) => {
    const cleanFile = item.file.replace(/^\.\//, '').trim();
    const key = `${item.severity}|${cleanFile}|${item.line ?? ''}|${item.message}`;
    if (seen.has(key)) return;
    seen.add(key);
    diagnostics.push({ ...item, file: cleanFile });
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trimEnd();

    const flMatch = line.match(fileLineErrorRe);
    if (flMatch) {
      const [, file, lineStr, msg] = flMatch;
      // Skip TeX Live system paths like /usr/share/texlive/...
      if (!file.startsWith('/')) {
        pushUnique({
          file,
          line: Number.parseInt(lineStr, 10),
          severity: 'error',
          message: msg.trim(),
        });
        continue;
      }
    }

    const bangMatch = line.match(bangErrorRe);
    if (bangMatch) {
      const message = bangMatch[1].trim();
      let errLine: number | null = null;
      for (let j = i + 1; j < Math.min(i + 6, lines.length); j++) {
        const lm = lines[j].match(lineNumRe);
        if (lm) {
          errLine = Number.parseInt(lm[1], 10);
          break;
        }
      }
      pushUnique({
        file: 'main.tex',
        line: errLine,
        severity: 'error',
        message,
      });
      continue;
    }

    const warnMatch = line.match(latexWarnRe);
    if (warnMatch) {
      const msg = warnMatch[1].trim();
      const onLine = msg.match(/on input line (\d+)/i);
      pushUnique({
        file: '',
        line: onLine ? Number.parseInt(onLine[1], 10) : null,
        severity: 'warning',
        message: msg,
      });
      continue;
    }

    const pkgMatch = line.match(pkgWarnRe);
    if (pkgMatch) {
      const msg = `${pkgMatch[1]}: ${pkgMatch[2].trim()}`;
      const onLine = msg.match(/on input line (\d+)/i);
      pushUnique({
        file: '',
        line: onLine ? Number.parseInt(onLine[1], 10) : null,
        severity: 'warning',
        message: msg,
      });
    }
  }

  return diagnostics.slice(0, 100);
}
