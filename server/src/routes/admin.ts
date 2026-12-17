import { Router } from 'express';
import multer from 'multer';
import { requireAdmin } from '../auth.js';
import { wsHub } from '../collab/ws-hub.js';
import { yjsStore } from '../collab/yjs-store.js';
import { compileQueue } from '../compiler/queue.js';
import { config } from '../config.js';
import {
  createProjectRecord,
  deleteProjectRecord,
  generateProjectId,
  getProjectById,
  listProjects,
  rotateProjectKeys,
  sanitizeProjectForClient,
  updateProjectRecord,
  type CompilerEngine,
  type ProjectRecord,
} from '../db.js';
import {
  getDirectorySizeBytes,
  getProjectRootDir,
  initProjectWorkspace,
  removeProjectWorkspace,
} from '../files.js';
import { PROJECT_TEMPLATES, type TemplateId } from '../templates/index.js';
import { extractZipIntoProject } from '../zip-import.js';

export const adminRouter = Router();
adminRouter.use(requireAdmin);

const uploadZip = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: Math.max(config.maxUploadMb, 50) * 1024 * 1024,
    files: 1,
  },
});

const VALID_COMPILERS = new Set<CompilerEngine>(['xelatex', 'pdflatex', 'lualatex']);

function formatAdminProject(project: ProjectRecord) {
  return {
    ...sanitizeProjectForClient(project),
    editKey: project.edit_key,
    viewKey: project.view_key,
    onlineCount: wsHub.getOnlineCount(project.id),
    sizeBytes: getDirectorySizeBytes(getProjectRootDir(project.id)),
  };
}

adminRouter.get('/templates', (_req, res) => {
  const templates = Object.values(PROJECT_TEMPLATES).map((t) => ({
    id: t.id,
    label: t.label,
    description: t.description,
    defaultCompiler: t.defaultCompiler,
  }));
  res.json({ templates });
});

adminRouter.get('/projects', (_req, res) => {
  const projects = listProjects().map(formatAdminProject);
  res.json({ projects });
});

adminRouter.post('/projects', (req, res) => {
  const rawName = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  if (!rawName || rawName.length > 100) {
    res.status(400).json({ error: 'Tên đồ án không hợp lệ (1–100 ký tự).' });
    return;
  }

  const templateIdRaw =
    typeof req.body?.template === 'string' ? req.body.template : 'vn-report-xelatex';
  const templateId: TemplateId =
    templateIdRaw in PROJECT_TEMPLATES
      ? (templateIdRaw as TemplateId)
      : 'vn-report-xelatex';
  const template = PROJECT_TEMPLATES[templateId];

  const compilerRaw =
    typeof req.body?.compiler === 'string' ? req.body.compiler : template.defaultCompiler;
  const compiler: CompilerEngine = VALID_COMPILERS.has(compilerRaw as CompilerEngine)
    ? (compilerRaw as CompilerEngine)
    : template.defaultCompiler;

  const maxClientsRaw = Number(req.body?.maxClients);
  const maxClients =
    Number.isInteger(maxClientsRaw) && maxClientsRaw >= 1 && maxClientsRaw <= 50
      ? maxClientsRaw
      : config.maxClientsPerProject;

  const projectId = generateProjectId();
  initProjectWorkspace(projectId, templateId);

  const created = createProjectRecord({
    id: projectId,
    name: rawName,
    compiler,
    mainFile: template.mainFile,
    maxClients,
  });

  res.status(201).json({ project: formatAdminProject(created) });
});

