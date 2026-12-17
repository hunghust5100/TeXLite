import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, X } from 'lucide-react';
import {
  createFileOrFolder,
  deleteFileOrFolder,
  downloadProtectedFile,
  getFileTree,
  getProjectInfo,
  importProjectZip,
  renameFileOrFolder,
  synctexForward,
  synctexInverse,
  triggerCompile,
  updateProjectSettings,
  uploadFiles,
} from '../api';
import { CollabClient, type ConnectionStatus } from '../collab-client';
import type { ResolvedTheme, ThemeMode } from '../theme';
import type {
  AuthRole,
  CompileDiagnostic,
  CompileState,
  CompilerEngine,
  FileTreeNode,
  PresenceUser,
  ProjectSummary,
} from '../types';
import { AgentModal } from './AgentModal';
import { CompileLogPanel } from './CompileLogPanel';
import { FileTree } from './FileTree';
import { ImagePreview } from './ImagePreview';
import { LatexEditor } from './LatexEditor';
import {
  PdfViewer,
  type PdfForwardTarget,
  type PdfPoint,
} from './PdfViewer';
import { TopBar } from './TopBar';

interface WorkspaceProps {
  accessKey: string;
  initialRole: AuthRole;
  initialProject: ProjectSummary;
  displayName: string;
  themeMode: ThemeMode;
  resolvedTheme: ResolvedTheme;
  onCycleTheme: () => void;
  onBackToAdmin?: () => void;
  onLogout: (reason?: string) => void;
  onToast: (msg: string, isError?: boolean) => void;
}

function findNodeByPath(nodes: FileTreeNode[], target: string): FileTreeNode | null {
  for (const n of nodes) {
    if (n.path === target) return n;
    if (n.children) {
      const found = findNodeByPath(n.children, target);
      if (found) return found;
    }
  }
  return null;
}

