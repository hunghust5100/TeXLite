import type {
  AdminProject,
  AuthRole,
  CompileState,
  CompilerEngine,
  FileTreeNode,
  ProjectSummary,
  TemplateOption,
} from './types';

async function apiRequest<T>(
  path: string,
  options: {
    method?: string;
    key?: string;
    body?: unknown;
    isFormData?: boolean;
  } = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.key) {
    headers['X-Access-Key'] = options.key;
  }
  if (!options.isFormData && options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(path, {
    method: options.method || 'GET',
    headers,
    body: options.isFormData
      ? (options.body as FormData)
      : options.body !== undefined
        ? JSON.stringify(options.body)
        : undefined,
  });

  if (!res.ok) {
    let message = `Lỗi HTTP ${res.status}`;
    try {
      const data = (await res.json()) as { error?: string };
      if (data.error) message = data.error;
    } catch {
      // ignore json parse failure
    }
    throw new Error(message);
  }

  return (await res.json()) as T;
}

export async function resolveAccessKey(key: string): Promise<{
  role: AuthRole;
  project?: ProjectSummary;
  compileState?: CompileState;
}> {
  return apiRequest('/api/auth/resolve', {
    method: 'POST',
    body: { key },
  });
}

export async function issueWsTicket(
  key: string,
  projectId: string,
): Promise<{ ticket: string }> {
  return apiRequest('/api/auth/ws-ticket', {
    method: 'POST',
    key,
    body: { projectId },
  });
}

export async function adminListTemplates(
  key: string,
): Promise<{ templates: TemplateOption[] }> {
  return apiRequest('/api/admin/templates', { key });
}

export async function adminListProjects(
  key: string,
): Promise<{ projects: AdminProject[] }> {
  return apiRequest('/api/admin/projects', { key });
}

export async function adminCreateProject(
  key: string,
  payload: {
    name: string;
    template: string;
    compiler: CompilerEngine;
    maxClients: number;
  },
): Promise<{ project: AdminProject }> {
  return apiRequest('/api/admin/projects', {
    method: 'POST',
    key,
    body: payload,
  });
}

export async function adminCreateProjectFromZip(
  key: string,
  payload: {
    name: string;
    file: File;
    compiler: CompilerEngine | 'auto';
    maxClients: number;
  },
): Promise<{ project: AdminProject; importedCount: number }> {
  const form = new FormData();
  form.append('name', payload.name);
  form.append('compiler', payload.compiler);
  form.append('maxClients', String(payload.maxClients));
  form.append('file', payload.file);
  return apiRequest('/api/admin/projects/import-zip', {
    method: 'POST',
    key,
    body: form,
    isFormData: true,
  });
}

export async function adminRotateKeys(
  key: string,
  projectId: string,
  target: 'edit' | 'view' | 'both',
): Promise<{ project: AdminProject }> {
  return apiRequest(`/api/admin/projects/${projectId}/rotate-keys`, {
    method: 'POST',
    key,
    body: { target },
  });
}

export async function adminDeleteProject(
  key: string,
  projectId: string,
): Promise<{ deleted: boolean }> {
  return apiRequest(`/api/admin/projects/${projectId}`, {
    method: 'DELETE',
    key,
  });
}

export async function getProjectInfo(
  key: string,
  projectId: string,
): Promise<{
  role: AuthRole;
  project: ProjectSummary;
  compileState: CompileState;
  hasPdf: boolean;
  onlineCount: number;
}> {
  return apiRequest(`/api/projects/${projectId}`, { key });
}

export async function updateProjectSettings(
  key: string,
  projectId: string,
  patch: { compiler?: CompilerEngine; mainFile?: string },
): Promise<{ project: ProjectSummary }> {
  return apiRequest(`/api/projects/${projectId}/settings`, {
    method: 'PATCH',
    key,
    body: patch,
  });
}

export async function triggerCompile(
  key: string,
  projectId: string,
): Promise<{ compileState: CompileState }> {
  return apiRequest(`/api/projects/${projectId}/compile`, {
    method: 'POST',
    key,
  });
}

