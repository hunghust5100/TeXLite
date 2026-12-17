import fs from 'node:fs';
import path from 'node:path';
import { Router, type Request, type Response } from 'express';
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
  extractKeyFromRequest,
  getClientIp,
  isRateLimited,
  recordFailedAuth,
  resolveAccessKey,
  type AuthRole,
} from '../auth.js';
import { wsHub } from '../collab/ws-hub.js';
import { yjsStore } from '../collab/yjs-store.js';
import { compileQueue } from '../compiler/queue.js';
import {
  getProjectById,
  sanitizeProjectForClient,
  updateProjectRecord,
  type CompilerEngine,
  type ProjectRecord,
} from '../db.js';
import { getProjectTree, resolveSafeSrcPath } from '../files.js';

export const mcpRouter = Router();

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

interface McpToolDef {
  name: string;
  description: string;
  readOnly?: boolean;
  inputSchema: Record<string, unknown>;
}

const ALL_TOOLS: McpToolDef[] = [
  {
    name: 'list_files',
    description:
      'List all files in the LaTeX project along with compiler, mainFile, sha256 hashes, and latest compile status.',
    readOnly: true,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'read_file',
    description:
      'Read a text file (.tex, .bib, .cls, .sty, etc.) with optional line range. Returns live collaborative content (including unsaved browser edits) and sha256.',
    readOnly: true,
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative path inside project, e.g. main.tex or chapters/chuong1.tex' },
        startLine: { type: 'integer', minimum: 1 },
        endLine: { type: 'integer', minimum: 1 },
        numbered: { type: 'boolean', description: 'Prefix each line with its 1-based line number (default true).' },
      },
      required: ['path'],
    },
  },
  {
    name: 'search_files',
    description: 'Search text across all .tex/.bib/.cls/.sty files in the project.',
    readOnly: true,
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Substring to search for' },
        caseSensitive: { type: 'boolean' },
        maxResults: { type: 'integer', minimum: 1, maximum: 300 },
      },
      required: ['query'],
    },
  },
  {
    name: 'get_compile_log',
    description: 'Get the latest LaTeX compile status, structured file:line diagnostics, and raw log without re-compiling.',
    readOnly: true,
    inputSchema: {
      type: 'object',
      properties: {
        includeRawLog: { type: 'boolean', description: 'Include raw latexmk stdout/stderr (default false).' },
      },
    },
  },
  {
    name: 'write_file',
    description:
      'Create a new text file or overwrite an existing text file. Syncs live to connected browsers via minimal Yjs diff without disrupting teammates.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative path inside project' },
        content: { type: 'string', description: 'Full file text content' },
        expectedSha256: { type: 'string', description: 'Optional sha256 from read_file for conflict protection' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'upload_image',
    description:
      'Upload or replace an image / figure asset (.png, .jpg, .jpeg, .gif, .webp, .svg, .pdf, .eps) using base64 content. Broadcasts immediately to online browsers and returns a ready-to-use \\includegraphics snippet.',
    inputSchema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Relative target path inside project, e.g. figures/architecture.png',
        },
        contentBase64: {
          type: 'string',
          description: 'Base64-encoded binary file content (optional data:image/...;base64, prefix allowed)',
        },
      },
      required: ['path', 'contentBase64'],
    },
  },
  {
    name: 'edit_file',
    description:
      'Apply one or more surgical edits (find/replace target OR 1-based startLine/endLine replacement) to a text file. Syncs live to connected browsers via Yjs.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative path inside project' },
        edits: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            properties: {
              target: { type: 'string', description: 'Exact text to replace' },
              replacement: { type: 'string', description: 'Replacement text' },
              replaceAll: { type: 'boolean' },
              startLine: { type: 'integer', minimum: 1 },
              endLine: { type: 'integer', minimum: 1 },
            },
            required: ['replacement'],
          },
        },
        expectedSha256: { type: 'string' },
      },
      required: ['path', 'edits'],
    },
  },
  {
    name: 'create_folder',
    description: 'Create a folder inside the project.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative folder path, e.g. chapters/appendix' },
      },
      required: ['path'],
    },
  },
  {
    name: 'rename_file',
    description: 'Rename or move a file or folder inside the project.',
    inputSchema: {
      type: 'object',
      properties: {
        oldPath: { type: 'string' },
        newPath: { type: 'string' },
      },
      required: ['oldPath', 'newPath'],
    },
  },
  {
    name: 'delete_file',
    description: 'Delete a file or folder (cannot delete the active mainFile).',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
      },
      required: ['path'],
    },
  },
  {
    name: 'compile_latex',
    description:
      'Compile the LaTeX project into PDF (same as Ctrl+S), broadcast the updated PDF to all online browsers, and return structured errors/warnings.',
    inputSchema: {
      type: 'object',
      properties: {
        includeRawLog: { type: 'boolean', description: 'Include raw log tail on failure (default false).' },
      },
    },
  },
  {
    name: 'set_project_settings',
    description: 'Change the LaTeX compiler (xelatex, pdflatex, lualatex) and/or mainFile.',
    inputSchema: {
      type: 'object',
      properties: {
        compiler: { type: 'string', enum: ['xelatex', 'pdflatex', 'lualatex'] },
        mainFile: { type: 'string' },
      },
    },
  },
];

