import { config } from '../config.js';
import { getProjectById, recordCompileResult } from '../db.js';
import { wsHub } from '../collab/ws-hub.js';
import { yjsStore } from '../collab/yjs-store.js';
import type { CompileDiagnostic } from './log-parser.js';
import { runLatexCompile } from './runner.js';

export interface ProjectCompileState {
  status: 'idle' | 'queued' | 'compiling' | 'success' | 'error';
  pdfVersion: number;
  durationMs: number | null;
  diagnostics: CompileDiagnostic[];
  rawLog: string;
  updatedAt: string | null;
}

interface QueueEntry {
  running: boolean;
  pending: boolean;
  waiters: Array<(state: ProjectCompileState) => void>;
}

class CompileQueue {
  private entries = new Map<string, QueueEntry>();
  private lastStates = new Map<string, ProjectCompileState>();
  private waitingProjectIds: string[] = [];
  private activeGlobalCount = 0;

  public getState(projectId: string): ProjectCompileState {
    const cached = this.lastStates.get(projectId);
    if (cached) return cached;
    const project = getProjectById(projectId);
    return {
      status: project?.last_compile_status ?? 'idle',
      pdfVersion: project?.pdf_version ?? 0,
      durationMs: project?.last_compile_duration_ms ?? null,
      diagnostics: [],
      rawLog: '',
      updatedAt: project?.last_compiled_at ?? null,
    };
  }

  public enqueue(projectId: string): Promise<ProjectCompileState> {
    let entry = this.entries.get(projectId);
    if (!entry) {
      entry = { running: false, pending: false, waiters: [] };
      this.entries.set(projectId, entry);
    }

    return new Promise<ProjectCompileState>((resolve) => {
      entry!.waiters.push(resolve);

      if (entry!.running) {
        // Single-flight coalescing: mark to re-run once current compile finishes
        entry!.pending = true;
        return;
      }

      if (!this.waitingProjectIds.includes(projectId)) {
        this.waitingProjectIds.push(projectId);
        const current = this.getState(projectId);
        const queuedState: ProjectCompileState = {
          ...current,
          status: 'queued',
        };
        this.lastStates.set(projectId, queuedState);
        wsHub.broadcastToProject(projectId, {
          type: 'compile:status',
          state: queuedState,
        });
      }

      this.pump();
    });
  }

  private pump(): void {
    while (
      this.activeGlobalCount < config.maxConcurrentCompiles &&
      this.waitingProjectIds.length > 0
    ) {
      const nextProjectId = this.waitingProjectIds.shift()!;
      const entry = this.entries.get(nextProjectId);
      if (!entry || entry.running) continue;

      entry.running = true;
      entry.pending = false;
      this.activeGlobalCount++;

      void this.executeProjectCompile(nextProjectId, entry);
    }
  }

  private async executeProjectCompile(
    projectId: string,
    entry: QueueEntry,
  ): Promise<void> {
    try {
      const project = getProjectById(projectId);
      if (!project) {
        this.finishWaiters(entry, {
          status: 'error',
          pdfVersion: 0,
          durationMs: 0,
          diagnostics: [
            {
              file: 'main.tex',
              line: null,
              severity: 'error',
              message: 'Đồ án không tồn tại.',
            },
          ],
          rawLog: '',
          updatedAt: new Date().toISOString(),
        });
        return;
      }

      const compilingState: ProjectCompileState = {
        ...this.getState(projectId),
        status: 'compiling',
      };
      this.lastStates.set(projectId, compilingState);
      wsHub.broadcastToProject(projectId, {
        type: 'compile:status',
        state: compilingState,
      });

      // Ensure all live Yjs edits are persisted to disk before compiling
      yjsStore.flushProjectDocs(projectId);

      const result = await runLatexCompile(
        projectId,
        project.compiler,
        project.main_file,
      );

      const updatedProject = recordCompileResult(projectId, {
        status: result.success ? 'success' : 'error',
        durationMs: result.durationMs,
        incrementPdfVersion: result.success || result.pdfPath !== null,
      });

      const finalState: ProjectCompileState = {
        status: result.success ? 'success' : 'error',
        pdfVersion: updatedProject?.pdf_version ?? project.pdf_version,
        durationMs: result.durationMs,
        diagnostics: result.diagnostics,
        rawLog: result.rawLog,
        updatedAt: updatedProject?.last_compiled_at ?? new Date().toISOString(),
      };

      this.lastStates.set(projectId, finalState);
      wsHub.broadcastToProject(projectId, {
        type: 'compile:status',
        state: finalState,
      });

      // If another Ctrl+S arrived while compiling, re-queue immediately
      if (entry.pending) {
        entry.running = false;
        entry.pending = false;
        this.waitingProjectIds.push(projectId);
      } else {
        entry.running = false;
        this.finishWaiters(entry, finalState);
      }
    } finally {
      this.activeGlobalCount--;
      this.pump();
    }
  }

  private finishWaiters(entry: QueueEntry, state: ProjectCompileState): void {
    const waiters = entry.waiters.splice(0, entry.waiters.length);
    for (const resolve of waiters) {
      resolve(state);
    }
  }

  public clearProjectState(projectId: string): void {
    this.lastStates.delete(projectId);
    this.entries.delete(projectId);
    this.waitingProjectIds = this.waitingProjectIds.filter((id) => id !== projectId);
  }
}

export const compileQueue = new CompileQueue();
