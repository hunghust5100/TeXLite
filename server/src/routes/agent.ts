import { Router } from 'express';

export const agentRouter = Router();

const CLI_SCRIPT = `#!/usr/bin/env node
/**
 * TeXLite Zero-Dependency CLI & Two-Way Live Sync for Coding Agents
 * Requires Node.js 18+ (no npm install needed).
 *
 * Usage:
 *   node texlite.mjs init <server_url> <edit_or_view_key>
 *   node texlite.mjs tree
 *   node texlite.mjs read <path> [startLine] [endLine]
 *   node texlite.mjs write <path> [localFile]        (or pipe stdin)
 *   node texlite.mjs grep <query>
 *   node texlite.mjs compile
 *   node texlite.mjs pull [dir]
 *   node texlite.mjs push [dir] [--compile]
 *   node texlite.mjs watch [dir] [--no-compile]      (live 2-way sync!)
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const CONFIG_FILE = '.texlite.json';
const TEXT_EXTS = new Set([
  '.tex', '.bib', '.bst', '.cls', '.sty', '.dtx', '.ins',
  '.txt', '.md', '.json', '.csv', '.yaml', '.yml', '.cfg', '.def', '.clo',
]);

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function isTextExt(p) {
  return TEXT_EXTS.has(path.extname(p).toLowerCase());
}

function loadConfig(baseDir = process.cwd()) {
  const envUrl = process.env.TEXLITE_URL;
  const envKey = process.env.TEXLITE_KEY;
  if (envUrl && envKey) {
    return { url: envUrl.replace(/\\/+$/, ''), key: envKey.trim() };
  }
  const cfgPath = path.join(baseDir, CONFIG_FILE);
  if (fs.existsSync(cfgPath)) {
    const data = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    if (data.url && data.key) {
      return { url: String(data.url).replace(/\\/+$/, ''), key: String(data.key).trim() };
    }
  }
  console.error('Missing config. Run: node texlite.mjs init <url> <key> (or set TEXLITE_URL & TEXLITE_KEY)');
  process.exit(1);
}

async function apiJson(cfg, urlPath, { method = 'GET', body, form } = {}) {
  const headers = { 'X-Access-Key': cfg.key };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(\`\${cfg.url}\${urlPath}\`, {
    method,
    headers,
    body: form ?? (body !== undefined ? JSON.stringify(body) : undefined),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  if (!res.ok) {
    throw new Error(json?.error || \`HTTP \${res.status}: \${text.slice(0, 200)}\`);
  }
  return json;
}

async function resolveProject(cfg) {
  const info = await apiJson(cfg, '/api/auth/resolve', {
    method: 'POST',
    body: { key: cfg.key },
  });
  if (!info.project) {
    throw new Error('Use a project Edit Key (ed_...) or View Key (vw_...) with texlite.mjs.');
  }
  return info;
}

function walkLocalFiles(rootDir, prefix = '') {
  const out = [];
  if (!fs.existsSync(rootDir)) return out;
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === 'texlite.mjs') continue;
    if (entry.isSymbolicLink()) continue;
    const rel = prefix ? \`\${prefix}/\${entry.name}\` : entry.name;
    const abs = path.join(rootDir, entry.name);
    if (entry.isDirectory()) out.push(...walkLocalFiles(abs, rel));
    else if (entry.isFile()) out.push({ rel, abs });
  }
  return out;
}

async function pullAll(cfg, projectId, targetDir) {
  fs.mkdirSync(targetDir, { recursive: true });
  const manifest = await apiJson(cfg, \`/api/projects/\${projectId}/manifest\`);
  const syncedHashes = new Map();
  let updated = 0;

  for (const f of manifest.files) {
    const abs = path.join(targetDir, f.path);
    const localHash = fs.existsSync(abs) ? sha256(fs.readFileSync(abs)) : null;
    if (localHash === f.sha256) {
      syncedHashes.set(f.path, f.sha256);
      continue;
    }
    const res = await fetch(
      \`\${cfg.url}/api/projects/\${projectId}/raw?path=\${encodeURIComponent(f.path)}\`,
      { headers: { 'X-Access-Key': cfg.key } },
    );
    if (!res.ok) continue;
    const buf = Buffer.from(await res.arrayBuffer());
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, buf);
    syncedHashes.set(f.path, sha256(buf));
    updated++;
  }
  return { manifest, syncedHashes, updated };
}

async function pushFile(cfg, projectId, rel, abs) {
  const buf = fs.readFileSync(abs);
  if (isTextExt(rel)) {
    const content = buf.toString('utf8');
    const res = await apiJson(cfg, \`/api/projects/\${projectId}/files/content\`, {
      method: 'PUT',
      body: { path: rel, content },
    });
    return res.sha256;
  }
  const form = new FormData();
  const folder = path.dirname(rel);
  if (folder && folder !== '.') form.append('folder', folder);
  form.append('files', new Blob([buf]), path.basename(rel));
  await apiJson(cfg, \`/api/projects/\${projectId}/upload\`, { method: 'POST', form });
  return sha256(buf);
}

async function runCompile(cfg, projectId) {
  const { compileState } = await apiJson(cfg, \`/api/projects/\${projectId}/compile\`, {
    method: 'POST',
  });
  const sec = compileState.durationMs ? \`(\${(compileState.durationMs / 1000).toFixed(1)}s)\` : '';
  console.log(\`[compile] \${compileState.status.toUpperCase()} \${sec} pdfVersion=\${compileState.pdfVersion}\`);
  for (const d of compileState.diagnostics || []) {
    const loc = d.file ? \`\${d.file}\${d.line ? ':' + d.line : ''}\` : 'latex';
    console.log(\`  [\${d.severity}] \${loc}: \${d.message}\`);
  }
  return compileState;
}

async function main() {
  const args = process.argv.slice(2);
  const cmd = args[0];

  if (!cmd || cmd === 'help' || cmd === '--help') {
    console.log('Commands: init <url> <key> | tree | read <path> [start] [end] | write <path> [file] | grep <q> | compile | pull [dir] | push [dir] [--compile] | watch [dir] [--no-compile]');
    return;
  }

  if (cmd === 'init') {
    const url = (args[1] || '').replace(/\\/+$/, '');
    const key = (args[2] || '').trim();
    if (!url || !key) {
      console.error('Usage: node texlite.mjs init <server_url> <key>');
      process.exit(1);
    }
    const cfg = { url, key };
    const info = await resolveProject(cfg);
    fs.writeFileSync(path.join(process.cwd(), CONFIG_FILE), JSON.stringify(cfg, null, 2) + '\\n');
    console.log(\`Initialized .texlite.json -> "\${info.project.name}" (role: \${info.role}, compiler: \${info.project.compiler})\`);
    return;
  }

  const cfg = loadConfig();
  const { project, role } = await resolveProject(cfg);

  if (cmd === 'tree') {
    const m = await apiJson(cfg, \`/api/projects/\${project.id}/manifest\`);
    console.log(\`Project: \${m.name} | compiler=\${m.compiler} | main=\${m.mainFile} | status=\${m.lastCompileStatus}\`);
    for (const f of m.files) {
      console.log(\`  \${f.path} (\${f.kind}, \${f.size}B)\`);
    }
    return;
  }

  if (cmd === 'read') {
    const filePath = args[1];
    if (!filePath) throw new Error('Usage: node texlite.mjs read <path> [startLine] [endLine]');
    const qs = new URLSearchParams({ path: filePath, numbered: '1' });
    if (args[2]) qs.set('startLine', args[2]);
    if (args[3]) qs.set('endLine', args[3]);
    const res = await apiJson(cfg, \`/api/projects/\${project.id}/files/content?\${qs}\`);
    console.log(\`# \${res.path} (lines \${res.startLine}-\${res.endLine}/\${res.totalLines}, sha256=\${res.sha256.slice(0, 12)})\`);
    console.log(res.content);
    return;
  }

  if (cmd === 'write') {
    const filePath = args[1];
    if (!filePath) throw new Error('Usage: node texlite.mjs write <path> [localFile]');
    const content = args[2]
      ? fs.readFileSync(args[2], 'utf8')
      : fs.readFileSync(0, 'utf8');
    const res = await apiJson(cfg, \`/api/projects/\${project.id}/files/content\`, {
      method: 'PUT',
      body: { path: filePath, content },
    });
    console.log(\`Wrote \${res.path} (\${res.totalLines} lines, sha256=\${res.sha256.slice(0, 12)})\`);
    return;
  }

  if (cmd === 'grep') {
    const q = args.slice(1).join(' ');
    if (!q) throw new Error('Usage: node texlite.mjs grep <query>');
    const res = await apiJson(cfg, \`/api/projects/\${project.id}/search?q=\${encodeURIComponent(q)}\`);
    for (const m of res.matches) {
      console.log(\`\${m.file}:\${m.line}: \${m.text}\`);
    }
    return;
  }

  if (cmd === 'compile') {
    const state = await runCompile(cfg, project.id);
    process.exit(state.status === 'success' ? 0 : 1);
  }

  if (cmd === 'pull') {
    const dir = path.resolve(args[1] || '.');
    const { manifest, updated } = await pullAll(cfg, project.id, dir);
    console.log(\`Pulled "\${manifest.name}" -> \${dir} (\${updated} updated / \${manifest.files.length} total)\`);
    return;
  }

  if (cmd === 'push') {
    const doCompile = args.includes('--compile');
    const dirArg = args.slice(1).find((a) => !a.startsWith('--')) || '.';
    const dir = path.resolve(dirArg);
    const manifest = await apiJson(cfg, \`/api/projects/\${project.id}/manifest\`);
    const remoteMap = new Map(manifest.files.map((f) => [f.path, f.sha256]));
    const localFiles = walkLocalFiles(dir);
    let pushed = 0;

    for (const f of localFiles) {
      const localHash = sha256(fs.readFileSync(f.abs));
      if (remoteMap.get(f.rel) === localHash) continue;
      await pushFile(cfg, project.id, f.rel, f.abs);
      console.log(\`  pushed \${f.rel}\`);
      pushed++;
    }
    console.log(\`Pushed \${pushed} changed file(s).\`);
    if (doCompile) {
      const state = await runCompile(cfg, project.id);
      process.exit(state.status === 'success' ? 0 : 1);
    }
    return;
  }

  if (cmd === 'watch') {
    const autoCompile = !args.includes('--no-compile') && role !== 'view';
    const dirArg = args.slice(1).find((a) => !a.startsWith('--')) || '.';
    const dir = path.resolve(dirArg);
    const { syncedHashes } = await pullAll(cfg, project.id, dir);
    console.log(\`[watch] Syncing "\${project.name}" <-> \${dir} (role=\${role}, autoCompile=\${autoCompile})\`);
    console.log('[watch] Edit any local file with Claude Code / Cursor / Antigravity / Codex — changes sync live!');

    let pendingPush = new Set();
    let pushTimer = null;
    let syncing = false;

    const flushLocalChanges = async () => {
      if (syncing || pendingPush.size === 0 || role === 'view') return;
      syncing = true;
      const batch = Array.from(pendingPush);
      pendingPush.clear();
      let anyPushed = false;
      try {
        for (const rel of batch) {
          const abs = path.join(dir, rel);
          if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) continue;
          const localHash = sha256(fs.readFileSync(abs));
          if (syncedHashes.get(rel) === localHash) continue;
          const newHash = await pushFile(cfg, project.id, rel, abs);
          syncedHashes.set(rel, newHash);
          console.log(\`[push] \${rel}\`);
          anyPushed = true;
        }
        if (anyPushed && autoCompile) {
          await runCompile(cfg, project.id);
        }
      } catch (err) {
        console.error(\`[push error] \${err.message}\`);
      } finally {
        syncing = false;
      }
    };

    const schedulePush = (rel) => {
      if (!rel) return;
      const clean = rel.replace(/\\\\/g, '/');
      if (
        clean.startsWith('.') ||
        clean.includes('/.') ||
        clean === 'texlite.mjs' ||
        clean.startsWith('node_modules/')
      ) return;
      pendingPush.add(clean);
      if (pushTimer) clearTimeout(pushTimer);
      pushTimer = setTimeout(() => void flushLocalChanges(), 400);
    };

    // Watch local filesystem (polling fallback + fs.watch)
    try {
      fs.watch(dir, { recursive: true }, (_event, filename) => {
        if (filename) schedulePush(String(filename));
      });
    } catch {
      // Some Linux systems without recursive fs.watch rely on interval scan below
    }

    // Periodic 2-way check every 2.5s (handles remote teammate edits + non-recursive fs.watch fallback)
    setInterval(async () => {
      if (syncing) return;
      syncing = true;
      try {
        // 1. Check local edits missed by fs.watch
        if (role !== 'view') {
          let anyPushed = false;
          for (const f of walkLocalFiles(dir)) {
            const localHash = sha256(fs.readFileSync(f.abs));
            if (syncedHashes.get(f.rel) !== localHash) {
              const newHash = await pushFile(cfg, project.id, f.rel, f.abs);
              syncedHashes.set(f.rel, newHash);
              console.log(\`[push] \${f.rel}\`);
              anyPushed = true;
            }
          }
          if (anyPushed && autoCompile) {
            await runCompile(cfg, project.id);
          }
        }

        // 2. Pull remote teammate edits
        const manifest = await apiJson(cfg, \`/api/projects/\${project.id}/manifest\`);
        for (const f of manifest.files) {
          if (syncedHashes.get(f.path) === f.sha256) continue;
          const abs = path.join(dir, f.path);
          const localHash = fs.existsSync(abs) ? sha256(fs.readFileSync(abs)) : null;
          if (localHash === f.sha256) {
            syncedHashes.set(f.path, f.sha256);
            continue;
          }
          const res = await fetch(
            \`\${cfg.url}/api/projects/\${project.id}/raw?path=\${encodeURIComponent(f.path)}\`,
            { headers: { 'X-Access-Key': cfg.key } },
          );
          if (!res.ok) continue;
          const buf = Buffer.from(await res.arrayBuffer());
          fs.mkdirSync(path.dirname(abs), { recursive: true });
          fs.writeFileSync(abs, buf);
          syncedHashes.set(f.path, sha256(buf));
          console.log(\`[pull] \${f.path}\`);
        }
      } catch (err) {
        console.error(\`[sync] \${err.message}\`);
      } finally {
        syncing = false;
      }
    }, 2500);

    return;
  }

  throw new Error(\`Unknown command: \${cmd}\`);
}

main().catch((err) => {
  console.error(\`Error: \${err.message}\`);
  process.exit(1);
});
`;

