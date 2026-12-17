import fs from 'node:fs';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import type { AuthRole } from '../auth.js';
import {
  isTextFile,
  readTextFileSafe,
  resolveSafeSrcPath,
  writeFileAtomic,
} from '../files.js';

export const MSG_SYNC = 0;
export const MSG_AWARENESS = 1;

export interface DocSubscriber {
  clientId: string;
  role: AuthRole;
  sendDocBinary(relPath: string, payload: Uint8Array): void;
}

interface LiveDoc {
  key: string;
  projectId: string;
  relPath: string;
  ydoc: Y.Doc;
  awareness: awarenessProtocol.Awareness;
  subscribers: Set<DocSubscriber>;
  subscriberAwarenessIds: Map<DocSubscriber, Set<number>>;
  dirty: boolean;
  saveTimer: NodeJS.Timeout | null;
  gcTimer: NodeJS.Timeout | null;
}

const SAVE_DEBOUNCE_MS = 500;
const IDLE_GC_MS = 60_000;

class YjsStore {
  private docs = new Map<string, LiveDoc>();

  private makeKey(projectId: string, relPath: string): string {
    return `${projectId}::${relPath}`;
  }

  private getOrCreateDoc(projectId: string, relPath: string): LiveDoc {
    const { relPath: normalized } = resolveSafeSrcPath(projectId, relPath);
    if (!isTextFile(normalized)) {
      throw new Error('Chỉ hỗ trợ đồng bộ realtime cho tệp văn bản.');
    }

    const key = this.makeKey(projectId, normalized);
    const existing = this.docs.get(key);
    if (existing) {
      if (existing.gcTimer) {
        clearTimeout(existing.gcTimer);
        existing.gcTimer = null;
      }
      return existing;
    }

    const ydoc = new Y.Doc();
    const initialContent = readTextFileSafe(projectId, normalized);
    if (initialContent.length > 0) {
      ydoc.getText('codemirror').insert(0, initialContent);
    }

    const awareness = new awarenessProtocol.Awareness(ydoc);
    awareness.setLocalState(null);

    const liveDoc: LiveDoc = {
      key,
      projectId,
      relPath: normalized,
      ydoc,
      awareness,
      subscribers: new Set(),
      subscriberAwarenessIds: new Map(),
      dirty: false,
      saveTimer: null,
      gcTimer: null,
    };

    ydoc.on('update', (update: Uint8Array, origin: unknown) => {
      liveDoc.dirty = true;
      this.scheduleSave(liveDoc);

      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MSG_SYNC);
      syncProtocol.writeUpdate(encoder, update);
      const payload = encoding.toUint8Array(encoder);

      for (const sub of liveDoc.subscribers) {
        if (sub === origin) continue;
        sub.sendDocBinary(liveDoc.relPath, payload);
      }
    });