export function Workspace({
  accessKey,
  initialRole,
  initialProject,
  displayName,
  themeMode,
  resolvedTheme,
  onCycleTheme,
  onBackToAdmin,
  onLogout,
  onToast,
}: WorkspaceProps) {
  const [project, setProject] = useState<ProjectSummary>(initialProject);
  const [role] = useState<AuthRole>(initialRole);
  const [tree, setTree] = useState<FileTreeNode[]>([]);
  const [sizeBytes, setSizeBytes] = useState(0);
  const [maxSizeBytes, setMaxSizeBytes] = useState(200 * 1024 * 1024);
  const [activeFile, setActiveFile] = useState<string>(initialProject.mainFile);
  const [showSidebar, setShowSidebar] = useState(true);
  const [showLogs, setShowLogs] = useState(false);
  const [showAgent, setShowAgent] = useState(false);
  const [hasInitialPdf, setHasInitialPdf] = useState(false);
  const [compileState, setCompileState] = useState<CompileState>({
    status: initialProject.lastCompileStatus,
    pdfVersion: initialProject.pdfVersion,
    durationMs: initialProject.lastCompileDurationMs,
    diagnostics: [],
    rawLog: '',
    updatedAt: initialProject.lastCompiledAt,
  });
  const [users, setUsers] = useState<PresenceUser[]>([]);
  const [wsStatus, setWsStatus] = useState<ConnectionStatus>('connecting');
  const [collabClient, setCollabClient] = useState<CollabClient | null>(null);
  const [jumpTarget, setJumpTarget] = useState<{
    file: string;
    line: number;
    seq: number;
  } | null>(null);
  const [forwardTarget, setForwardTarget] = useState<PdfForwardTarget | null>(
    null,
  );
  const [syncing, setSyncing] = useState(false);

  const cursorRef = useRef<{ line: number; column: number }>({
    line: 1,
    column: 1,
  });
  const lastPdfPointRef = useRef<PdfPoint | null>(null);
  const currentPdfPageRef = useRef<number>(1);
  const syncReqSeqRef = useRef<number>(0);

  // Split pane width % for editor
  const [editorPct, setEditorPct] = useState(52);
  const [dragging, setDragging] = useState(false);
  const splitRef = useRef<HTMLDivElement | null>(null);

  // Import ZIP modal state
  const [pendingZipFile, setPendingZipFile] = useState<File | null>(null);
  const [zipImportMode, setZipImportMode] = useState<'merge' | 'replace'>('merge');
  const [importingZip, setImportingZip] = useState(false);

  const canEdit = role === 'edit' || role === 'admin';
  const activeFileRef = useRef(activeFile);
  activeFileRef.current = activeFile;

  const refreshTree = useCallback(async () => {
    try {
      const data = await getFileTree(accessKey, project.id);
      setTree(data.tree);
      setSizeBytes(data.sizeBytes);
      setMaxSizeBytes(data.maxProjectSizeBytes);
    } catch (err) {
      onToast(
        err instanceof Error ? err.message : 'Không thể tải cây thư mục.',
        true,
      );
    }
  }, [accessKey, project.id, onToast]);

  // Initial load of project state & file tree
  useEffect(() => {
    let active = true;
    Promise.all([
      getProjectInfo(accessKey, initialProject.id),
      getFileTree(accessKey, initialProject.id),
    ])
      .then(([info, treeData]) => {
        if (!active) return;
        setProject(info.project);
        setCompileState(info.compileState);
        setHasInitialPdf(info.hasPdf);
        setTree(treeData.tree);
        setSizeBytes(treeData.sizeBytes);
        setMaxSizeBytes(treeData.maxProjectSizeBytes);
        setActiveFile(info.project.mainFile);
      })
      .catch((err) => {
        if (!active) return;
        onToast(
          err instanceof Error ? err.message : 'Không thể tải dữ liệu đồ án.',
          true,
        );
      });

    return () => {
      active = false;
    };
  }, [accessKey, initialProject.id, onToast]);

  // Connect WebSocket CollabClient
  useEffect(() => {
    const client = new CollabClient(accessKey, initialProject.id, displayName, {
      onStatus: setWsStatus,
      onSessionReady: () => {},
      onPresence: setUsers,
      onFsChanged: ({ tree: nextTree, renamed, deleted }) => {
        setTree(nextTree);
        if (renamed && activeFileRef.current === renamed.oldPath) {
          setActiveFile(renamed.newPath);
        } else if (
          deleted &&
          (activeFileRef.current === deleted ||
            activeFileRef.current.startsWith(`${deleted}/`))
        ) {
          setActiveFile(initialProject.mainFile);
        }
      },
      onCompileStatus: (state) => {
        setCompileState(state);
        if (state.status === 'error') {
          setShowLogs(true);
        } else if (state.status === 'success') {
          setHasInitialPdf(true);
        }
      },
      onProjectUpdated: (updated) => {
        setProject(updated);
      },
      onKicked: (reason) => {
        onLogout(reason);
      },
    });

    client.connect();
    setCollabClient(client);

    return () => {
      client.dispose();
      setCollabClient(null);
    };
  }, [accessKey, initialProject.id, initialProject.mainFile, displayName, onLogout]);

  const handleCompile = useCallback(async () => {
    if (!canEdit) return;
    try {
      const { compileState: nextState } = await triggerCompile(
        accessKey,
        project.id,
      );
      setCompileState(nextState);
      if (nextState.status === 'error') {
        setShowLogs(true);
      } else if (nextState.status === 'success') {
        setHasInitialPdf(true);
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Lỗi biên dịch.', true);
    }
  }, [canEdit, accessKey, project.id, onToast]);

  // Global Ctrl+S / Cmd+S capture so browser save dialog never interrupts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (canEdit) {
          void handleCompile();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [canEdit, handleCompile]);

  // Resizable split drag
  useEffect(() => {
    if (!dragging) return;
    const onMove = (e: MouseEvent) => {
      if (!splitRef.current) return;
      const rect = splitRef.current.getBoundingClientRect();
      const pct = ((e.clientX - rect.left) / rect.width) * 100;
      setEditorPct(Math.max(25, Math.min(75, pct)));
    };
    const onUp = () => setDragging(false);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [dragging]);

  const handleChangeCompiler = async (compiler: CompilerEngine) => {
    try {
      const { project: updated } = await updateProjectSettings(
        accessKey,
        project.id,
        { compiler },
      );
      setProject(updated);
      onToast(`Đã chuyển sang ${compiler}, đang biên dịch lại...`);
      void handleCompile();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Lỗi đổi compiler.', true);
    }
  };

  const handleSetMainFile = async (mainFile: string) => {
    try {
      const { project: updated } = await updateProjectSettings(
        accessKey,
        project.id,
        { mainFile },
      );
      setProject(updated);
      onToast(`Đã đặt "${mainFile}" làm file biên dịch chính.`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Lỗi đặt file chính.', true);
    }
  };

  const handleCreateEntry = async (
    type: 'file' | 'folder',
    defaultPrefix = '',
  ) => {
    const label = type === 'folder' ? 'thư mục' : 'tệp tin';
    const placeholder =
      type === 'folder'
        ? `${defaultPrefix}ten-thu-muc`
        : `${defaultPrefix}chuong3.tex`;
    const input = window.prompt(`Nhập đường dẫn ${label} mới:`, placeholder);
    if (!input || !input.trim()) return;
    try {
      const { path, tree: nextTree } = await createFileOrFolder(
        accessKey,
        project.id,
        { path: input.trim(), type },
      );
      setTree(nextTree);
      if (type === 'file') {
        setActiveFile(path);
      }
      void refreshTree();
    } catch (err) {
      onToast(err instanceof Error ? err.message : `Lỗi tạo ${label}.`, true);
    }
  };

  const handleRenameEntry = async (node: FileTreeNode) => {
    const nextPath = window.prompt('Nhập đường dẫn mới:', node.path);
    if (!nextPath || !nextPath.trim() || nextPath.trim() === node.path) return;
    try {
      const { tree: nextTree } = await renameFileOrFolder(
        accessKey,
        project.id,
        node.path,
        nextPath.trim(),
      );
      setTree(nextTree);
      if (activeFile === node.path) {
        setActiveFile(nextPath.trim());
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Lỗi đổi tên.', true);
    }
  };

  const handleDeleteEntry = async (node: FileTreeNode) => {
    if (
      !window.confirm(
        `Xóa "${node.path}"${node.type === 'folder' ? ' cùng toàn bộ tệp bên trong' : ''}?`,
      )
    ) {
      return;
    }
    try {
      const { tree: nextTree } = await deleteFileOrFolder(
        accessKey,
        project.id,
        node.path,
      );
      setTree(nextTree);
      if (
        activeFile === node.path ||
        activeFile.startsWith(`${node.path}/`)
      ) {
        setActiveFile(project.mainFile);
      }
      void refreshTree();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Lỗi xóa tệp.', true);
    }
  };

  const handleUpload = async (files: FileList, folder?: string) => {
    try {
      const { uploaded, tree: nextTree } = await uploadFiles(
        accessKey,
        project.id,
        files,
        folder,
      );
      setTree(nextTree);
      void refreshTree();
      onToast(`Đã tải lên ${uploaded.length} tệp.`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Lỗi tải tệp lên.', true);
    }
  };

  const handlePasteImage = useCallback(
    async (rawFile: File): Promise<string | null> => {
      if (!canEdit) return null;
      try {
        const mimeExtMap: Record<string, string> = {
          'image/png': 'png',
          'image/jpeg': 'jpg',
          'image/webp': 'webp',
          'image/gif': 'gif',
          'image/svg+xml': 'svg',
        };
        const ext =
          mimeExtMap[rawFile.type] ||
          rawFile.name.split('.').pop()?.toLowerCase() ||
          'png';
        const now = new Date();
        const pad = (n: number) => String(n).padStart(2, '0');
        const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
        const namedFile = new File([rawFile], `paste-${stamp}.${ext}`, {
          type: rawFile.type || 'image/png',
        });

        // Prefer existing `figures/` folder if present, else `images/`
        const hasFigures = tree.some(
          (n) => n.type === 'folder' && n.name === 'figures',
        );
        const targetFolder = hasFigures ? 'figures' : 'images';

        const { uploaded, tree: nextTree } = await uploadFiles(
          accessKey,
          project.id,
          [namedFile],
          targetFolder,
        );
        setTree(nextTree);
        void refreshTree();
        const savedPath = uploaded[0] || null;
        if (savedPath) {
          onToast(`Đã dán ảnh: ${savedPath}`);
        }
        return savedPath;
      } catch (err) {
        onToast(
          err instanceof Error ? err.message : 'Không thể dán ảnh.',
          true,
        );
        return null;
      }
    },
    [canEdit, tree, accessKey, project.id, refreshTree, onToast],
  );

  const handleForwardSync = useCallback(async () => {
    if (!activeFile.toLowerCase().endsWith('.tex')) {
      onToast('SyncTeX chỉ hỗ trợ khi đang mở tệp .tex.', true);
      return;
    }
    const reqId = ++syncReqSeqRef.current;
    setSyncing(true);
    try {
      const res = await synctexForward(accessKey, project.id, {
        file: activeFile,
        line: cursorRef.current.line,
        column: cursorRef.current.column,
      });
      if (reqId !== syncReqSeqRef.current) return;
      setForwardTarget({ ...res, seq: Date.now() });
    } catch (err) {
      if (reqId !== syncReqSeqRef.current) return;
      onToast(
        err instanceof Error ? err.message : 'Không thể đồng bộ sang PDF.',
        true,
      );
    } finally {
      if (reqId === syncReqSeqRef.current) setSyncing(false);
    }
  }, [activeFile, accessKey, project.id, onToast]);

  const handleInverseSync = useCallback(
    async (page: number, x: number, y: number) => {
      const reqId = ++syncReqSeqRef.current;
      setSyncing(true);
      try {
        const res = await synctexInverse(accessKey, project.id, { page, x, y });
        if (reqId !== syncReqSeqRef.current) return;
        setActiveFile(res.file);
        setJumpTarget({
          file: res.file,
          line: res.line,
          seq: Date.now(),
        });
      } catch (err) {
        if (reqId !== syncReqSeqRef.current) return;
        onToast(
          err instanceof Error ? err.message : 'Không tìm thấy dòng LaTeX tương ứng.',
          true,
        );
      } finally {
        if (reqId === syncReqSeqRef.current) setSyncing(false);
      }
    },
    [accessKey, project.id, onToast],
  );

  const handleInverseArrowClick = useCallback(() => {
    const pt = lastPdfPointRef.current;
    if (pt && pt.page === currentPdfPageRef.current) {
      void handleInverseSync(pt.page, pt.x, pt.y);
    } else {
      void handleInverseSync(currentPdfPageRef.current, 150, 140);
    }
  }, [handleInverseSync]);

  const handleConfirmImportZip = async () => {
    if (!pendingZipFile || importingZip) return;
    setImportingZip(true);
    try {
      const { importedCount, mainFile, tree: nextTree } = await importProjectZip(
        accessKey,
        project.id,
        pendingZipFile,
        zipImportMode,
      );
      setTree(nextTree);
      setProject((prev) => ({ ...prev, mainFile }));
      if (zipImportMode === 'replace') {
        setActiveFile(mainFile);
      }
      setPendingZipFile(null);
      void refreshTree();
      onToast(`Đã nhập ${importedCount} tệp từ ZIP.`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Lỗi giải nén ZIP.', true);
    } finally {
      setImportingZip(false);
    }
  };

  const handleDownloadPdf = async () => {
    try {
      await downloadProtectedFile(
        `/api/projects/${project.id}/pdf?download=1&v=${compileState.pdfVersion}`,
        accessKey,
        `${project.name}.pdf`,
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Chưa có PDF để tải.', true);
    }
  };

  const handleDownloadZip = async () => {
    try {
      await downloadProtectedFile(
        `/api/projects/${project.id}/export.zip`,
        accessKey,
        `${project.name}.zip`,
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Lỗi tải gói ZIP.', true);
    }
  };

  const handleJumpToDiagnostic = (diag: CompileDiagnostic) => {
    const targetFile = diag.file || project.mainFile;
    const node = findNodeByPath(tree, targetFile);
    if (node && node.kind === 'text') {
      setActiveFile(node.path);
    }
    if (diag.line) {
      setJumpTarget({
        file: node ? node.path : activeFile,
        line: diag.line,
        seq: Date.now(),
      });
    }
  };

  const activeNode = findNodeByPath(tree, activeFile);
  const activeKind = activeNode?.kind ?? 'text';

  return (
    <div className="workspace">
      <TopBar
        project={project}
        role={role}
        wsStatus={wsStatus}
        compileState={compileState}
        users={users}
        showSidebar={showSidebar}
        themeMode={themeMode}
        onCycleTheme={onCycleTheme}
        onToggleSidebar={() => setShowSidebar((s) => !s)}
        onCompile={() => void handleCompile()}
        onChangeCompiler={(c) => void handleChangeCompiler(c)}
        onToggleLogs={() => setShowLogs((s) => !s)}
        onDownloadPdf={() => void handleDownloadPdf()}
        onDownloadZip={() => void handleDownloadZip()}
        onOpenAgent={() => setShowAgent(true)}
        onBackToAdmin={onBackToAdmin}
        onLogout={() => onLogout()}
      />

      <div className="workspace-main">
        {showSidebar && (
          <FileTree
            tree={tree}
            activePath={activeFile}
            mainFile={project.mainFile}
            canEdit={canEdit}
            sizeBytes={sizeBytes}
            maxProjectSizeBytes={maxSizeBytes}
            onSelectFile={(node) => setActiveFile(node.path)}
            onCreateEntry={(t, p) => void handleCreateEntry(t, p)}
            onRenameEntry={(n) => void handleRenameEntry(n)}
            onDeleteEntry={(n) => void handleDeleteEntry(n)}
            onSetMainFile={(p) => void handleSetMainFile(p)}
            onUploadFiles={(fl, folder) => void handleUpload(fl, folder)}
            onImportZip={(file) => {
              setZipImportMode('merge');
              setPendingZipFile(file);
            }}
          />
        )}

        <div ref={splitRef} className="split-container">
          <section
            className="editor-pane"
            style={{ width: `${editorPct}%`, flex: 'none' }}
          >
            <div className="editor-tabbar">
              <span
                style={{
                  fontFamily: 'var(--font-mono)',
                  color: 'var(--text-primary)',
                  fontWeight: 500,
                }}
              >
                {activeFile}
              </span>
              <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                {canEdit ? 'Ctrl+S' : 'Chỉ xem'}
              </span>
            </div>

            {activeKind === 'image' ? (
              <ImagePreview
                accessKey={accessKey}
                projectId={project.id}
                filePath={activeFile}
                onToast={onToast}
              />
            ) : activeKind === 'binary' ? (
              <div className="image-preview-wrap">
                <div style={{ color: 'var(--text-secondary)', textAlign: 'center' }}>
                  Không xem trước được <strong>{activeFile}</strong>.
                </div>
              </div>
            ) : (
              <LatexEditor
                collabClient={collabClient}
                filePath={activeFile}
                readOnly={!canEdit}
                theme={resolvedTheme}
                jumpTarget={jumpTarget}
                onSaveCompile={() => void handleCompile()}
                onCursorChange={(line, column) => {
                  cursorRef.current = { line, column };
                }}
                onPasteImage={canEdit ? handlePasteImage : undefined}
              />
            )}
          </section>

          <div
            className={`splitter ${dragging ? 'dragging' : ''}`}
            onMouseDown={() => setDragging(true)}
            title="Kéo để thay đổi kích thước khung Editor / PDF"
          >
            <div
              className="splitter-sync-controls"
              onMouseDown={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                className="sync-arrow-btn"
                disabled={syncing}
                onClick={() => void handleForwardSync()}
                title="Nhảy từ vị trí con trỏ sang PDF (Code → PDF)"
              >
                <ArrowRight size={13} />
              </button>
              <button
                type="button"
                className="sync-arrow-btn"
                disabled={syncing}
                onClick={handleInverseArrowClick}
                title="Nhảy từ vị trí PDF về mã LaTeX (PDF → Code)"
              >
                <ArrowLeft size={13} />
              </button>
            </div>
          </div>

          <section className="preview-pane" style={{ flex: 1 }}>
            <PdfViewer
              accessKey={accessKey}
              projectId={project.id}
              pdfVersion={compileState.pdfVersion}
              hasInitialPdf={hasInitialPdf}
              forwardTarget={forwardTarget}
              onDownloadPdf={() => void handleDownloadPdf()}
              onInverseSync={(p, x, y) => void handleInverseSync(p, x, y)}
              onPdfPointSelect={(pt) => {
                lastPdfPointRef.current = pt;
              }}
              onCurrentPageChange={(p) => {
                currentPdfPageRef.current = p;
              }}
            />

            {showLogs && (
              <CompileLogPanel
                compileState={compileState}
                onJumpToDiagnostic={handleJumpToDiagnostic}
                onClose={() => setShowLogs(false)}
              />
            )}
          </section>
        </div>
      </div>

      {showAgent && (
        <AgentModal
          project={project}
          role={role}
          accessKey={accessKey}
          onClose={() => setShowAgent(false)}
          onToast={onToast}
        />
      )}

      {pendingZipFile && (
        <div
          className="modal-backdrop"
          onClick={() => !importingZip && setPendingZipFile(null)}
        >
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3>Nhập file ZIP</h3>
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                onClick={() => !importingZip && setPendingZipFile(null)}
              >
                <X size={16} />
              </button>
            </div>

            <div className="field">
              <label>Tệp đã chọn</label>
              <div
                style={{
                  fontFamily: 'var(--font-mono)',
                  fontSize: 12,
                  color: 'var(--text-secondary)',
                }}
              >
                {pendingZipFile.name}
              </div>
            </div>

            <div className="field">
              <label>Chế độ</label>
              <label
                className={`template-option ${zipImportMode === 'merge' ? 'selected' : ''}`}
              >
                <input
                  type="radio"
                  name="zip-mode"
                  checked={zipImportMode === 'merge'}
                  onChange={() => setZipImportMode('merge')}
                  style={{ display: 'none' }}
                />
                <div className="template-option-title">Gộp vào mã nguồn hiện tại</div>
              </label>
              <label
                className={`template-option ${zipImportMode === 'replace' ? 'selected' : ''}`}
              >
                <input
                  type="radio"
                  name="zip-mode"
                  checked={zipImportMode === 'replace'}
                  onChange={() => setZipImportMode('replace')}
                  style={{ display: 'none' }}
                />
                <div className="template-option-title">Thay thế toàn bộ mã nguồn</div>
              </label>
            </div>

            <div className="modal-footer">
              <button
                type="button"
                className="btn"
                disabled={importingZip}
                onClick={() => setPendingZipFile(null)}
              >
                Hủy
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={importingZip}
                onClick={() => void handleConfirmImportZip()}
              >
                {importingZip ? 'Đang giải nén...' : 'Nhập'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