function buildAgentGuide(origin: string): string {
  return `# TeXLite — Coding Agent Integration Guide

TeXLite exposes 3 ways for client-side coding agents (Claude Code, Cursor, Antigravity, Codex, Windsurf, Cline) to read, edit, and compile LaTeX projects collaboratively in real time. All edits sync live to open browsers via minimal Yjs diffs without disrupting human teammates.

Authentication: Pass the project **Edit Key** (\`ed_...\`) or **View Key** (\`vw_...\`) via header \`X-Access-Key: <KEY>\` or \`Authorization: Bearer <KEY>\`.

---

## 1. MCP Server (Streamable HTTP / JSON-RPC 2.0) — Recommended

- **Endpoint**: \`POST ${origin}/api/mcp\`
- **Header**: \`X-Access-Key: <EDIT_OR_VIEW_KEY>\` (or \`Authorization: Bearer <KEY>\`)
- **Tools**:
  - Read-only: \`list_files\`, \`read_file\`, \`search_files\`, \`get_compile_log\`
  - Edit-only: \`write_file\`, \`edit_file\`, \`upload_image\`, \`create_folder\`, \`rename_file\`, \`delete_file\`, \`compile_latex\`, \`set_project_settings\`

---

## 2. Zero-Dependency Local Sync CLI (\`texlite.mjs\`)

Ideal when you want your local coding agent to edit real files in a local folder while previewing live PDFs in the browser:

\`\`\`bash
mkdir my-report && cd my-report
curl -fsSL ${origin}/agent/texlite.mjs -o texlite.mjs
node texlite.mjs init ${origin} <EDIT_KEY>
node texlite.mjs watch .
\`\`\`

Other CLI commands: \`tree\`, \`read <path> [start] [end]\`, \`write <path>\`, \`grep <query>\`, \`compile\`, \`pull [dir]\`, \`push [dir] --compile\`.

---

## 3. Direct HTTP REST API

First resolve your key to get \`project.id\`:
- \`POST ${origin}/api/auth/resolve\` with JSON \`{"key":"<KEY>"}\`

Then operate on \`/api/projects/:projectId\`:
- \`GET /manifest\` — list files with sha256, compiler, mainFile
- \`GET /files/content?path=main.tex&startLine=1&endLine=200&numbered=1\` — read live text + sha256
- \`PUT /files/content\` — \`{"path":"main.tex","content":"...","expectedSha256":"..."}\`
- \`PUT /files/binary\` — \`{"path":"figures/arch.png","contentBase64":"..."}\` (upload image/PDF assets via JSON base64)
- \`POST /files/patch\` — \`{"path":"main.tex","edits":[{"target":"old","replacement":"new"}]}\` (or \`startLine\`/\`endLine\`)
- \`GET /search?q=chapter\` — grep across all text files
- \`POST /compile\` — compile PDF and return structured \`diagnostics: [{file, line, severity, message}]\`
- \`GET /compile/status\` — read latest compile result without re-compiling
- \`GET /pdf\` — download compiled PDF
`;
}

agentRouter.get('/agent/texlite.mjs', (_req, res) => {
  res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.send(CLI_SCRIPT);
});

agentRouter.get(['/api/agent/guide', '/llms.txt'], (req, res) => {
  const proto = req.header('x-forwarded-proto') || req.protocol || 'http';
  const host = req.header('x-forwarded-host') || req.header('host') || 'localhost:3000';
  res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
  res.send(buildAgentGuide(`${proto}://${host}`));
});
