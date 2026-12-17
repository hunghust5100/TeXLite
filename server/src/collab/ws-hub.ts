import crypto from 'node:crypto';
import type http from 'node:http';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import { consumeWsTicket, type AuthRole } from '../auth.js';
import { getProjectById } from '../db.js';
import { yjsStore, type DocSubscriber } from './yjs-store.js';

const USER_COLORS = [
  '#2563eb',
  '#059669',
  '#d97706',
  '#dc2626',
  '#7c3aed',
  '#db2777',
  '#0891b2',
  '#4f46e5',
  '#65a30d',
  '#ea580c',
];

export interface PresenceUser {
  clientId: string;
  name: string;
  color: string;
  role: AuthRole;
  activeFile: string | null;
}

interface WsClient extends DocSubscriber {
  ws: WebSocket;
  projectId: string;
  keySnapshot: string;
  name: string;
  color: string;
  activeFile: string | null;
  alive: boolean;
}

class WsHub {
  private wss: WebSocketServer | null = null;
  private rooms = new Map<string, Set<WsClient>>();
  private colorIndex = 0;

  public attach(server: http.Server): void {
    this.wss = new WebSocketServer({ server, path: '/ws', maxPayload: 4 * 1024 * 1024 });

    this.wss.on('connection', (ws, req) => {
      const url = new URL(req.url || '/ws', 'http://localhost');
      const ticket = url.searchParams.get('ticket') || '';
      const rawName = (url.searchParams.get('name') || '').trim().slice(0, 32);

      const auth = consumeWsTicket(ticket);
      if (!auth) {
        ws.close(4001, 'Ticket WebSocket không hợp lệ hoặc đã hết hạn.');
        return;
      }

      const project = getProjectById(auth.projectId);
      if (!project) {
        ws.close(4004, 'Đồ án không tồn tại.');
        return;
      }

      let room = this.rooms.get(project.id);
      if (!room) {
        room = new Set();
        this.rooms.set(project.id, room);
      }

      // Enforce per-project max concurrent clients (admin still allowed if needed, or enforce for non-admin)
      if (auth.role !== 'admin' && room.size >= project.max_clients) {
        ws.close(
          4008,
          `Đồ án đã đạt giới hạn tối đa ${project.max_clients} người kết nối cùng lúc.`,
        );
        return;
      }

      const clientId = crypto.randomBytes(6).toString('hex');
      const color = USER_COLORS[this.colorIndex++ % USER_COLORS.length];
      const defaultName =
        auth.role === 'admin'
          ? 'Admin'
          : auth.role === 'view'
            ? `Khách xem #${room.size + 1}`
            : `Thành viên #${room.size + 1}`;

      const client: WsClient = {
        ws,
        clientId,
        projectId: project.id,
        role: auth.role,
        keySnapshot: auth.keySnapshot,
        name: rawName || defaultName,
        color,
        activeFile: null,
        alive: true,
        sendDocBinary: (relPath: string, payload: Uint8Array) => {
          if (ws.readyState !== WebSocket.OPEN) return;
          const encoder = encoding.createEncoder();
          encoding.writeVarString(encoder, relPath);
          encoding.writeVarUint8Array(encoder, payload);
          ws.send(encoding.toUint8Array(encoder), { binary: true });
        },
      };

      room.add(client);

      this.sendJson(client, {
        type: 'session:ready',
        clientId: client.clientId,
        name: client.name,
        color: client.color,
        role: client.role,
        maxClients: project.max_clients,
      });

      this.broadcastPresence(project.id);

      ws.on('pong', () => {
        client.alive = true;
      });

      ws.on('message', (data: RawData, isBinary: boolean) => {
        try {
          if (isBinary) {
            const buf = this.rawDataToUint8Array(data);
            const decoder = decoding.createDecoder(buf);
            const relPath = decoding.readVarString(decoder);
            const payload = decoding.readVarUint8Array(decoder);
            yjsStore.handleBinaryPayload(client.projectId, relPath, client, payload);
            return;
          }

          const text = data.toString();
          const msg = JSON.parse(text) as Record<string, unknown>;
          this.handleControlMessage(client, msg);
        } catch (err) {
          this.sendJson(client, {
            type: 'error',
            message: err instanceof Error ? err.message : 'Lỗi xử lý thông điệp WebSocket.',
          });
        }
      });

      ws.on('close', () => {
        yjsStore.unsubscribeAllForClient(client.projectId, client);
        room?.delete(client);
        if (room && room.size === 0) {
          this.rooms.delete(project.id);
        } else {
          this.broadcastPresence(project.id);
        }
      });
    });

    // Heartbeat keep-alive (30s)
    const interval = setInterval(() => {
      for (const room of this.rooms.values()) {
        for (const client of room) {
          if (!client.alive) {
            client.ws.terminate();
            continue;
          }
          client.alive = false;
          client.ws.ping();
        }
      }
    }, 30_000);
    interval.unref();
  }

