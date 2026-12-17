import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import multer from 'multer';
import { requireProjectAccess } from '../auth.js';
import { wsHub } from '../collab/ws-hub.js';
import { yjsStore } from '../collab/yjs-store.js';
import { config } from '../config.js';
import { sanitizeProjectForClient, updateProjectRecord } from '../db.js';
import {
  getProjectManifest,
  patchProjectTextFile,
  readProjectTextFile,
  searchProjectFiles,
  writeProjectBinaryFile,
  writeProjectTextFile,
  type PatchEdit,
} from '../agent/file-ops.js';
import {
  getDirectorySizeBytes,
  getProjectRootDir,
  getProjectTree,
  isTextFile,
  normalizeRelPath,
  resolveSafeSrcPath,
  writeFileAtomic,
} from '../files.js';
import { extractZipIntoProject } from '../zip-import.js';

export const filesRouter = Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: config.maxUploadMb * 1024 * 1024,
    files: 20,
  },
});

const uploadZip = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: Math.max(config.maxUploadMb, 50) * 1024 * 1024,
    files: 1,
  },
});

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.tex': 'text/plain; charset=utf-8',
  '.bib': 'text/plain; charset=utf-8',
  '.cls': 'text/plain; charset=utf-8',
  '.sty': 'text/plain; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
};

filesRouter.get(
  '/:projectId/tree',
  requireProjectAccess('view'),
  (req, res) => {
    const project = req.auth!.project!;
    const tree = getProjectTree(project.id);
    const sizeBytes = getDirectorySizeBytes(getProjectRootDir(project.id));
    res.json({
      tree,
      mainFile: project.main_file,
      sizeBytes,
      maxProjectSizeBytes: config.maxProjectSizeMb * 1024 * 1024,
    });
  },
);

filesRouter.get(
  '/:projectId/manifest',
  requireProjectAccess('view'),
  (req, res) => {
    const project = req.auth!.project!;
    try {
      res.json(getProjectManifest(project.id));
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Không thể đọc manifest.',
      });
    }
  },
);

filesRouter.get(
  '/:projectId/files/content',
  requireProjectAccess('view'),
  (req, res) => {
    const project = req.auth!.project!;
    const filePath = typeof req.query.path === 'string' ? req.query.path : '';
    const startLine = req.query.startLine
      ? Number.parseInt(String(req.query.startLine), 10)
      : undefined;
    const endLine = req.query.endLine
      ? Number.parseInt(String(req.query.endLine), 10)
      : undefined;
    const numbered =
      req.query.numbered === '1' || req.query.numbered === 'true';

    try {
      const result = readProjectTextFile(project.id, filePath, {
        startLine: Number.isFinite(startLine) ? startLine : undefined,
        endLine: Number.isFinite(endLine) ? endLine : undefined,
        numbered,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Không thể đọc tệp.',
      });
    }
  },
);

filesRouter.put(
  '/:projectId/files/content',
  requireProjectAccess('edit'),
  (req, res) => {
    const project = req.auth!.project!;
    const filePath = typeof req.body?.path === 'string' ? req.body.path : '';
    const content = typeof req.body?.content === 'string' ? req.body.content : null;
    const expectedSha256 =
      typeof req.body?.expectedSha256 === 'string'
        ? req.body.expectedSha256
        : undefined;

    if (content === null) {
      res.status(400).json({ error: 'Thiếu trường "content" dạng chuỗi.' });
      return;
    }

    try {
      const result = writeProjectTextFile(project.id, filePath, content, {
        expectedSha256,
      });
      res.json(result);
    } catch (err) {
      const status =
        typeof err === 'object' &&
        err !== null &&
        'statusCode' in err &&
        typeof (err as { statusCode?: number }).statusCode === 'number'
          ? (err as { statusCode: number }).statusCode
          : 400;
      res.status(status).json({
        error: err instanceof Error ? err.message : 'Không thể ghi tệp.',
      });
    }
  },
);

