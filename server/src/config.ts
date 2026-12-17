import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Look for .env at repo root (../../.env from server/src or server/dist) or cwd
const repoRoot = path.resolve(__dirname, '../..');
const rootEnvPath = path.join(repoRoot, '.env');
if (fs.existsSync(rootEnvPath)) {
  dotenv.config({ path: rootEnvPath });
} else {
  dotenv.config();
}

function intEnv(name: string, fallback: number, min = 1): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (Number.isNaN(parsed) || parsed < min) return fallback;
  return parsed;
}

let adminKey = (process.env.ADMIN_KEY || '').trim();
let generatedAdminKey = false;
if (!adminKey) {
  adminKey = `adm_${crypto.randomBytes(18).toString('base64url')}`;
  generatedAdminKey = true;
}

const rawDataDir = process.env.DATA_DIR || path.join(repoRoot, 'data');
const dataDir = path.isAbsolute(rawDataDir)
  ? rawDataDir
  : path.resolve(repoRoot, rawDataDir);

export const config = {
  port: intEnv('PORT', 3000),
  host: process.env.HOST || '0.0.0.0',
  dataDir,
  projectsDir: path.join(dataDir, 'projects'),
  dbPath: path.join(dataDir, 'db.sqlite'),
  clientDistDir: path.resolve(
    process.env.CLIENT_DIST_DIR || path.join(repoRoot, 'client', 'dist'),
  ),
  texmfDir: path.join(__dirname, 'compiler'),
  adminKey,
  generatedAdminKey,
  maxClientsPerProject: intEnv('MAX_CLIENTS_PER_PROJECT', 10),
  maxConcurrentCompiles: intEnv('MAX_CONCURRENT_COMPILES', 2),
  compileTimeoutMs: intEnv('COMPILE_TIMEOUT_MS', 45_000, 5_000),
  maxUploadMb: intEnv('MAX_UPLOAD_MB', 15),
  maxProjectSizeMb: intEnv('MAX_PROJECT_SIZE_MB', 200),
} as const;
