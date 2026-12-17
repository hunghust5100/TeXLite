import type { CompilerEngine } from '../db.js';

/**
 * Inspects a LaTeX document's preamble (ignoring % comments) to detect
 * whether it targets pdfLaTeX (vntex/vietnam/inputenc/T5), XeLaTeX (fontspec/polyglossia),
 * or LuaLaTeX (luacode/directlua).
 */
export function detectCompilerFromSource(texContent: string): CompilerEngine | null {
  const docIdx = texContent.indexOf('\\begin{document}');
  const rawPreamble = docIdx >= 0 ? texContent.slice(0, docIdx) : texContent.slice(0, 8000);

  // Strip LaTeX line comments (unescaped %)
  const preamble = rawPreamble
    .split(/\r?\n/)
    .map((line) => line.replace(/(^|[^\\])%.*$/, '$1'))
    .join('\n');

  if (/\\usepackage(?:\[[^\]]*\])?\{[^}]*\bluacode\b[^}]*\}/.test(preamble) || /\\directlua\b/.test(preamble)) {
    return 'lualatex';
  }

  if (
    /\\usepackage(?:\[[^\]]*\])?\{[^}]*\b(fontspec|polyglossia|xeCJK)\b[^}]*\}/.test(preamble) ||
    /\\setmainfont\b/.test(preamble)
  ) {
    return 'xelatex';
  }

  if (
    /\\usepackage(?:\[[^\]]*\])?\{[^}]*\b(vietnam|vntex|inputenc)\b[^}]*\}/.test(preamble) ||
    /\\usepackage\[[^\]]*\bT5\b[^\]]*\]\{fontenc\}/.test(preamble)
  ) {
    return 'pdflatex';
  }

  return null;
}