filesRouter.post(
  '/:projectId/files/patch',
  requireProjectAccess('edit'),
  (req, res) => {
    const project = req.auth!.project!;
    const filePath = typeof req.body?.path === 'string' ? req.body.path : '';
    const edits = req.body?.edits as PatchEdit[] | undefined;
    const expectedSha256 =
      typeof req.body?.expectedSha256 === 'string'
        ? req.body.expectedSha256
        : undefined;

    try {
      const result = patchProjectTextFile(project.id, filePath, edits || [], {
        expectedSha256,
      });
      res.json(result);
    } catch (err) {
      const status =
        typeof err === 'object' &&
        err !== null &&
        'statusCode' in err &&
        typeof (err as { statusCode?: number }).statusCode === 'number'
          ? (err as { statusCode: number }).statusCode
          : 400;
      res.status(status).json({
        error: err instanceof Error ? err.message : 'Không thể áp dụng patch.',
      });
    }
  },
);

filesRouter.put(
  '/:projectId/files/binary',
  requireProjectAccess('edit'),
  (req, res) => {
    const project = req.auth!.project!;
    const filePath = typeof req.body?.path === 'string' ? req.body.path : '';
    const contentBase64 =
      typeof req.body?.contentBase64 === 'string' ? req.body.contentBase64 : '';

    try {
      const result = writeProjectBinaryFile(project.id, filePath, contentBase64);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Không thể tải ảnh lên.',
      });
    }
  },
);

filesRouter.get(
  '/:projectId/search',
  requireProjectAccess('view'),
  (req, res) => {
    const project = req.auth!.project!;
    const query = typeof req.query.q === 'string' ? req.query.q : '';
    const caseSensitive =
      req.query.caseSensitive === '1' || req.query.caseSensitive === 'true';
    const maxResults = req.query.maxResults
      ? Number.parseInt(String(req.query.maxResults), 10)
      : undefined;

    const matches = searchProjectFiles(project.id, query, {
      caseSensitive,
      maxResults: Number.isFinite(maxResults) ? maxResults : undefined,
    });
    res.json({ query, count: matches.length, matches });
  },
);

filesRouter.get(
  '/:projectId/raw',
  requireProjectAccess('view'),
  (req, res) => {
    const project = req.auth!.project!;
    const rawPath = typeof req.query.path === 'string' ? req.query.path : '';
    try {
      const { relPath, absPath } = resolveSafeSrcPath(project.id, rawPath);
      if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) {
        res.status(404).json({ error: 'Không tìm thấy tệp.' });
        return;
      }

      if (isTextFile(relPath)) {
        const liveText = yjsStore.getLiveTextIfLoaded(project.id, relPath);
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.send(liveText !== null ? liveText : fs.readFileSync(absPath, 'utf8'));
        return;
      }

      const ext = path.extname(relPath).toLowerCase();
      res.setHeader('Content-Type', MIME_BY_EXT[ext] || 'application/octet-stream');
      res.setHeader('Cache-Control', 'no-store');
      fs.createReadStream(absPath).pipe(res);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Đường dẫn không hợp lệ.',
      });
    }
  },
);

filesRouter.post(
  '/:projectId/files',
  requireProjectAccess('edit'),
  (req, res) => {
    const project = req.auth!.project!;
    const rawPath = typeof req.body?.path === 'string' ? req.body.path : '';
    const entryType = req.body?.type === 'folder' ? 'folder' : 'file';
    const content = typeof req.body?.content === 'string' ? req.body.content : '';

    try {
      const { relPath, absPath } = resolveSafeSrcPath(project.id, rawPath);
      if (fs.existsSync(absPath)) {
        res.status(409).json({ error: `"${relPath}" đã tồn tại.` });
        return;
      }

      if (entryType === 'folder') {
        fs.mkdirSync(absPath, { recursive: true });
      } else {
        writeFileAtomic(absPath, content);
      }

      const tree = getProjectTree(project.id);
      wsHub.broadcastToProject(project.id, { type: 'fs:changed', tree });
      res.status(201).json({ path: relPath, tree });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Không thể tạo tệp/thư mục.',
      });
    }
  },
);

