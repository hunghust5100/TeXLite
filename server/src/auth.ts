import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { config } from './config.js';
import {
  findProjectByKey,
  getProjectById,
  type ProjectRecord,
} from './db.js';

export type AuthRole = 'admin' | 'edit' | 'view';

export interface ResolvedAuth {
  role: AuthRole;
  project?: ProjectRecord;
  keyValue: string;
}

export interface WsTicketPayload {
  role: AuthRole;
  projectId: string;
  keySnapshot: string;
  createdAt: number;
}

declare global {
  namespace Express {
    interface Request {
      auth?: ResolvedAuth;
    }
  }
}

const adminKeyDigest = crypto
  .createHash('sha256')
  .update(config.adminKey)
  .digest();

export function isAdminKey(candidate: string): boolean {
  if (!candidate) return false;
  const candidateDigest = crypto
    .createHash('sha256')
    .update(candidate)
    .digest();
  return crypto.timingSafeEqual(adminKeyDigest, candidateDigest);
}

export function resolveAccessKey(key: string): ResolvedAuth | null {
  const trimmed = key.trim();
  if (!trimmed) return null;

  if (isAdminKey(trimmed)) {
    return { role: 'admin', keyValue: trimmed };
  }

  const found = findProjectByKey(trimmed);
  if (!found) return null;

  return {
    role: found.role,
    project: found.project,
    keyValue: trimmed,
  };
}

export function extractKeyFromRequest(req: Request): string {
  const header = req.header('x-access-key');
  if (header) return header.trim();
  const authHeader = req.header('authorization');
  if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
    return authHeader.slice(7).trim();
  }
  return '';
}

// Simple sliding-window failed-auth rate limiter per IP
const failedAuthMap = new Map<string, number[]>();
const AUTH_WINDOW_MS = 60_000;
const MAX_FAILED_ATTEMPTS = 20;

export function getClientIp(req: Request): string {
  const forwarded = req.header('x-forwarded-for');
  if (forwarded) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket.remoteAddress || 'unknown';
}

export function isRateLimited(ip: string): boolean {
  const now = Date.now();
  const list = (failedAuthMap.get(ip) || []).filter(
    (ts) => now - ts < AUTH_WINDOW_MS,
  );
  failedAuthMap.set(ip, list);
  return list.length >= MAX_FAILED_ATTEMPTS;
}

export function recordFailedAuth(ip: string): void {
  const now = Date.now();
  const list = (failedAuthMap.get(ip) || []).filter(
    (ts) => now - ts < AUTH_WINDOW_MS,
  );
  list.push(now);
  failedAuthMap.set(ip, list);
}

setInterval(() => {
  const now = Date.now();
  for (const [ip, list] of failedAuthMap.entries()) {
    const kept = list.filter((ts) => now - ts < AUTH_WINDOW_MS);
    if (kept.length === 0) failedAuthMap.delete(ip);
    else failedAuthMap.set(ip, kept);
  }
}, 60_000).unref();

// One-time WebSocket auth tickets (30s TTL)
const wsTickets = new Map<string, WsTicketPayload>();
const WS_TICKET_TTL_MS = 30_000;

export function issueWsTicket(payload: Omit<WsTicketPayload, 'createdAt'>): string {
  const token = crypto.randomBytes(24).toString('base64url');
  wsTickets.set(token, { ...payload, createdAt: Date.now() });
  return token;
}

export function consumeWsTicket(token: string): WsTicketPayload | null {
  const payload = wsTickets.get(token);
  if (!payload) return null;
  wsTickets.delete(token);
  if (Date.now() - payload.createdAt > WS_TICKET_TTL_MS) {
    return null;
  }
  return payload;
}

setInterval(() => {
  const now = Date.now();
  for (const [token, payload] of wsTickets.entries()) {
    if (now - payload.createdAt > WS_TICKET_TTL_MS) {
      wsTickets.delete(token);
    }
  }
}, 30_000).unref();

// Express middlewares
export function requireAdmin(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const ip = getClientIp(req);
  if (isRateLimited(ip)) {
    res.status(429).json({ error: 'Quá nhiều lần thử sai khóa. Vui lòng đợi 1 phút.' });
    return;
  }

  const key = extractKeyFromRequest(req);
  if (!isAdminKey(key)) {
    recordFailedAuth(ip);
    res.status(401).json({ error: 'Yêu cầu khóa quản trị (Admin Key) hợp lệ.' });
    return;
  }

  req.auth = { role: 'admin', keyValue: key };
  next();
}

export function requireProjectAccess(minRole: 'view' | 'edit') {
  return (req: Request, res: Response, next: NextFunction): void => {
    const ip = getClientIp(req);
    if (isRateLimited(ip)) {
      res.status(429).json({ error: 'Quá nhiều lần thử sai khóa. Vui lòng đợi 1 phút.' });
      return;
    }

    const projectId = String(req.params.projectId || '');
    const key = extractKeyFromRequest(req);
    const resolved = resolveAccessKey(key);

    if (!resolved) {
      recordFailedAuth(ip);
      res.status(401).json({ error: 'Access Key không hợp lệ.' });
      return;
    }

    if (resolved.role === 'admin') {
      const project = getProjectById(projectId);
      if (!project) {
        res.status(404).json({ error: 'Không tìm thấy đồ án.' });
        return;
      }
      req.auth = { role: 'admin', project, keyValue: key };
      next();
      return;
    }

    if (!resolved.project || resolved.project.id !== projectId) {
      res.status(403).json({ error: 'Key này không có quyền truy cập đồ án được yêu cầu.' });
      return;
    }

    if (minRole === 'edit' && resolved.role !== 'edit') {
      res.status(403).json({ error: 'Chế độ chỉ xem (View-only) không được phép chỉnh sửa.' });
      return;
    }

    req.auth = resolved;
    next();
  };
}