export async function synctexForward(
  key: string,
  projectId: string,
  payload: { file: string; line: number; column?: number },
): Promise<{
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
}> {
  return apiRequest(`/api/projects/${projectId}/synctex/forward`, {
    method: 'POST',
    key,
    body: payload,
  });
}

export async function synctexInverse(
  key: string,
  projectId: string,
  payload: { page: number; x: number; y: number },
): Promise<{ file: string; line: number; column: number }> {
  return apiRequest(`/api/projects/${projectId}/synctex/inverse`, {
    method: 'POST',
    key,
    body: payload,
  });
}

export async function fetchPdfBytes(
  key: string,
  projectId: string,
  version: number,
): Promise<ArrayBuffer | null> {
  const res = await fetch(`/api/projects/${projectId}/pdf?v=${version}`, {
    headers: { 'X-Access-Key': key },
  });
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new Error(`Không thể tải PDF (HTTP ${res.status})`);
  }
  return await res.arrayBuffer();
}

export async function downloadProtectedFile(
  url: string,
  key: string,
  fallbackFilename: string,
): Promise<void> {
  const res = await fetch(url, {
    headers: { 'X-Access-Key': key },
  });
  if (!res.ok) {
    let msg = `Không thể tải tệp (HTTP ${res.status})`;
    try {
      const data = (await res.json()) as { error?: string };
      if (data.error) msg = data.error;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }

  const blob = await res.blob();
  const cd = res.headers.get('Content-Disposition') || '';
  const match = cd.match(/filename="([^"]+)"/);
  const filename = match ? match[1] : fallbackFilename;

  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

export async function getFileTree(
  key: string,
  projectId: string,
): Promise<{
  tree: FileTreeNode[];
  mainFile: string;
  sizeBytes: number;
  maxProjectSizeBytes: number;
}> {
  return apiRequest(`/api/projects/${projectId}/tree`, { key });
}

export async function fetchRawFileBlob(
  key: string,
  projectId: string,
  filePath: string,
): Promise<Blob> {
  const res = await fetch(
    `/api/projects/${projectId}/raw?path=${encodeURIComponent(filePath)}`,
    {
      headers: { 'X-Access-Key': key },
    },
  );
  if (!res.ok) {
    throw new Error(`Không thể đọc tệp "${filePath}"`);
  }
  return await res.blob();
}

export async function createFileOrFolder(
  key: string,
  projectId: string,
  payload: { path: string; type: 'file' | 'folder'; content?: string },
): Promise<{ path: string; tree: FileTreeNode[] }> {
  return apiRequest(`/api/projects/${projectId}/files`, {
    method: 'POST',
    key,
    body: payload,
  });
}

export async function renameFileOrFolder(
  key: string,
  projectId: string,
  oldPath: string,
  newPath: string,
): Promise<{ tree: FileTreeNode[]; mainFile: string }> {
  return apiRequest(`/api/projects/${projectId}/files`, {
    method: 'PATCH',
    key,
    body: { oldPath, newPath },
  });
}

export async function deleteFileOrFolder(
  key: string,
  projectId: string,
  filePath: string,
): Promise<{ tree: FileTreeNode[] }> {
  return apiRequest(
    `/api/projects/${projectId}/files?path=${encodeURIComponent(filePath)}`,
    {
      method: 'DELETE',
      key,
    },
  );
}

export async function uploadFiles(
  key: string,
  projectId: string,
  files: FileList | File[],
  folder?: string,
): Promise<{ uploaded: string[]; tree: FileTreeNode[] }> {
  const form = new FormData();
  if (folder) form.append('folder', folder);
  for (const f of Array.from(files)) {
    form.append('files', f);
  }
  return apiRequest(`/api/projects/${projectId}/upload`, {
    method: 'POST',
    key,
    body: form,
    isFormData: true,
  });
}

export async function importProjectZip(
  key: string,
  projectId: string,
  file: File,
  mode: 'merge' | 'replace',
): Promise<{ importedCount: number; mainFile: string; tree: FileTreeNode[] }> {
  const form = new FormData();
  form.append('file', file);
  form.append('mode', mode);
  return apiRequest(`/api/projects/${projectId}/import-zip`, {
    method: 'POST',
    key,
    body: form,
    isFormData: true,
  });
}