filesRouter.patch(
  '/:projectId/files',
  requireProjectAccess('edit'),
  (req, res) => {
    const project = req.auth!.project!;
    const oldRaw = typeof req.body?.oldPath === 'string' ? req.body.oldPath : '';
    const newRaw = typeof req.body?.newPath === 'string' ? req.body.newPath : '';

    try {
      const oldResolved = resolveSafeSrcPath(project.id, oldRaw);
      const newResolved = resolveSafeSrcPath(project.id, newRaw);

      if (!fs.existsSync(oldResolved.absPath)) {
        res.status(404).json({ error: `Không tìm thấy "${oldResolved.relPath}".` });
        return;
      }
      if (fs.existsSync(newResolved.absPath)) {
        res.status(409).json({ error: `"${newResolved.relPath}" đã tồn tại.` });
        return;
      }

      yjsStore.flushProjectDocs(project.id);
      yjsStore.dropPathPrefix(project.id, oldResolved.relPath);

      fs.mkdirSync(path.dirname(newResolved.absPath), { recursive: true });
      fs.renameSync(oldResolved.absPath, newResolved.absPath);

      // Update main_file if the main file (or its parent folder) was renamed
      let updatedProject = project;
      if (project.main_file === oldResolved.relPath) {
        updatedProject = updateProjectRecord(project.id, {
          main_file: newResolved.relPath,
        })!;
      } else if (project.main_file.startsWith(`${oldResolved.relPath}/`)) {
        const suffix = project.main_file.slice(oldResolved.relPath.length);
        updatedProject = updateProjectRecord(project.id, {
          main_file: `${newResolved.relPath}${suffix}`,
        })!;
      }

      const tree = getProjectTree(project.id);
      wsHub.broadcastToProject(project.id, {
        type: 'fs:changed',
        tree,
        renamed: { oldPath: oldResolved.relPath, newPath: newResolved.relPath },
      });
      if (updatedProject.main_file !== project.main_file) {
        wsHub.broadcastToProject(project.id, {
          type: 'project:updated',
          project: sanitizeProjectForClient(updatedProject),
        });
      }

      res.json({
        oldPath: oldResolved.relPath,
        newPath: newResolved.relPath,
        tree,
        mainFile: updatedProject.main_file,
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Không thể đổi tên.',
      });
    }
  },
);

filesRouter.delete(
  '/:projectId/files',
  requireProjectAccess('edit'),
  (req, res) => {
    const project = req.auth!.project!;
    const rawPath = typeof req.query.path === 'string' ? req.query.path : '';

    try {
      const { relPath, absPath } = resolveSafeSrcPath(project.id, rawPath);
      if (!fs.existsSync(absPath)) {
        res.status(404).json({ error: `Không tìm thấy "${relPath}".` });
        return;
      }

      if (
        relPath === project.main_file ||
        project.main_file.startsWith(`${relPath}/`)
      ) {
        res.status(400).json({
          error: `Không thể xóa file biên dịch chính ("${project.main_file}"). Hãy chọn file chính khác trước.`,
        });
        return;
      }

      yjsStore.dropPathPrefix(project.id, relPath);
      fs.rmSync(absPath, { recursive: true, force: true });

      const tree = getProjectTree(project.id);
      wsHub.broadcastToProject(project.id, {
        type: 'fs:changed',
        tree,
        deleted: relPath,
      });
      res.json({ deleted: relPath, tree });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Không thể xóa tệp/thư mục.',
      });
    }
  },
);