  private rawDataToUint8Array(data: RawData): Uint8Array {
    if (data instanceof Uint8Array) return data;
    if (Array.isArray(data)) return Buffer.concat(data);
    return new Uint8Array(data);
  }

  private handleControlMessage(client: WsClient, msg: Record<string, unknown>): void {
    switch (msg.type) {
      case 'doc:subscribe': {
        const relPath = typeof msg.path === 'string' ? msg.path : '';
        if (!relPath) return;
        if (client.activeFile && client.activeFile !== relPath) {
          yjsStore.unsubscribe(client.projectId, client.activeFile, client);
        }
        const normalized = yjsStore.subscribe(client.projectId, relPath, client);
        client.activeFile = normalized;
        this.broadcastPresence(client.projectId);
        break;
      }
      case 'doc:unsubscribe': {
        const relPath = typeof msg.path === 'string' ? msg.path : client.activeFile;
        if (relPath) {
          yjsStore.unsubscribe(client.projectId, relPath, client);
          if (client.activeFile === relPath) {
            client.activeFile = null;
          }
          this.broadcastPresence(client.projectId);
        }
        break;
      }
      case 'presence:rename': {
        const name = typeof msg.name === 'string' ? msg.name.trim().slice(0, 32) : '';
        if (name) {
          client.name = name;
          this.broadcastPresence(client.projectId);
        }
        break;
      }
      default:
        break;
    }
  }

  private sendJson(client: WsClient, payload: Record<string, unknown>): void {
    if (client.ws.readyState !== WebSocket.OPEN) return;
    client.ws.send(JSON.stringify(payload));
  }

  public broadcastToProject(projectId: string, payload: Record<string, unknown>): void {
    const room = this.rooms.get(projectId);
    if (!room) return;
    const raw = JSON.stringify(payload);
    for (const client of room) {
      if (client.ws.readyState === WebSocket.OPEN) {
        client.ws.send(raw);
      }
    }
  }

  public broadcastPresence(projectId: string): void {
    const room = this.rooms.get(projectId);
    if (!room) return;
    const users: PresenceUser[] = Array.from(room).map((c) => ({
      clientId: c.clientId,
      name: c.name,
      color: c.color,
      role: c.role,
      activeFile: c.activeFile,
    }));
    this.broadcastToProject(projectId, {
      type: 'presence:update',
      users,
    });
  }

  public getOnlineCount(projectId: string): number {
    return this.rooms.get(projectId)?.size ?? 0;
  }

  public kickSessions(
    projectId: string,
    target: 'edit' | 'view' | 'all',
    reason: string,
  ): void {
    const room = this.rooms.get(projectId);
    if (!room) return;
    for (const client of Array.from(room)) {
      if (
        target === 'all' ||
        (target === 'edit' && client.role === 'edit') ||
        (target === 'view' && client.role === 'view')
      ) {
        this.sendJson(client, { type: 'session:kicked', reason });
        client.ws.close(4003, reason);
      }
    }
  }

  public closeAll(): void {
    this.wss?.close();
  }
}

export const wsHub = new WsHub();
