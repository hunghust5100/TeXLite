import fs from 'node:fs';
import path from 'node:path';
import archiver from 'archiver';
import { Router } from 'express';
import { requireProjectAccess } from '../auth.js';
import { wsHub } from '../collab/ws-hub.js';
import { yjsStore } from '../collab/yjs-store.js';
import { compileQueue } from '../compiler/queue.js';
import { getExpectedPdfPath } from '../compiler/runner.js';
import { synctexForward, synctexInverse } from '../compiler/synctex.js';
import {
  sanitizeProjectForClient,
  updateProjectRecord,
  type CompilerEngine,
} from '../db.js';
import { getProjectSrcDir, resolveSafeSrcPath } from '../files.js';

export const projectsRouter = Router();

const VALID_COMPILERS = new Set<CompilerEngine>(['xelatex', 'pdflatex', 'lualatex']);

projectsRouter.get(
  '/:projectId',
  requireProjectAccess('view'),
  (req, res) => {
    const project = req.auth!.project!;
    const pdfPath = getExpectedPdfPath(project.id, project.main_file);
    res.json({
      role: req.auth!.role,
      project: sanitizeProjectForClient(project),
      compileState: compileQueue.getState(project.id),
      hasPdf: fs.existsSync(pdfPath),
      onlineCount: wsHub.getOnlineCount(project.id),
    });
  },
);

projectsRouter.patch(
  '/:projectId/settings',
  requireProjectAccess('edit'),
  (req, res) => {
    const project = req.auth!.project!;
    const patch: { compiler?: CompilerEngine; main_file?: string } = {};

    if (typeof req.body?.compiler === 'string') {
      if (!VALID_COMPILERS.has(req.body.compiler as CompilerEngine)) {
        res.status(400).json({ error: 'Trình biên dịch không hợp lệ.' });
        return;
      }
      patch.compiler = req.body.compiler as CompilerEngine;
    }

    if (typeof req.body?.mainFile === 'string') {
      try {
        const { relPath, absPath } = resolveSafeSrcPath(
          project.id,
          req.body.mainFile,
        );
        if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) {
          res.status(400).json({ error: `Không tìm thấy file "${relPath}".` });
          return;
        }
        patch.main_file = relPath;
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Đường dẫn không hợp lệ.',
        });
        return;
      }
    }

    const updated = updateProjectRecord(project.id, patch)!;
    const sanitized = sanitizeProjectForClient(updated);
    wsHub.broadcastToProject(project.id, {
      type: 'project:updated',
      project: sanitized,
    });

    res.json({ project: sanitized });
  },
);

projectsRouter.post(
  '/:projectId/compile',
  requireProjectAccess('edit'),
  async (req, res) => {
    const project = req.auth!.project!;
    const state = await compileQueue.enqueue(project.id);
    res.json({ compileState: state });
  },
);

projectsRouter.get(
  '/:projectId/compile/status',
  requireProjectAccess('view'),
  (req, res) => {
    const project = req.auth!.project!;
    res.json({ compileState: compileQueue.getState(project.id) });
  },
);

projectsRouter.post(
  '/:projectId/synctex/forward',
  requireProjectAccess('view'),
  async (req, res) => {
    const project = req.auth!.project!;
    const file = typeof req.body?.file === 'string' ? req.body.file : project.main_file;
    const line = Number(req.body?.line);
    const column = Number(req.body?.column ?? 1);

    if (!Number.isFinite(line) || line < 1) {
      res.status(400).json({ error: 'Số dòng không hợp lệ.' });
      return;
    }

    try {
      const target = await synctexForward(
        project.id,
        project.main_file,
        file,
        line,
        Number.isFinite(column) ? column : 1,
      );
      res.json(target);
    } catch (err) {
      res.status(404).json({
        error: err instanceof Error ? err.message : 'Không thể đồng bộ vị trí sang PDF.',
      });
    }
  },
);

projectsRouter.post(
  '/:projectId/synctex/inverse',
  requireProjectAccess('view'),
  async (req, res) => {
    const project = req.auth!.project!;
    const page = Number(req.body?.page);
    const x = Number(req.body?.x);
    const y = Number(req.body?.y);

    if (!Number.isFinite(page) || page < 1) {
      res.status(400).json({ error: 'Số trang PDF không hợp lệ.' });
      return;
    }

    try {
      const target = await synctexInverse(
        project.id,
        project.main_file,
        page,
        Number.isFinite(x) ? x : 72,
        Number.isFinite(y) ? y : 72,
      );
      res.json(target);
    } catch (err) {
      res.status(404).json({
        error: err instanceof Error ? err.message : 'Không thể tìm dòng LaTeX tương ứng.',
      });
    }
  },
);

projectsRouter.get(
  '/:projectId/pdf',
  requireProjectAccess('view'),
  (req, res) => {
    const project = req.auth!.project!;
    const pdfPath = getExpectedPdfPath(project.id, project.main_file);

    if (!fs.existsSync(pdfPath)) {
      res.status(404).json({ error: 'Chưa có file PDF. Hãy nhấn Ctrl+S để biên dịch.' });
      return;
    }

    const safeName =
      project.name
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-zA-Z0-9_-]+/g, '_')
        .replace(/^_+|_+$/g, '') || 'document';

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Cache-Control', 'no-store');
    if (req.query.download === '1') {
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${safeName}.pdf"`,
      );
    } else {
      res.setHeader('Content-Disposition', `inline; filename="${safeName}.pdf"`);
    }

    fs.createReadStream(pdfPath).pipe(res);
  },
);

// Only Edit & Admin keys may export full source ZIP (View-only is limited to PDF)
projectsRouter.get(
  '/:projectId/export.zip',
  requireProjectAccess('edit'),
  (req, res) => {
    const project = req.auth!.project!;
    yjsStore.flushProjectDocs(project.id);

    const srcDir = getProjectSrcDir(project.id);
    const pdfPath = getExpectedPdfPath(project.id, project.main_file);
    const safeName =
      project.name
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-zA-Z0-9_-]+/g, '_')
        .replace(/^_+|_+$/g, '') || 'latex-project';

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${safeName}.zip"`,
    );

    const archive = archiver('zip', { zlib: { level: 6 } });
    archive.on('error', (err) => {
      if (!res.headersSent) {
        res.status(500).json({ error: `Lỗi nén ZIP: ${err.message}` });
      }
    });

    archive.pipe(res);

    // Append everything in src/ except hidden .build directory
    archive.glob('**/*', {
      cwd: srcDir,
      dot: false,
      ignore: ['.build/**', '.build'],
    });

    if (fs.existsSync(pdfPath)) {
      archive.file(pdfPath, { name: path.basename(pdfPath) });
    }

    void archive.finalize();
  },
);