filesRouter.post(
  '/:projectId/upload',
  requireProjectAccess('edit'),
  upload.array('files', 20),
  (req, res) => {
    const project = req.auth!.project!;
    const uploadedFiles = (req.files as Express.Multer.File[]) || [];
    if (uploadedFiles.length === 0) {
      res.status(400).json({ error: 'Không có tệp nào được gửi lên.' });
      return;
    }

    const rawFolder =
      typeof req.body?.folder === 'string' ? req.body.folder.trim() : '';

    let folderPrefix = '';
    if (rawFolder) {
      try {
        folderPrefix = normalizeRelPath(rawFolder);
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Thư mục đích không hợp lệ.',
        });
        return;
      }
    }

    const currentSize = getDirectorySizeBytes(getProjectRootDir(project.id));
    const incomingSize = uploadedFiles.reduce((acc, f) => acc + f.size, 0);
    const maxBytes = config.maxProjectSizeMb * 1024 * 1024;
    if (currentSize + incomingSize > maxBytes) {
      res.status(413).json({
        error: `Vượt quá dung lượng tối đa mỗi đồ án (${config.maxProjectSizeMb} MB).`,
      });
      return;
    }

    const savedPaths: string[] = [];
    try {
      for (const file of uploadedFiles) {
        // Fix UTF-8 filenames decoded as latin1 by multer/busboy
        const decodedName = Buffer.from(file.originalname, 'latin1').toString('utf8');
        const safeBase = path.basename(decodedName).replace(/[<>:"|?*\0]/g, '_');
        const targetRel = folderPrefix ? `${folderPrefix}/${safeBase}` : safeBase;
        const { relPath, absPath } = resolveSafeSrcPath(project.id, targetRel);

        writeFileAtomic(absPath, file.buffer);
        if (isTextFile(relPath)) {
          yjsStore.syncDiskReplaceIfLoaded(project.id, relPath);
        }
        savedPaths.push(relPath);
      }
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Lỗi khi lưu tệp tải lên.',
      });
      return;
    }

    const tree = getProjectTree(project.id);
    wsHub.broadcastToProject(project.id, { type: 'fs:changed', tree });
    res.status(201).json({ uploaded: savedPaths, tree });
  },
);

filesRouter.post(
  '/:projectId/import-zip',
  requireProjectAccess('edit'),
  uploadZip.single('file'),
  (req, res) => {
    const project = req.auth!.project!;
    const file = req.file;
    if (!file) {
      res.status(400).json({ error: 'Vui lòng chọn tệp .zip để tải lên.' });
      return;
    }

    const mode = req.body?.mode === 'replace' ? 'replace' : 'merge';

    try {
      const result = extractZipIntoProject(project.id, file.buffer, { mode });

      // Update main_file automatically on replace, or if current main_file doesn't exist
      let updatedProject = project;
      const currentMainExists = (() => {
        try {
          const { absPath } = resolveSafeSrcPath(project.id, project.main_file);
          return fs.existsSync(absPath);
        } catch {
          return false;
        }
      })();

      const updatePatch: { main_file?: string; compiler?: 'xelatex' | 'pdflatex' | 'lualatex' } = {};
      if (result.detectedMainFile && (mode === 'replace' || !currentMainExists)) {
        updatePatch.main_file = result.detectedMainFile;
      }
      if (result.detectedCompiler && mode === 'replace') {
        updatePatch.compiler = result.detectedCompiler;
      }
      if (updatePatch.main_file || updatePatch.compiler) {
        updatedProject = updateProjectRecord(project.id, updatePatch)!;
      }

      const tree = getProjectTree(project.id);
      wsHub.broadcastToProject(project.id, { type: 'fs:changed', tree });
      if (
        updatedProject.main_file !== project.main_file ||
        updatedProject.compiler !== project.compiler
      ) {
        wsHub.broadcastToProject(project.id, {
          type: 'project:updated',
          project: sanitizeProjectForClient(updatedProject),
        });
      }

      res.status(201).json({
        importedCount: result.importedCount,
        mainFile: updatedProject.main_file,
        tree,
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Không thể giải nén tệp ZIP.',
      });
    }
  },
);