    awareness.on(
      'update',
      (
        { added, updated, removed }: { added: number[]; updated: number[]; removed: number[] },
        origin: unknown,
      ) => {
        const changed = [...added, ...updated, ...removed];
        if (origin && liveDoc.subscriberAwarenessIds.has(origin as DocSubscriber)) {
          const tracked = liveDoc.subscriberAwarenessIds.get(origin as DocSubscriber)!;
          for (const id of added) tracked.add(id);
          for (const id of removed) tracked.delete(id);
        }

        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, MSG_AWARENESS);
        encoding.writeVarUint8Array(
          encoder,
          awarenessProtocol.encodeAwarenessUpdate(awareness, changed),
        );
        const payload = encoding.toUint8Array(encoder);

        for (const sub of liveDoc.subscribers) {
          if (sub === origin) continue;
          sub.sendDocBinary(liveDoc.relPath, payload);
        }
      },
    );

    this.docs.set(key, liveDoc);
    return liveDoc;
  }

  private scheduleSave(doc: LiveDoc): void {
    if (doc.saveTimer) clearTimeout(doc.saveTimer);
    doc.saveTimer = setTimeout(() => {
      doc.saveTimer = null;
      this.flushDoc(doc);
    }, SAVE_DEBOUNCE_MS);
  }

  private flushDoc(doc: LiveDoc): void {
    if (!doc.dirty) return;
    try {
      const { absPath } = resolveSafeSrcPath(doc.projectId, doc.relPath);
      // Only write if parent src still exists (project wasn't deleted)
      const content = doc.ydoc.getText('codemirror').toString();
      writeFileAtomic(absPath, content);
      doc.dirty = false;
    } catch {
      // Ignore if project was deleted concurrently
    }
  }

  public subscribe(projectId: string, relPath: string, subscriber: DocSubscriber): string {
    const doc = this.getOrCreateDoc(projectId, relPath);
    doc.subscribers.add(subscriber);
    if (!doc.subscriberAwarenessIds.has(subscriber)) {
      doc.subscriberAwarenessIds.set(subscriber, new Set());
    }

    // Send SyncStep1 so client reconciles state immediately
    const syncEncoder = encoding.createEncoder();
    encoding.writeVarUint(syncEncoder, MSG_SYNC);
    syncProtocol.writeSyncStep1(syncEncoder, doc.ydoc);
    subscriber.sendDocBinary(doc.relPath, encoding.toUint8Array(syncEncoder));

    // Send current awareness states (cursors of other active editors)
    const awarenessStates = doc.awareness.getStates();
    if (awarenessStates.size > 0) {
      const awEncoder = encoding.createEncoder();
      encoding.writeVarUint(awEncoder, MSG_AWARENESS);
      encoding.writeVarUint8Array(
        awEncoder,
        awarenessProtocol.encodeAwarenessUpdate(
          doc.awareness,
          Array.from(awarenessStates.keys()),
        ),
      );
      subscriber.sendDocBinary(doc.relPath, encoding.toUint8Array(awEncoder));
    }

    return doc.relPath;
  }

  public unsubscribe(projectId: string, relPath: string, subscriber: DocSubscriber): void {
    const key = this.makeKey(projectId, relPath);
    const doc = this.docs.get(key);
    if (!doc) return;

    doc.subscribers.delete(subscriber);
    const trackedIds = doc.subscriberAwarenessIds.get(subscriber);
    if (trackedIds && trackedIds.size > 0) {
      awarenessProtocol.removeAwarenessStates(
        doc.awareness,
        Array.from(trackedIds),
        null,
      );
    }
    doc.subscriberAwarenessIds.delete(subscriber);

    if (doc.subscribers.size === 0) {
      this.flushDoc(doc);
      if (doc.gcTimer) clearTimeout(doc.gcTimer);
      doc.gcTimer = setTimeout(() => {
        if (doc.subscribers.size === 0) {
          this.flushDoc(doc);
          doc.awareness.destroy();
          doc.ydoc.destroy();
          this.docs.delete(key);
        }
      }, IDLE_GC_MS);
    }
  }

  public unsubscribeAllForClient(projectId: string, subscriber: DocSubscriber): void {
    for (const doc of this.docs.values()) {
      if (doc.projectId === projectId && doc.subscribers.has(subscriber)) {
        this.unsubscribe(projectId, doc.relPath, subscriber);
      }
    }
  }

  public handleBinaryPayload(
    projectId: string,
    relPath: string,
    subscriber: DocSubscriber,
    payload: Uint8Array,
  ): void {
    const key = this.makeKey(projectId, relPath);
    const doc = this.docs.get(key);
    if (!doc || !doc.subscribers.has(subscriber)) return;

    const decoder = decoding.createDecoder(payload);
    const messageType = decoding.readVarUint(decoder);

    if (messageType === MSG_SYNC) {
      const syncMessageType = decoding.peekVarUint(decoder);
      // STRICT SERVER-SIDE READ-ONLY ENFORCEMENT:
      // View-only clients may only send SyncStep1 (0) to request state.
      // Any SyncStep2 (1) or Update (2) from a view-only client is dropped.
      if (subscriber.role === 'view' && syncMessageType !== syncProtocol.messageYjsSyncStep1) {
        return;
      }

      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MSG_SYNC);
      syncProtocol.readSyncMessage(decoder, encoder, doc.ydoc, subscriber);
      if (encoding.length(encoder) > 1) {
        subscriber.sendDocBinary(doc.relPath, encoding.toUint8Array(encoder));
      }
      return;
    }

    if (messageType === MSG_AWARENESS) {
      // Only edit/admin users broadcast cursor awareness inside the editor
      if (subscriber.role === 'view') {
        return;
      }
      const update = decoding.readVarUint8Array(decoder);
      awarenessProtocol.applyAwarenessUpdate(doc.awareness, update, subscriber);
    }
  }

  public flushProjectDocs(projectId: string): void {
    for (const doc of this.docs.values()) {
      if (doc.projectId === projectId) {
        if (doc.saveTimer) {
          clearTimeout(doc.saveTimer);
          doc.saveTimer = null;
        }
        this.flushDoc(doc);
      }
    }
  }

  public flushAllDocs(): void {
    for (const doc of this.docs.values()) {
      if (doc.saveTimer) {
        clearTimeout(doc.saveTimer);
        doc.saveTimer = null;
      }
      this.flushDoc(doc);
    }
  }

  public dropPathPrefix(projectId: string, relPathPrefix: string): void {
    const normalized = relPathPrefix.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    for (const [key, doc] of this.docs.entries()) {
      if (
        doc.projectId === projectId &&
        (doc.relPath === normalized || doc.relPath.startsWith(`${normalized}/`))
      ) {
        if (doc.saveTimer) clearTimeout(doc.saveTimer);
        if (doc.gcTimer) clearTimeout(doc.gcTimer);
        doc.awareness.destroy();
        doc.ydoc.destroy();
        this.docs.delete(key);
      }
    }
  }

  public dropProjectDocs(projectId: string): void {
    for (const [key, doc] of this.docs.entries()) {
      if (doc.projectId === projectId) {
        if (doc.saveTimer) clearTimeout(doc.saveTimer);
        if (doc.gcTimer) clearTimeout(doc.gcTimer);
        doc.awareness.destroy();
        doc.ydoc.destroy();
        this.docs.delete(key);
      }
    }
  }

  public getLiveTextIfLoaded(projectId: string, relPath: string): string | null {
    const key = this.makeKey(projectId, relPath);
    const doc = this.docs.get(key);
    if (!doc) return null;
    return doc.ydoc.getText('codemirror').toString();
  }

  public getEffectiveText(projectId: string, relPath: string): string {
    const { relPath: normalized, absPath } = resolveSafeSrcPath(projectId, relPath);
    const live = this.getLiveTextIfLoaded(projectId, normalized);
    if (live !== null) return live;
    if (!fs.existsSync(absPath)) {
      throw new Error(`Không tìm thấy tệp "${normalized}".`);
    }
    return fs.readFileSync(absPath, 'utf8');
  }

  /**
   * Computes a minimal prefix/suffix diff and applies it to a live Y.Doc
   * (if loaded) so active browser clients see surgical updates without losing
   * cursor positions elsewhere in the file, then persists atomically to disk.
   */
  public applyTextUpdate(
    projectId: string,
    relPath: string,
    nextContent: string,
  ): void {
    const { relPath: normalized, absPath } = resolveSafeSrcPath(projectId, relPath);
    const key = this.makeKey(projectId, normalized);
    const doc = this.docs.get(key);

    if (doc) {
      const ytext = doc.ydoc.getText('codemirror');
      const current = ytext.toString();

      if (current !== nextContent) {
        let prefix = 0;
        const minLen = Math.min(current.length, nextContent.length);
        while (prefix < minLen && current.charCodeAt(prefix) === nextContent.charCodeAt(prefix)) {
          prefix++;
        }

        let suffix = 0;
        while (
          suffix < minLen - prefix &&
          current.charCodeAt(current.length - 1 - suffix) ===
            nextContent.charCodeAt(nextContent.length - 1 - suffix)
        ) {
          suffix++;
        }

        const deleteCount = current.length - prefix - suffix;
        const insertText = nextContent.slice(prefix, nextContent.length - suffix);

        doc.ydoc.transact(() => {
          if (deleteCount > 0) ytext.delete(prefix, deleteCount);
          if (insertText.length > 0) ytext.insert(prefix, insertText);
        }, 'agent');
      }

      if (doc.saveTimer) {
        clearTimeout(doc.saveTimer);
        doc.saveTimer = null;
      }
      writeFileAtomic(absPath, nextContent);
      doc.dirty = false;
      return;
    }

    writeFileAtomic(absPath, nextContent);
  }

  public syncDiskReplaceIfLoaded(projectId: string, relPath: string): void {
    const key = this.makeKey(projectId, relPath);
    const doc = this.docs.get(key);
    if (!doc) return;
    const { absPath } = resolveSafeSrcPath(projectId, relPath);
    if (!fs.existsSync(absPath)) return;
    const diskText = fs.readFileSync(absPath, 'utf8');
    this.applyTextUpdate(projectId, relPath, diskText);
  }
}

export const yjsStore = new YjsStore();
