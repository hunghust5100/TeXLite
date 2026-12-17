import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import { issueWsTicket } from './api';
import type {
  AuthRole,
  CompileState,
  FileTreeNode,
  PresenceUser,
  ProjectSummary,
} from './types';

const MSG_SYNC = 0;
const MSG_AWARENESS = 1;

export type ConnectionStatus = 'connecting' | 'connected' | 'disconnected' | 'error';

export interface DocBinding {
  relPath: string;
  ydoc: Y.Doc;
  ytext: Y.Text;
  awareness: awarenessProtocol.Awareness;
  destroy: () => void;
}

export interface CollabCallbacks {
  onStatus: (status: ConnectionStatus) => void;
  onSessionReady: (info: {
    clientId: string;
    name: string;
    color: string;
    role: AuthRole;
    maxClients: number;
  }) => void;
  onPresence: (users: PresenceUser[]) => void;
  onFsChanged: (event: {
    tree: FileTreeNode[];
    renamed?: { oldPath: string; newPath: string };
    deleted?: string;
  }) => void;
  onCompileStatus: (state: CompileState) => void;
  onProjectUpdated: (project: ProjectSummary) => void;
  onKicked: (reason: string) => void;
}

interface ActiveDocSession {
  relPath: string;
  ydoc: Y.Doc;
  ytext: Y.Text;
  awareness: awarenessProtocol.Awareness;
  cleanup: () => void;
}

export class CollabClient {
  private ws: WebSocket | null = null;
  private disposed = false;
  private reconnectTimer: number | null = null;
  private reconnectDelay = 1000;
  private activeDoc: ActiveDocSession | null = null;
  private localUser: { name: string; color: string; role: AuthRole } = {
    name: '',
    color: '#2563eb',
    role: 'view',
  };

  constructor(
    private readonly accessKey: string,
    private readonly projectId: string,
    private readonly displayName: string,
    private readonly callbacks: CollabCallbacks,
  ) {
    this.localUser.name = displayName;
  }

  public connect(): void {
    if (this.disposed) return;
    void this.openSocket();
  }

