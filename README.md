# TeXLite — Trình soạn thảo & Biên dịch LaTeX Realtime gọn nhẹ

Hệ thống soạn thảo LaTeX cộng tác thời gian thực kiểu Overleaf tối giản, thiết kế riêng cho nhóm học tập nhỏ (tối đa 10 người/đồ án), không cần MongoDB/Redis, hỗ trợ nhiều đồ án và phân quyền hoàn toàn bằng **Key**.

## Tính năng chính
* **Phân quyền 3 cấp bằng Key (không cần tài khoản)**:
  * **Admin Key** (`.env`): Chỉ Admin tạo/xóa đồ án, xem danh sách, cấp lại (rotate) Key và vào thẳng bất kỳ đồ án nào.
  * **Edit Key (`ed_...`)**: Soạn thảo nhiều người cùng lúc (Yjs CRDT), hiện con trỏ/tên thành viên, quản lý cây thư mục & upload ảnh, nhấn `Ctrl+S` biên dịch PDF, tải PDF và tải mã nguồn `.zip`.
  * **View Key (`vw_...`)**: Xem mã nguồn (chỉ đọc), xem PDF cập nhật realtime khi nhóm biên dịch và tải PDF. Bị chặn ghi ở cả UI và Backend/WebSocket.
* **Đáp ứng thực tế viết báo cáo đồ án Tiếng Việt**:
  * Hỗ trợ `XeLaTeX`, `pdfLaTeX`, `LuaLaTeX` qua `latexmk` (tự động xử lý mục lục, `\ref`, BibTeX/Biber).
  * Kèm sẵn mẫu **Báo cáo đồ án Tiếng Việt (XeLaTeX)** có chia chương, hình ảnh, công thức, bảng biểu, code listings và tài liệu tham khảo `.bib`.
  * **PDF.js Viewer** giữ nguyên vị trí cuộn trang sau mỗi lần `Ctrl+S` (không giật trắng, không nhảy về trang 1).
  * Khay Log lỗi phân tích `file:line:error`, bấm vào lỗi là nhảy đúng dòng trong trình soạn thảo.
* **Thân thiện với Coding Agent (Claude Code, Cursor, Antigravity, Codex)**:
  * **MCP Server tích hợp (`POST /api/mcp`)**: JSON-RPC 2.0 Streamable HTTP hỗ trợ đọc/sửa surgical, tìm kiếm và biên dịch PDF trực tiếp bằng `X-Access-Key` (tự động giới hạn quyền nếu dùng `View Key`).
  * **CLI đồng bộ 2 chiều không cần cài gói (`GET /agent/texlite.mjs`)**: Kéo mã nguồn về thư mục cục bộ và chạy `node texlite.mjs watch .` để coding agent sửa file trực tiếp trên máy trong khi trình duyệt đồng bộ Yjs & render PDF realtime.
  * **REST API đọc/ghi/patch & tài liệu tự động (`/api/agent/guide`, `/llms.txt`)**: Mọi thay đổi từ agent đều áp dụng diff tối thiểu vào `Y.Doc` để không làm mất vị trí con trỏ của thành viên đang gõ trên trình duyệt.
* **An toàn trên VPS**:
  * Bắt buộc `-no-shell-escape`, khóa `openin_any = p`, `openout_any = p`, `shell_escape = f`, timeout 45s/lần biên dịch, chặn path traversal và chạy user non-root trong container.

---

## 1. Triển khai nhanh trên VPS (Docker Compose)

### Yêu cầu VPS tối thiểu (5+ người)
* Tối thiểu: **1 vCPU / 1 GB RAM (+ 2 GB Swap) / 15 GB SSD** (đặt `MAX_CONCURRENT_COMPILES=1` trong `.env`).
* Khuyên dùng: **2 vCPU / 2 GB RAM / 20 GB SSD** (`MAX_CONCURRENT_COMPILES=2`).

Nếu VPS chỉ có 1 GB RAM, nên tạo thêm 2 GB Swap trước khi build:
```bash
sudo fallocate -l 2G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

### Các bước chạy trên VPS
```bash
# 1. Tạo file cấu hình .env từ mẫu
cp .env.example .env

# 2. Sinh ADMIN_KEY ngẫu nhiên và điền vào .env
openssl rand -hex 24
nano .env
# - Đặt ADMIN_KEY=<chuỗi vừa sinh>
# - Nếu có tên miền trỏ về IP VPS: DOMAIN=latex.yourdomain.com (Caddy tự cấp HTTPS)
# - Nếu chỉ chạy bằng IP VPS (HTTP cổng 80): DOMAIN=:80

# 3. Build và khởi chạy nền
docker compose up -d --build

# 4. Kiểm tra trạng thái
docker compose ps
docker compose logs -f app
```

### Sao lưu dữ liệu (Backup)
Toàn bộ SQLite database (`db.sqlite`) và mã nguồn mọi đồ án đều nằm gọn trong thư mục `./data/`. Chỉ cần sao lưu thư mục này:
```bash
tar -czf backup-texlite-$(date +%F).tar.gz data/
```

---

## 2. Chạy phát triển cục bộ (Local Dev — dùng TeX Live sẵn trên máy)

Yêu cầu trên máy đã có **Node.js 24+** và **TeX Live** (`latexmk`, `xelatex`, `pdflatex`, `bibtex`).

```bash
# Cài dependencies cho cả server và client
npm run install:all

# Tạo file .env (hoặc để trống để server tự sinh ADMIN_KEY tạm thời in ra console)
cp .env.example .env

# Build frontend & backend rồi chạy 1 tiến trình duy nhất trên cổng 3000
npm run build
npm run start
```

Hoặc chạy hot-reload khi phát triển (2 terminal):
```bash
# Terminal 1 (Backend :3000)
npm run dev:server

# Terminal 2 (Frontend Vite :5173, tự proxy /api và /ws sang :3000)
npm run dev:client
```