function resolveMcpAuth(req: Request): {
  ok: true;
  role: AuthRole;
  project: ProjectRecord;
} | { ok: false; status: number; error: string } {
  const ip = getClientIp(req);
  if (isRateLimited(ip)) {
    return { ok: false, status: 429, error: 'Quá nhiều lần thử sai khóa.' };
  }

  const key = extractKeyFromRequest(req);
  const resolved = resolveAccessKey(key);
  if (!resolved) {
    recordFailedAuth(ip);
    return {
      ok: false,
      status: 401,
      error: 'Thiếu hoặc sai X-Access-Key / Authorization: Bearer <key>.',
    };
  }

  if (resolved.role === 'admin') {
    const projectId = String(
      req.query.projectId || req.header('x-project-id') || '',
    ).trim();
    if (!projectId) {
      return {
        ok: false,
        status: 400,
        error:
          'Khi dùng Admin Key với /api/mcp, hãy truyền thêm ?projectId=<id> hoặc dùng Edit Key (ed_...) của đồ án.',
      };
    }
    const project = getProjectById(projectId);
    if (!project) {
      return { ok: false, status: 404, error: 'Không tìm thấy đồ án.' };
    }
    return { ok: true, role: 'admin', project };
  }

  return { ok: true, role: resolved.role, project: resolved.project! };
}

function sendRpcResult(res: Response, id: string | number | null, result: unknown) {
  res.json({ jsonrpc: '2.0', id, result });
}

function sendRpcError(
  res: Response,
  id: string | number | null,
  code: number,
  message: string,
) {
  res.json({ jsonrpc: '2.0', id, error: { code, message } });
}

mcpRouter.get('/', (_req, res) => {
  res.status(405).json({
    error: 'Use POST /api/mcp with JSON-RPC 2.0 (MCP Streamable HTTP).',
  });
});

