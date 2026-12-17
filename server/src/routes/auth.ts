import { Router } from 'express';
import {
  extractKeyFromRequest,
  getClientIp,
  isRateLimited,
  issueWsTicket,
  recordFailedAuth,
  resolveAccessKey,
} from '../auth.js';
import { compileQueue } from '../compiler/queue.js';
import { getProjectById, sanitizeProjectForClient } from '../db.js';

export const authRouter = Router();

authRouter.post('/resolve', (req, res) => {
  const ip = getClientIp(req);
  if (isRateLimited(ip)) {
    res.status(429).json({
      error: 'Bạn đã nhập sai key quá nhiều lần. Vui lòng thử lại sau 1 phút.',
    });
    return;
  }

  const bodyKey = typeof req.body?.key === 'string' ? req.body.key : '';
  const key = (bodyKey || extractKeyFromRequest(req)).trim();
  const resolved = resolveAccessKey(key);

  if (!resolved) {
    recordFailedAuth(ip);
    res.status(401).json({ error: 'Access Key không hợp lệ hoặc đã bị thu hồi.' });
    return;
  }

  if (resolved.role === 'admin') {
    res.json({ role: 'admin' });
    return;
  }

  const project = resolved.project!;
  res.json({
    role: resolved.role,
    project: sanitizeProjectForClient(project),
    compileState: compileQueue.getState(project.id),
  });
});

authRouter.post('/ws-ticket', (req, res) => {
  const ip = getClientIp(req);
  if (isRateLimited(ip)) {
    res.status(429).json({ error: 'Quá nhiều yêu cầu xác thực.' });
    return;
  }

  const key = extractKeyFromRequest(req);
  const resolved = resolveAccessKey(key);
  if (!resolved) {
    recordFailedAuth(ip);
    res.status(401).json({ error: 'Access Key không hợp lệ.' });
    return;
  }

  const projectId =
    typeof req.body?.projectId === 'string' ? req.body.projectId.trim() : '';

  if (resolved.role === 'admin') {
    const project = getProjectById(projectId);
    if (!project) {
      res.status(404).json({ error: 'Không tìm thấy đồ án.' });
      return;
    }
    const ticket = issueWsTicket({
      role: 'admin',
      projectId: project.id,
      keySnapshot: key,
    });
    res.json({ ticket });
    return;
  }

  if (!resolved.project || resolved.project.id !== projectId) {
    res.status(403).json({ error: 'Key không thuộc về đồ án này.' });
    return;
  }

  const ticket = issueWsTicket({
    role: resolved.role,
    projectId: resolved.project.id,
    keySnapshot: key,
  });
  res.json({ ticket });
});