adminRouter.post('/projects/import-zip', uploadZip.single('file'), (req, res) => {
  const file = req.file;
  if (!file) {
    res.status(400).json({ error: 'Vui lòng chọn tệp .zip.' });
    return;
  }

  const rawName = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  if (!rawName || rawName.length > 100) {
    res.status(400).json({ error: 'Tên đồ án không hợp lệ (1–100 ký tự).' });
    return;
  }

  const compilerRaw =
    typeof req.body?.compiler === 'string' ? req.body.compiler : 'auto';
  const explicitCompiler: CompilerEngine | null = VALID_COMPILERS.has(
    compilerRaw as CompilerEngine,
  )
    ? (compilerRaw as CompilerEngine)
    : null;

  const maxClientsRaw = Number(req.body?.maxClients);
  const maxClients =
    Number.isInteger(maxClientsRaw) && maxClientsRaw >= 1 && maxClientsRaw <= 50
      ? maxClientsRaw
      : config.maxClientsPerProject;

  const projectId = generateProjectId();
  try {
    const result = extractZipIntoProject(projectId, file.buffer, {
      mode: 'replace',
    });

    const resolvedCompiler: CompilerEngine =
      explicitCompiler ?? result.detectedCompiler ?? 'xelatex';

    const created = createProjectRecord({
      id: projectId,
      name: rawName,
      compiler: resolvedCompiler,
      mainFile: result.detectedMainFile || 'main.tex',
      maxClients,
    });

    res.status(201).json({
      project: formatAdminProject(created),
      importedCount: result.importedCount,
    });
  } catch (err) {
    removeProjectWorkspace(projectId);
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Không thể tạo đồ án từ tệp ZIP.',
    });
  }
});

adminRouter.patch('/projects/:projectId', (req, res) => {
  const projectId = String(req.params.projectId);
  const existing = getProjectById(projectId);
  if (!existing) {
    res.status(404).json({ error: 'Không tìm thấy đồ án.' });
    return;
  }

  const patch: {
    name?: string;
    compiler?: CompilerEngine;
    main_file?: string;
    max_clients?: number;
  } = {};

  if (typeof req.body?.name === 'string') {
    const trimmed = req.body.name.trim();
    if (!trimmed || trimmed.length > 100) {
      res.status(400).json({ error: 'Tên đồ án phải từ 1–100 ký tự.' });
      return;
    }
    patch.name = trimmed;
  }

  if (typeof req.body?.compiler === 'string') {
    if (!VALID_COMPILERS.has(req.body.compiler as CompilerEngine)) {
      res.status(400).json({ error: 'Trình biên dịch không hợp lệ.' });
      return;
    }
    patch.compiler = req.body.compiler as CompilerEngine;
  }

  if (typeof req.body?.mainFile === 'string' && req.body.mainFile.trim()) {
    patch.main_file = req.body.mainFile.trim();
  }

  if (req.body?.maxClients !== undefined) {
    const n = Number(req.body.maxClients);
    if (!Number.isInteger(n) || n < 1 || n > 50) {
      res.status(400).json({ error: 'Số người tối đa phải từ 1–50.' });
      return;
    }
    patch.max_clients = n;
  }

  const updated = updateProjectRecord(projectId, patch)!;
  wsHub.broadcastToProject(projectId, {
    type: 'project:updated',
    project: sanitizeProjectForClient(updated),
  });

  res.json({ project: formatAdminProject(updated) });
});

adminRouter.post('/projects/:projectId/rotate-keys', (req, res) => {
  const projectId = String(req.params.projectId);
  const targetRaw = typeof req.body?.target === 'string' ? req.body.target : 'both';
  const target: 'edit' | 'view' | 'both' =
    targetRaw === 'edit' || targetRaw === 'view' || targetRaw === 'both'
      ? targetRaw
      : 'both';

  const updated = rotateProjectKeys(projectId, target);
  if (!updated) {
    res.status(404).json({ error: 'Không tìm thấy đồ án.' });
    return;
  }

  const kickTarget = target === 'both' ? 'all' : target;
  wsHub.kickSessions(
    projectId,
    kickTarget,
    'Access Key của đồ án đã được Admin cấp lại. Vui lòng dùng key mới.',
  );

  res.json({ project: formatAdminProject(updated) });
});

adminRouter.delete('/projects/:projectId', (req, res) => {
  const projectId = String(req.params.projectId);
  const existing = getProjectById(projectId);
  if (!existing) {
    res.status(404).json({ error: 'Không tìm thấy đồ án.' });
    return;
  }

  wsHub.kickSessions(projectId, 'all', 'Đồ án đã bị Admin xóa.');
  yjsStore.dropProjectDocs(projectId);
  compileQueue.clearProjectState(projectId);
  removeProjectWorkspace(projectId);
  deleteProjectRecord(projectId);

  res.json({ deleted: true, id: projectId });
});
