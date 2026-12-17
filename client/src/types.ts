export type AuthRole = 'admin' | 'edit' | 'view';
export type CompilerEngine = 'xelatex' | 'pdflatex' | 'lualatex';
export type CompileStatus = 'idle' | 'queued' | 'compiling' | 'success' | 'error';

export interface ProjectSummary {
  id: string;
  name: string;
  compiler: CompilerEngine;
  mainFile: string;
  maxClients: number;
  pdfVersion: number;
  lastCompileStatus: CompileStatus;
  lastCompileDurationMs: number | null;
  lastCompiledAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminProject extends ProjectSummary {
  editKey: string;
  viewKey: string;
  onlineCount: number;
  sizeBytes: number;
}

export interface TemplateOption {
  id: 'vn-report-xelatex' | 'minimal-pdflatex' | 'empty';
  label: string;
  description: string;
  defaultCompiler: CompilerEngine;
}

export interface FileTreeNode {
  name: string;
  path: string;
  type: 'file' | 'folder';
  size?: number;
  kind?: 'text' | 'image' | 'binary';
  children?: FileTreeNode[];
}

export interface CompileDiagnostic {
  file: string;
  line: number | null;
  severity: 'error' | 'warning';
  message: string;
}

export interface CompileState {
  status: CompileStatus;
  pdfVersion: number;
  durationMs: number | null;
  diagnostics: CompileDiagnostic[];
  rawLog: string;
  updatedAt: string | null;
}

export interface PresenceUser {
  clientId: string;
  name: string;
  color: string;
  role: AuthRole;
  activeFile: string | null;
}