  private async openSocket(): Promise<void> {
    if (this.disposed) return;
    this.callbacks.onStatus('connecting');

    try {
      const { ticket } = await issueWsTicket(this.accessKey, this.projectId);
      if (this.disposed) return;

      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${proto}//${window.location.host}/ws?ticket=${encodeURIComponent(ticket)}&name=${encodeURIComponent(this.displayName)}`;
      const ws = new WebSocket(url);
      ws.binaryType = 'arraybuffer';
      this.ws = ws;

      ws.onopen = () => {
        this.reconnectDelay = 1000;
        this.callbacks.onStatus('connected');
        // Re-subscribe currently open document after reconnect
        if (this.activeDoc) {
          this.sendJson({ type: 'doc:subscribe', path: this.activeDoc.relPath });
          this.sendSyncStep1(this.activeDoc);
        }
      };

      ws.onmessage = (event) => {
        if (event.data instanceof ArrayBuffer) {
          this.handleBinary(new Uint8Array(event.data));
          return;
        }
        if (typeof event.data === 'string') {
          try {
            const msg = JSON.parse(event.data) as Record<string, unknown>;
            this.handleControl(msg);
          } catch {
            // ignore malformed JSON
          }
        }
      };

      ws.onclose = (event) => {
        if (this.ws === ws) {
          this.ws = null;
        }
        if (this.disposed) return;

        // Fatal auth / capacity / deleted close codes -> stop reconnecting
        if (
          event.code === 4001 ||
          event.code === 4003 ||
          event.code === 4004 ||
          event.code === 4008
        ) {
          this.callbacks.onStatus('error');
          this.callbacks.onKicked(event.reason || 'Phiên kết nối đã bị đóng.');
          return;
        }

        this.callbacks.onStatus('disconnected');
        this.scheduleReconnect();
      };

      ws.onerror = () => {
        // onclose handles reconnect
      };
    } catch (err) {
      if (this.disposed) return;
      this.callbacks.onStatus('error');
      const msg = err instanceof Error ? err.message : 'Không thể kết nối máy chủ.';
      if (msg.includes('không hợp lệ') || msg.includes('không thuộc')) {
        this.callbacks.onKicked(msg);
        return;
      }
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.reconnectTimer !== null) return;
    const delay = this.reconnectDelay;
    this.reconnectDelay = Math.min(this.reconnectDelay * 1.6, 10_000);
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      void this.openSocket();
    }, delay);
  }

  private sendJson(payload: Record<string, unknown>): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }

  private sendDocBinary(relPath: string, payload: Uint8Array): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const encoder = encoding.createEncoder();
    encoding.writeVarString(encoder, relPath);
    encoding.writeVarUint8Array(encoder, payload);
    this.ws.send(encoding.toUint8Array(encoder));
  }

  private sendSyncStep1(session: ActiveDocSession): void {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MSG_SYNC);
    syncProtocol.writeSyncStep1(encoder, session.ydoc);
    this.sendDocBinary(session.relPath, encoding.toUint8Array(encoder));
  }

  private handleControl(msg: Record<string, unknown>): void {
    switch (msg.type) {
      case 'session:ready': {
        const info = {
          clientId: String(msg.clientId || ''),
          name: String(msg.name || this.displayName),
          color: String(msg.color || '#2563eb'),
          role: (msg.role as AuthRole) || 'view',
          maxClients: Number(msg.maxClients || 10),
        };
        this.localUser = {
          name: info.name,
          color: info.color,
          role: info.role,
        };
        if (this.activeDoc && info.role !== 'view') {
          this.activeDoc.awareness.setLocalStateField('user', {
            name: info.name,
            color: info.color,
            colorLight: `${info.color}33`,
          });
        }
        this.callbacks.onSessionReady(info);
        break;
      }
      case 'presence:update': {
        this.callbacks.onPresence((msg.users as PresenceUser[]) || []);
        break;
      }
      case 'fs:changed': {
        this.callbacks.onFsChanged({
          tree: (msg.tree as FileTreeNode[]) || [],
          renamed: msg.renamed as { oldPath: string; newPath: string } | undefined,
          deleted: msg.deleted as string | undefined,
        });
        break;
      }
      case 'compile:status': {
        if (msg.state) {
          this.callbacks.onCompileStatus(msg.state as CompileState);
        }
        break;
      }
      case 'project:updated': {
        if (msg.project) {
          this.callbacks.onProjectUpdated(msg.project as ProjectSummary);
        }
        break;
      }
      case 'session:kicked': {
        this.callbacks.onKicked(String(msg.reason || 'Phiên đã bị ngắt.'));
        break;
      }
      default:
        break;
    }
  }

  private handleBinary(buf: Uint8Array): void {
    if (!this.activeDoc) return;
    const decoder = decoding.createDecoder(buf);
    const relPath = decoding.readVarString(decoder);
    const payload = decoding.readVarUint8Array(decoder);

    if (relPath !== this.activeDoc.relPath) return;

    const session = this.activeDoc;
    const msgDecoder = decoding.createDecoder(payload);
    const messageType = decoding.readVarUint(msgDecoder);

    if (messageType === MSG_SYNC) {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MSG_SYNC);
      syncProtocol.readSyncMessage(msgDecoder, encoder, session.ydoc, 'remote');
      if (encoding.length(encoder) > 1) {
        // View-only clients should not send SyncStep2 back
        if (this.localUser.role !== 'view') {
          this.sendDocBinary(session.relPath, encoding.toUint8Array(encoder));
        }
      }
      return;
    }

    if (messageType === MSG_AWARENESS) {
      const update = decoding.readVarUint8Array(msgDecoder);
      awarenessProtocol.applyAwarenessUpdate(session.awareness, update, 'remote');
    }
  }

  public openDoc(relPath: string): DocBinding {
    this.closeActiveDoc();

    const ydoc = new Y.Doc();
    const ytext = ydoc.getText('codemirror');
    const awareness = new awarenessProtocol.Awareness(ydoc);

    if (this.localUser.role !== 'view') {
      awareness.setLocalStateField('user', {
        name: this.localUser.name || 'Thành viên',
        color: this.localUser.color,
        colorLight: `${this.localUser.color}33`,
      });
    } else {
      awareness.setLocalState(null);
    }

    const onDocUpdate = (update: Uint8Array, origin: unknown) => {
      if (origin === 'remote') return;
      if (this.localUser.role === 'view') return;
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MSG_SYNC);
      syncProtocol.writeUpdate(encoder, update);
      this.sendDocBinary(relPath, encoding.toUint8Array(encoder));
    };

    const onAwarenessUpdate = (
      {
        added,
        updated,
        removed,
      }: { added: number[]; updated: number[]; removed: number[] },
      origin: unknown,
    ) => {
      if (origin === 'remote') return;
      if (this.localUser.role === 'view') return;
      const changed = [...added, ...updated, ...removed];
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MSG_AWARENESS);
      encoding.writeVarUint8Array(
        encoder,
        awarenessProtocol.encodeAwarenessUpdate(awareness, changed),
      );
      this.sendDocBinary(relPath, encoding.toUint8Array(encoder));
    };

    ydoc.on('update', onDocUpdate);
    awareness.on('update', onAwarenessUpdate);

    const cleanup = () => {
      ydoc.off('update', onDocUpdate);
      awareness.off('update', onAwarenessUpdate);
      awarenessProtocol.removeAwarenessStates(awareness, [ydoc.clientID], 'local');
      this.sendJson({ type: 'doc:unsubscribe', path: relPath });
      awareness.destroy();
      ydoc.destroy();
    };

    this.activeDoc = { relPath, ydoc, ytext, awareness, cleanup };

    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.sendJson({ type: 'doc:subscribe', path: relPath });
      this.sendSyncStep1(this.activeDoc);
    }

    return {
      relPath,
      ydoc,
      ytext,
      awareness,
      destroy: () => {
        if (this.activeDoc?.relPath === relPath) {
          this.closeActiveDoc();
        }
      },
    };
  }

  public closeActiveDoc(): void {
    if (!this.activeDoc) return;
    const prev = this.activeDoc;
    this.activeDoc = null;
    prev.cleanup();
  }

  public dispose(): void {
    this.disposed = true;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.closeActiveDoc();
    if (this.ws) {
      this.ws.close(1000, 'Client disposed');
      this.ws = null;
    }
  }
}
