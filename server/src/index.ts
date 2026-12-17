import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { wsHub } from './collab/ws-hub.js';
import { yjsStore } from './collab/yjs-store.js';
import { config } from './config.js';
import { adminRouter } from './routes/admin.js';
import { agentRouter } from './routes/agent.js';
import { authRouter } from './routes/auth.js';
import { filesRouter } from './routes/files.js';
import { mcpRouter } from './routes/mcp.js';
import { projectsRouter } from './routes/projects.js';

const app = express();
app.set('trust proxy', true);
app.use(express.json({ limit: '22mb' }));

// Health check for Docker / Caddy
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', time: new Date().toISOString() });
});

app.use('/api/auth', authRouter);
app.use('/api/admin', adminRouter);
app.use('/api/projects', projectsRouter);
app.use('/api/projects', filesRouter);
app.use('/api/mcp', mcpRouter);
app.use('/', agentRouter);

// Multer & Express error handler
app.use(
  (
    err: unknown,
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction,
  ) => {
    const message =
      err instanceof Error ? err.message : 'Lỗi hệ thống không xác định.';
    const status =
      typeof err === 'object' &&
      err !== null &&
      'code' in err &&
      (err as { code?: string }).code === 'LIMIT_FILE_SIZE'
        ? 413
        : 500;
    res.status(status).json({ error: message });
  },
);

// Serve built frontend static assets if present
if (fs.existsSync(config.clientDistDir)) {
  app.use(express.static(config.clientDistDir));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/') || req.path.startsWith('/ws')) {
      next();
      return;
    }
    res.sendFile(path.join(config.clientDistDir, 'index.html'));
  });
}

const server = http.createServer(app);
wsHub.attach(server);

server.listen(config.port, config.host, () => {
  console.log(`[TeXLite] Server đang chạy tại http://${config.host}:${config.port}`);
  console.log(`[TeXLite] Thư mục dữ liệu: ${config.dataDir}`);
  console.log(
    `[TeXLite] Giới hạn: ${config.maxClientsPerProject} người/đồ án | ${config.maxConcurrentCompiles} tiến trình biên dịch song song`,
  );
  if (config.generatedAdminKey) {
    console.log('==============================================================');
    console.log('[TeXLite] CHƯA CẤU HÌNH ADMIN_KEY TRONG .env!');
    console.log(`[TeXLite] Admin Key tạm thời cho phiên này: ${config.adminKey}`);
    console.log('==============================================================');
  }
});

function gracefulShutdown(signal: string): void {
  console.log(`[TeXLite] Nhận tín hiệu ${signal}, đang lưu tài liệu và tắt server...`);
  yjsStore.flushAllDocs();
  wsHub.closeAll();
  server.close(() => {
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 5000).unref();
}

process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