mcpRouter.post('/', async (req, res) => {
  const auth = resolveMcpAuth(req);
  if (!auth.ok) {
    res.status(auth.status).json({ error: auth.error });
    return;
  }

  const body = req.body as JsonRpcRequest;
  if (!body || typeof body !== 'object' || typeof body.method !== 'string') {
    sendRpcError(res, null, -32600, 'Invalid JSON-RPC 2.0 request');
    return;
  }

  const hasId = body.id !== undefined;
  const id = body.id ?? null;
  const canEdit = auth.role === 'edit' || auth.role === 'admin';
  const project = auth.project;

  // Notifications have no id -> return 202 Accepted
  if (!hasId || body.method === 'notifications/initialized') {
    res.status(202).end();
    return;
  }

  if (body.method === 'initialize') {
    const requestedVersion =
      typeof body.params?.protocolVersion === 'string'
        ? body.params.protocolVersion
        : '2025-03-26';
    sendRpcResult(res, id, {
      protocolVersion: requestedVersion,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'texlite-mcp', version: '1.0.0' },
      instructions: `Connected to TeXLite project "${project.name}" (role: ${auth.role}, compiler: ${project.compiler}, mainFile: ${project.main_file}). Use read_file / edit_file / write_file / compile_latex. Edits sync live to browsers.`,
    });
    return;
  }

  if (body.method === 'ping') {
    sendRpcResult(res, id, {});
    return;
  }

  if (body.method === 'tools/list') {
    const visible = ALL_TOOLS.filter((t) => canEdit || t.readOnly).map(
      ({ readOnly: _ro, ...rest }) => rest,
    );
    sendRpcResult(res, id, { tools: visible });
    return;
  }

  if (body.method !== 'tools/call') {
    sendRpcError(res, id, -32601, `Method not found: ${body.method}`);
    return;
  }

  const toolName = typeof body.params?.name === 'string' ? body.params.name : '';
  const args =
    body.params?.arguments && typeof body.params.arguments === 'object'
      ? (body.params.arguments as Record<string, unknown>)
      : {};

  const toolDef = ALL_TOOLS.find((t) => t.name === toolName);
  if (!toolDef) {
    sendRpcError(res, id, -32602, `Unknown tool: ${toolName}`);
    return;
  }

  if (!canEdit && !toolDef.readOnly) {
    sendRpcResult(res, id, {
      isError: true,
      content: [
        {
          type: 'text',
          text: 'Permission denied: View-only key cannot modify files or compile.',
        },
      ],
    });
    return;
  }

  try {
    let output: unknown;

    switch (toolName) {
      case 'list_files': {
        output = getProjectManifest(project.id);
        break;
      }
      case 'read_file': {
        const filePath = String(args.path || '');
        const numbered = args.numbered !== false;
        output = readProjectTextFile(project.id, filePath, {
          startLine:
            typeof args.startLine === 'number' ? args.startLine : undefined,
          endLine: typeof args.endLine === 'number' ? args.endLine : undefined,
          numbered,
        });
        break;
      }
      case 'search_files': {
        const query = String(args.query || '');
        const matches = searchProjectFiles(project.id, query, {
          caseSensitive: args.caseSensitive === true,
          maxResults:
            typeof args.maxResults === 'number' ? args.maxResults : undefined,
        });
        output = { query, count: matches.length, matches };
        break;
      }
      case 'get_compile_log': {
        const state = compileQueue.getState(project.id);
        output = {
          status: state.status,
          pdfVersion: state.pdfVersion,
          durationMs: state.durationMs,
          updatedAt: state.updatedAt,
          diagnostics: state.diagnostics,
          ...(args.includeRawLog ? { rawLog: state.rawLog.slice(-15_000) } : {}),
        };
        break;
      }
      case 'write_file': {
        const filePath = String(args.path || '');
        const content = typeof args.content === 'string' ? args.content : '';
        const expectedSha256 =
          typeof args.expectedSha256 === 'string'
            ? args.expectedSha256
            : undefined;
        output = writeProjectTextFile(project.id, filePath, content, {
          expectedSha256,
        });
        break;
      }
      case 'upload_image': {
        const filePath = String(args.path || '');
        const contentBase64 =
          typeof args.contentBase64 === 'string' ? args.contentBase64 : '';
        output = writeProjectBinaryFile(project.id, filePath, contentBase64);
        break;
      }
      case 'edit_file': {
        const filePath = String(args.path || '');
        const edits = Array.isArray(args.edits) ? (args.edits as PatchEdit[]) : [];
        const expectedSha256 =
          typeof args.expectedSha256 === 'string'
            ? args.expectedSha256
            : undefined;
        output = patchProjectTextFile(project.id, filePath, edits, {
          expectedSha256,
        });
        break;
      }
      case 'create_folder': {
        const { relPath, absPath } = resolveSafeSrcPath(
          project.id,
          String(args.path || ''),
        );
        fs.mkdirSync(absPath, { recursive: true });
        wsHub.broadcastToProject(project.id, {
          type: 'fs:changed',
          tree: getProjectTree(project.id),
        });
        output = { created: relPath };
        break;
      }
      case 'rename_file': {
        const oldR = resolveSafeSrcPath(project.id, String(args.oldPath || ''));
        const newR = resolveSafeSrcPath(project.id, String(args.newPath || ''));
        if (!fs.existsSync(oldR.absPath)) {
          throw new Error(`Không tìm thấy "${oldR.relPath}".`);
        }
        if (fs.existsSync(newR.absPath)) {
          throw new Error(`"${newR.relPath}" đã tồn tại.`);
        }
        yjsStore.flushProjectDocs(project.id);
        yjsStore.dropPathPrefix(project.id, oldR.relPath);
        fs.mkdirSync(path.dirname(newR.absPath), { recursive: true });
        fs.renameSync(oldR.absPath, newR.absPath);

        const fresh = getProjectById(project.id)!;
        if (fresh.main_file === oldR.relPath) {
          const updated = updateProjectRecord(project.id, {
            main_file: newR.relPath,
          })!;
          wsHub.broadcastToProject(project.id, {
            type: 'project:updated',
            project: sanitizeProjectForClient(updated),
          });
        }
        wsHub.broadcastToProject(project.id, {
          type: 'fs:changed',
          tree: getProjectTree(project.id),
          renamed: { oldPath: oldR.relPath, newPath: newR.relPath },
        });
        output = { oldPath: oldR.relPath, newPath: newR.relPath };
        break;
      }
      case 'delete_file': {
        const { relPath, absPath } = resolveSafeSrcPath(
          project.id,
          String(args.path || ''),
        );
        const fresh = getProjectById(project.id)!;
        if (
          relPath === fresh.main_file ||
          fresh.main_file.startsWith(`${relPath}/`)
        ) {
          throw new Error(
            `Không thể xóa file biên dịch chính "${fresh.main_file}".`,
          );
        }
        if (!fs.existsSync(absPath)) {
          throw new Error(`Không tìm thấy "${relPath}".`);
        }
        yjsStore.dropPathPrefix(project.id, relPath);
        fs.rmSync(absPath, { recursive: true, force: true });
        wsHub.broadcastToProject(project.id, {
          type: 'fs:changed',
          tree: getProjectTree(project.id),
          deleted: relPath,
        });
        output = { deleted: relPath };
        break;
      }
      case 'compile_latex': {
        const state = await compileQueue.enqueue(project.id);
        output = {
          status: state.status,
          pdfVersion: state.pdfVersion,
          durationMs: state.durationMs,
          diagnostics: state.diagnostics,
          ...(args.includeRawLog || state.status === 'error'
            ? { rawLogTail: state.rawLog.slice(-6000) }
            : {}),
        };
        break;
      }
      case 'set_project_settings': {
        const patch: { compiler?: CompilerEngine; main_file?: string } = {};
        if (
          args.compiler === 'xelatex' ||
          args.compiler === 'pdflatex' ||
          args.compiler === 'lualatex'
        ) {
          patch.compiler = args.compiler;
        }
        if (typeof args.mainFile === 'string' && args.mainFile.trim()) {
          const { relPath, absPath } = resolveSafeSrcPath(
            project.id,
            args.mainFile,
          );
          if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) {
            throw new Error(`Không tìm thấy file "${relPath}".`);
          }
          patch.main_file = relPath;
        }
        const updated = updateProjectRecord(project.id, patch)!;
        const sanitized = sanitizeProjectForClient(updated);
        wsHub.broadcastToProject(project.id, {
          type: 'project:updated',
          project: sanitized,
        });
        output = sanitized;
        break;
      }
      default:
        throw new Error(`Unhandled tool: ${toolName}`);
    }

    sendRpcResult(res, id, {
      content: [{ type: 'text', text: JSON.stringify(output, null, 2) }],
    });
  } catch (err) {
    sendRpcResult(res, id, {
      isError: true,
      content: [
        {
          type: 'text',
          text: err instanceof Error ? err.message : 'Lỗi thực thi công cụ MCP.',
        },
      ],
    });
  }
});
