import crypto from 'node:crypto';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';

export type CompilerEngine = 'xelatex' | 'pdflatex' | 'lualatex';
export type CompileStatus = 'idle' | 'queued' | 'compiling' | 'success' | 'error';

export interface ProjectRecord {
  id: string;
  name: string;
  edit_key: string;
  view_key: string;
  compiler: CompilerEngine;
  main_file: string;
  max_clients: number;
  pdf_version: number;
  last_compile_status: CompileStatus;
  last_compile_duration_ms: number | null;
  last_compiled_at: string | null;
  created_at: string;
  updated_at: string;
}

fs.mkdirSync(config.dataDir, { recursive: true });
fs.mkdirSync(config.projectsDir, { recursive: true });

const db = new DatabaseSync(config.dbPath);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

db.exec(`
  CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    edit_key TEXT NOT NULL UNIQUE,
    view_key TEXT NOT NULL UNIQUE,
    compiler TEXT NOT NULL DEFAULT 'xelatex',
    main_file TEXT NOT NULL DEFAULT 'main.tex',
    max_clients INTEGER NOT NULL DEFAULT 10,
    pdf_version INTEGER NOT NULL DEFAULT 0,
    last_compile_status TEXT NOT NULL DEFAULT 'idle',
    last_compile_duration_ms INTEGER,
    last_compiled_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_projects_edit_key ON projects(edit_key);
  CREATE INDEX IF NOT EXISTS idx_projects_view_key ON projects(view_key);
`);

export function generateKey(prefix: 'ed' | 'vw'): string {
  return `${prefix}_${crypto.randomBytes(18).toString('base64url')}`;
}

export function generateProjectId(): string {
  return crypto.randomBytes(6).toString('hex');
}

export function listProjects(): ProjectRecord[] {
  const stmt = db.prepare(
    'SELECT * FROM projects ORDER BY datetime(created_at) DESC',
  );
  return stmt.all() as unknown as ProjectRecord[];
}

export function getProjectById(id: string): ProjectRecord | null {
  const stmt = db.prepare('SELECT * FROM projects WHERE id = ?');
  const row = stmt.get(id) as unknown as ProjectRecord | undefined;
  return row ?? null;
}

export function findProjectByKey(
  key: string,
): { project: ProjectRecord; role: 'edit' | 'view' } | null {
  const byEdit = db
    .prepare('SELECT * FROM projects WHERE edit_key = ?')
    .get(key) as unknown as ProjectRecord | undefined;
  if (byEdit) {
    return { project: byEdit, role: 'edit' };
  }
  const byView = db
    .prepare('SELECT * FROM projects WHERE view_key = ?')
    .get(key) as unknown as ProjectRecord | undefined;
  if (byView) {
    return { project: byView, role: 'view' };
  }
  return null;
}

export function createProjectRecord(input: {
  id: string;
  name: string;
  compiler: CompilerEngine;
  mainFile: string;
  maxClients: number;
}): ProjectRecord {
  const now = new Date().toISOString();
  const editKey = generateKey('ed');
  const viewKey = generateKey('vw');

  db.prepare(
    `INSERT INTO projects (
      id, name, edit_key, view_key, compiler, main_file, max_clients,
      pdf_version, last_compile_status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'idle', ?, ?)`,
  ).run(
    input.id,
    input.name,
    editKey,
    viewKey,
    input.compiler,
    input.mainFile,
    input.maxClients,
    now,
    now,
  );

  return getProjectById(input.id)!;
}

export function updateProjectRecord(
  id: string,
  patch: {
    name?: string;
    compiler?: CompilerEngine;
    main_file?: string;
    max_clients?: number;
  },
): ProjectRecord | null {
  const existing = getProjectById(id);
  if (!existing) return null;

  const now = new Date().toISOString();
  db.prepare(
    `UPDATE projects
     SET name = ?, compiler = ?, main_file = ?, max_clients = ?, updated_at = ?
     WHERE id = ?`,
  ).run(
    patch.name ?? existing.name,
    patch.compiler ?? existing.compiler,
    patch.main_file ?? existing.main_file,
    patch.max_clients ?? existing.max_clients,
    now,
    id,
  );

  return getProjectById(id);
}

export function rotateProjectKeys(
  id: string,
  target: 'edit' | 'view' | 'both',
): ProjectRecord | null {
  const existing = getProjectById(id);
  if (!existing) return null;

  const newEditKey =
    target === 'edit' || target === 'both' ? generateKey('ed') : existing.edit_key;
  const newViewKey =
    target === 'view' || target === 'both' ? generateKey('vw') : existing.view_key;
  const now = new Date().toISOString();

  db.prepare(
    `UPDATE projects
     SET edit_key = ?, view_key = ?, updated_at = ?
     WHERE id = ?`,
  ).run(newEditKey, newViewKey, now, id);

  return getProjectById(id);
}

export function recordCompileResult(
  id: string,
  result: {
    status: CompileStatus;
    durationMs?: number;
    incrementPdfVersion?: boolean;
  },
): ProjectRecord | null {
  const existing = getProjectById(id);
  if (!existing) return null;

  const now = new Date().toISOString();
  const nextVersion = result.incrementPdfVersion
    ? existing.pdf_version + 1
    : existing.pdf_version;

  db.prepare(
    `UPDATE projects
     SET last_compile_status = ?,
         last_compile_duration_ms = ?,
         last_compiled_at = ?,
         pdf_version = ?,
         updated_at = ?
     WHERE id = ?`,
  ).run(
    result.status,
    result.durationMs ?? existing.last_compile_duration_ms,
    now,
    nextVersion,
    now,
    id,
  );

  return getProjectById(id);
}

export function deleteProjectRecord(id: string): boolean {
  const info = db.prepare('DELETE FROM projects WHERE id = ?').run(id);
  return info.changes > 0;
}

export function sanitizeProjectForClient(project: ProjectRecord) {
  return {
    id: project.id,
    name: project.name,
    compiler: project.compiler,
    mainFile: project.main_file,
    maxClients: project.max_clients,
    pdfVersion: project.pdf_version,
    lastCompileStatus: project.last_compile_status,
    lastCompileDurationMs: project.last_compile_duration_ms,
    lastCompiledAt: project.last_compiled_at,
    createdAt: project.created_at,
    updatedAt: project.updated_at,
  };
}
