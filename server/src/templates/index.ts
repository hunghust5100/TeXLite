import zlib from 'node:zlib';
import type { CompilerEngine } from '../db.js';

export type TemplateId = 'vn-report-xelatex' | 'minimal-pdflatex' | 'empty';

export interface TemplateFile {
  path: string;
  content: string | Buffer;
}

export interface ProjectTemplate {
  id: TemplateId;
  label: string;
  description: string;
  defaultCompiler: CompilerEngine;
  mainFile: string;
  files: TemplateFile[];
}

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function createSampleBadgePng(): Buffer {
  const w = 96;
  const h = 96;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const rowStart = y * (w * 3 + 1);
    raw[rowStart] = 0; // filter: None
    for (let x = 0; x < w; x++) {
      const idx = rowStart + 1 + x * 3;
      const dx = x - w / 2;
      const dy = y - h / 2;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (dist < 38 && dist > 26) {
        // White ring
        raw[idx] = 248;
        raw[idx + 1] = 250;
        raw[idx + 2] = 252;
      } else {
        // Blue-teal gradient
        raw[idx] = Math.round(30 + (x / w) * 20);
        raw[idx + 1] = Math.round(90 + (y / h) * 85);
        raw[idx + 2] = Math.round(215 - (x / w) * 55);
      }
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

const SAMPLE_PNG_BUFFER = createSampleBadgePng();

export const PROJECT_TEMPLATES: Record<TemplateId, ProjectTemplate> = {
  'vn-report-xelatex': {
    id: 'vn-report-xelatex',
    label: 'Báo cáo đồ án Tiếng Việt (XeLaTeX)',
    description:
      'Cấu trúc chuẩn cho đồ án môn học / khóa luận: chia chương, mục lục, hình ảnh, công thức toán, code listings, trích dẫn BibTeX và font tiếng Việt Liberation.',
    defaultCompiler: 'xelatex',
    mainFile: 'main.tex',
    files: [
      {
        path: 'main.tex',
        content: `\\documentclass[12pt,a4paper]{report}

% --- Font tiếng Việt (XeLaTeX) ---
\\usepackage{fontspec}
\\setmainfont{Liberation Serif}
\\setsansfont{Liberation Sans}
\\setmonofont{Liberation Mono}

% --- Căn lề chuẩn báo cáo đồ án ---
\\usepackage[top=2.5cm, bottom=2.5cm, left=3.5cm, right=2cm]{geometry}
\\usepackage{amsmath,amssymb}
\\usepackage{graphicx}
\\usepackage{booktabs}
\\usepackage{xcolor}
\\usepackage{listings}
\\usepackage{tikz}
\\usepackage{fancyhdr}
\\usepackage[numbers]{natbib}
\\usepackage[colorlinks=true, linkcolor=blue!60!black, citecolor=green!45!black, urlcolor=blue!70!black]{hyperref}

% --- Việt hóa tiêu đề mặc định ---
\\renewcommand{\\contentsname}{Mục lục}
\\renewcommand{\\listfigurename}{Danh mục hình vẽ}
\\renewcommand{\\listtablename}{Danh mục bảng biểu}
\\renewcommand{\\chaptername}{Chương}
\\renewcommand{\\figurename}{Hình}
\\renewcommand{\\tablename}{Bảng}
\\renewcommand{\\bibname}{Tài liệu tham khảo}

% --- Giãn dòng & Header/Footer ---
\\linespread{1.3}
\\setlength{\\headheight}{14pt}
\\pagestyle{fancy}
\\fancyhf{}
\\fancyhead[L]{\\small\\nouppercase{\\leftmark}}
\\fancyfoot[C]{\\thepage}
\\renewcommand{\\headrulewidth}{0.4pt}

% --- Cấu hình khung mã nguồn ---
\\lstset{
  basicstyle=\\ttfamily\\small,
  backgroundcolor=\\color{gray!8},
  frame=single,
  rulecolor=\\color{gray!40},
  breaklines=true,
  numbers=left,
  numberstyle=\\tiny\\color{gray}
}

\\begin{document}

% --- Trang bìa đơn giản ---
\\begin{titlepage}
  \\centering
  \\vspace*{1cm}
  {\\large\\bfseries BỘ GIÁO DỤC VÀ ĐÀO TẠO\\\\
  TRƯỜNG ĐẠI HỌC CÔNG NGHỆ THÔNG TIN\\par}
  \\vspace{2cm}
  {\\LARGE\\bfseries BÁO CÁO ĐỒ ÁN MÔN HỌC\\par}
  \\vspace{1cm}
  {\\Large\\bfseries Xây dựng hệ thống biên soạn tài liệu LaTeX cộng tác thời gian thực\\par}
  \\vspace{2.5cm}
  \\begin{tabular}{rl}
    \\textbf{Giảng viên hướng dẫn:} & TS. Nguyễn Văn A \\\\
    \\textbf{Nhóm thực hiện:} & Nhóm học tập 01 \\\\
    \\textbf{Mã lớp:} & SE104.O21 \\\\
  \\end{tabular}
  \\vfill
  {\\large Thành phố Hồ Chí Minh, \\the\\year\\par}
\\end{titlepage}

\\tableofcontents
\\newpage

\\input{chapters/chuong1}
\\input{chapters/chuong2}

\\bibliographystyle{plainnat}
\\bibliography{references}

\\end{document}
`,
      },
      {
        path: 'chapters/chuong1.tex',
        content: `\\chapter{Tổng quan đề tài}

\\section{Đặt vấn đề}
Trong quá trình thực hiện đồ án môn học và khóa luận tốt nghiệp, \\LaTeX{} là công cụ tiêu chuẩn để trình bày các công thức toán học, sơ đồ, bảng biểu và danh mục tài liệu tham khảo một cách nhất quán~\\cite{lamport1994latex}.

Tuy nhiên, việc cài đặt môi trường \\LaTeX{} cục bộ trên từng máy thành viên thường tốn dung lượng và dễ gây xung đột khi ghép bài. Do đó, nhóm xây dựng một trình soạn thảo cộng tác gọn nhẹ trên nền web.

\\section{Mục tiêu nghiên cứu}
\\begin{itemize}
  \\item Cho phép tối đa 10 thành viên cùng soạn thảo thời gian thực bằng thuật toán CRDT~\\cite{shapiro2011crdt}.
  \\item Biên dịch PDF tự động khi nhấn \\texttt{Ctrl+S} mà không làm mất vị trí trang đang đọc.
  \\item Phân quyền truy cập đơn giản qua khóa chỉnh sửa (Edit Key) và khóa chỉ xem (View Key).
\\end{itemize}

\\section{Ví dụ công thức và bảng biểu}
Độ phức tạp đồng bộ cập nhật CRDT theo số thao tác $k$ trên tài liệu độ dài $n$ thường đạt mức hiệu quả cao:
\\begin{equation}
  T(n, k) = O(k \\log n)
  \\label{eq:complexity}
\\end{equation}

Kết quả so sánh tài nguyên tiêu thụ được tóm tắt tại Bảng~\\ref{tab:compare}.

\\begin{table}[h]
  \\centering
  \\caption{So sánh tài nguyên giữa các giải pháp biên soạn LaTeX}
  \\label{tab:compare}
  \\begin{tabular}{lccc}
    \\toprule
    \\textbf{Giải pháp} & \\textbf{RAM nền} & \\textbf{Database} & \\textbf{Đồng bộ nhóm} \\\\
    \\midrule
    Overleaf CE & $\\sim$2.5 GB & MongoDB + Redis & Có \\\\
    TeXLite (nhóm nhỏ) & $\\sim$100 MB & SQLite tích hợp & Có (Yjs) \\\\
    \\bottomrule
  \\end{tabular}
\\end{table}
`,
      },
      {
        path: 'chapters/chuong2.tex',
        content: `\\chapter{Thiết kế kiến trúc hệ thống}

\\section{Kiến trúc tổng thể}
Hệ thống sử dụng một tiến trình máy chủ duy nhất kết hợp WebSocket đồng bộ Yjs và hàng đợi biên dịch \\texttt{latexmk}. Sơ đồ luồng xử lý được minh họa trong Hình~\\ref{fig:arch}.

\\begin{figure}[h]
  \\centering
  \\begin{tikzpicture}[
    node distance=1.8cm,
    box/.style={rectangle, draw=blue!50!black, fill=blue!6, rounded corners=3pt, minimum width=2.8cm, minimum height=1cm, align=center, font=\\small}
  ]
    \\node[box] (client) {Trình duyệt\\\\(CodeMirror + PDF.js)};
    \\node[box, right of=client, xshift=2.6cm] (server) {Node.js Server\\\\(Yjs + Compile Queue)};
    \\node[box, right of=server, xshift=2.6cm] (tex) {TeX Live\\\\(\\texttt{latexmk})};

    \\draw[->, thick] (client) -- node[above, font=\\scriptsize] {WS / Ctrl+S} (server);
    \\draw[->, thick] (server) -- node[above, font=\\scriptsize] {Compile} (tex);
  \\end{tikzpicture}
  \\caption{Sơ đồ kiến trúc biên dịch thời gian thực}
  \\label{fig:arch}
\\end{figure}

\\section{Ví dụ chèn hình ảnh và đoạn mã}
Bạn có thể tải ảnh vào thư mục \\texttt{images/} từ cây thư mục bên trái và chèn bằng lệnh \\texttt{\\textbackslash includegraphics} như Hình~\\ref{fig:sample-img}.

\\begin{figure}[h]
  \\centering
  \\includegraphics[width=2.2cm]{images/sample-badge.png}
  \\caption{Ví dụ chèn tệp ảnh PNG từ thư mục \\texttt{images/}}
  \\label{fig:sample-img}
\\end{figure}

\\begin{lstlisting}[language=Python, caption={Ví dụ đoạn mã minh họa trong báo cáo}]
def compile_queue(project_id: str) -> str:
    # Gom nhieu lenh Ctrl+S de tranh xung dot file .aux
    return f"Compiled {project_id} successfully"
\\end{lstlisting}
`,
      },
      {
        path: 'references.bib',
        content: `@book{lamport1994latex,
  title     = {LaTeX: A Document Preparation System},
  author    = {Lamport, Leslie},
  edition   = {2nd},
  year      = {1994},
  publisher = {Addison-Wesley}
}

@inproceedings{shapiro2011crdt,
  title     = {Conflict-Free Replicated Data Types},
  author    = {Shapiro, Marc and Pregui{\\c{c}}a, Nuno and Baquero, Carlos and Zawirski, Marek},
  booktitle = {Symposium on Self-Stabilizing Systems (SSS)},
  pages     = {386--400},
  year      = {2011},
  publisher = {Springer}
}
`,
      },
      {
        path: 'images/sample-badge.png',
        content: SAMPLE_PNG_BUFFER,
      },
    ],
  },

  'minimal-pdflatex': {
    id: 'minimal-pdflatex',
    label: 'Báo cáo gọn nhẹ (pdfLaTeX Tiếng Việt)',
    description:
      'Biên dịch siêu nhanh bằng pdfLaTeX + gói vietnam, phù hợp báo cáo ngắn hoặc bài tập lớn.',
    defaultCompiler: 'pdflatex',
    mainFile: 'main.tex',
    files: [
      {
        path: 'main.tex',
        content: `\\documentclass[12pt,a4paper]{article}
\\usepackage[utf8]{vietnam}
\\usepackage[margin=2.5cm]{geometry}
\\usepackage{amsmath,amssymb}
\\usepackage{graphicx}
\\usepackage{hyperref}

\\title{Báo cáo Bài tập lớn}
\\author{Nhóm học tập}
\\date{\\today}

\\begin{document}
\\maketitle
\\tableofcontents

\\section{Giới thiệu}
Đây là mẫu báo cáo sử dụng \\texttt{pdfLaTeX} hỗ trợ tiếng Việt đầy đủ và biên dịch rất nhanh khi nhấn \\texttt{Ctrl+S}.

\\section{Công thức toán học}
\\[
  E = mc^2, \\qquad \\int_{0}^{\\infty} e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}
\\]

\\end{document}
`,
      },
    ],
  },

  empty: {
    id: 'empty',
    label: 'Đồ án trống (Minimal)',
    description: 'Chỉ tạo một file main.tex cơ bản để bạn tự tải template của trường lên.',
    defaultCompiler: 'xelatex',
    mainFile: 'main.tex',
    files: [
      {
        path: 'main.tex',
        content: `\\documentclass[12pt,a4paper]{article}
\\usepackage{fontspec}
\\setmainfont{Liberation Serif}

\\begin{document}
Xin chào từ TeXLite! Nhấn \\texttt{Ctrl+S} để biên dịch.
\\end{document}
`,
      },
    ],
  },
};
