import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Copy,
  Eye,
  EyeOff,
  FolderArchive,
  FolderOpen,
  LogOut,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import {
  adminCreateProject,
  adminCreateProjectFromZip,
  adminDeleteProject,
  adminListProjects,
  adminListTemplates,
  adminRotateKeys,
} from '../api';
import type { ThemeMode } from '../theme';
import type { AdminProject, CompilerEngine, TemplateOption } from '../types';
import { ThemeToggle } from './ThemeToggle';

interface AdminPanelProps {
  adminKey: string;
  themeMode: ThemeMode;
  onCycleTheme: () => void;
  onOpenProject: (project: AdminProject) => void;
  onLogout: () => void;
  onToast: (msg: string, isError?: boolean) => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function AdminPanel({
  adminKey,
  themeMode,
  onCycleTheme,
  onOpenProject,
  onLogout,
  onToast,
}: AdminPanelProps) {
  const [projects, setProjects] = useState<AdminProject[]>([]);
  const [templates, setTemplates] = useState<TemplateOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [revealedIds, setRevealedIds] = useState<Set<string>>(new Set());

  // Create modal state
  const [showCreate, setShowCreate] = useState(false);
  const [newName, setNewName] = useState('');
  const [newSource, setNewSource] = useState<string>('vn-report-xelatex'); // template id or 'zip'
  const [zipFile, setZipFile] = useState<File | null>(null);
  const [newCompiler, setNewCompiler] = useState<CompilerEngine | 'auto'>('xelatex');
  const [newMaxClients, setNewMaxClients] = useState(10);
  const [creating, setCreating] = useState(false);
  const zipInputRef = useRef<HTMLInputElement | null>(null);

  const loadAll = async () => {
    setLoading(true);
    try {
      const [projRes, tplRes] = await Promise.all([
        adminListProjects(adminKey),
        adminListTemplates(adminKey),
      ]);
      setProjects(projRes.projects);
      setTemplates(tplRes.templates);
    } catch (err) {
      onToast(
        err instanceof Error ? err.message : 'Không thể tải danh sách đồ án.',
        true,
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAll();
  }, [adminKey]);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    if (!newName.trim() || creating) return;
    if (newSource === 'zip' && !zipFile) {
      onToast('Vui lòng chọn tệp .zip.', true);
      return;
    }

    setCreating(true);
    try {
      if (newSource === 'zip' && zipFile) {
        const { project, importedCount } = await adminCreateProjectFromZip(
          adminKey,
          {
            name: newName.trim(),
            file: zipFile,
            compiler: newCompiler,
            maxClients: newMaxClients,
          },
        );
        setProjects((prev) => [project, ...prev]);
        onToast(`Đã tạo "${project.name}" (${importedCount} tệp từ ZIP).`);
      } else {
        const { project } = await adminCreateProject(adminKey, {
          name: newName.trim(),
          template: newSource,
          compiler: newCompiler === 'auto' ? 'xelatex' : newCompiler,
          maxClients: newMaxClients,
        });
        setProjects((prev) => [project, ...prev]);
        onToast(`Đã tạo "${project.name}".`);
      }
      setShowCreate(false);
      setNewName('');
      setZipFile(null);
      setNewSource('vn-report-xelatex');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Lỗi tạo đồ án.', true);
    } finally {
      setCreating(false);
    }
  };

  const copyShareLink = async (key: string, label: string) => {
    const link = `${window.location.origin}/?key=${encodeURIComponent(key)}`;
    try {
      await navigator.clipboard.writeText(link);
      onToast(`Đã sao chép ${label}`);
    } catch {
      window.prompt(`Sao chép ${label}:`, link);
    }
  };

  const copyRawKey = async (key: string, label: string) => {
    try {
      await navigator.clipboard.writeText(key);
      onToast(`Đã sao chép ${label}`);
    } catch {
      window.prompt(`Sao chép ${label}:`, key);
    }
  };

  const handleRotate = async (
    project: AdminProject,
    target: 'edit' | 'view' | 'both',
  ) => {
    if (
      !window.confirm(
        `Đổi key cho "${project.name}"? Các kết nối dùng key cũ sẽ bị ngắt ngay.`,
      )
    ) {
      return;
    }
    try {
      const { project: updated } = await adminRotateKeys(
        adminKey,
        project.id,
        target,
      );
      setProjects((prev) =>
        prev.map((p) => (p.id === updated.id ? updated : p)),
      );
      onToast('Đã cấp lại key mới.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Lỗi đổi key.', true);
    }
  };

  const handleDelete = async (project: AdminProject) => {
    if (!window.confirm(`Xóa vĩnh viễn "${project.name}"?`)) {
      return;
    }
    try {
      await adminDeleteProject(adminKey, project.id);
      setProjects((prev) => prev.filter((p) => p.id !== project.id));
      onToast(`Đã xóa "${project.name}".`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Lỗi xóa đồ án.', true);
    }
  };

  const toggleReveal = (id: string) => {
    setRevealedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div className="admin-page">
      <header className="admin-header">
        <div className="topbar-group">
          <div
            className="gate-logo"
            style={{ width: 28, height: 28, fontSize: 12, borderRadius: 6 }}
          >
            TeX
          </div>
          <strong style={{ fontSize: 15 }}>TeXLite</strong>
        </div>

        <div className="topbar-group">
          <ThemeToggle mode={themeMode} onCycle={onCycleTheme} />
          <button className="btn" onClick={() => void loadAll()} disabled={loading}>
            <RefreshCw size={14} className={loading ? 'spin' : ''} /> Làm mới
          </button>
          <button className="btn btn-primary" onClick={() => setShowCreate(true)}>
            <Plus size={14} /> Tạo đồ án
          </button>
          <button className="btn btn-ghost" onClick={onLogout} title="Thoát">
            <LogOut size={14} /> Thoát
          </button>
        </div>
      </header>

      <main className="admin-body">
        {loading && projects.length === 0 ? (
          <div className="admin-empty">Đang tải...</div>
        ) : projects.length === 0 ? (
          <div className="admin-empty">
            <p style={{ margin: '0 0 12px', fontSize: 13.5 }}>Chưa có đồ án nào.</p>
            <button className="btn btn-primary" onClick={() => setShowCreate(true)}>
              <Plus size={14} /> Tạo đồ án
            </button>
          </div>
        ) : (
          <div className="project-grid">
            {projects.map((p) => {
              const revealed = revealedIds.has(p.id);
              return (
                <div key={p.id} className="project-card">
                  <div className="project-card-top">
                    <div>
                      <h3 className="project-card-title">{p.name}</h3>
                      <div className="project-meta" style={{ marginTop: 4 }}>
                        <span>
                          <Users
                            size={12}
                            style={{ verticalAlign: -1, marginRight: 3 }}
                          />
                          {p.onlineCount}/{p.maxClients}
                        </span>
                        <span>{p.compiler}</span>
                        <span>{formatBytes(p.sizeBytes)}</span>
                      </div>
                    </div>
                    <button
                      className="btn btn-primary btn-sm"
                      onClick={() => onOpenProject(p)}
                    >
                      <FolderOpen size={13} /> Mở
                    </button>
                  </div>

                  <div className="key-box">
                    <div className="key-row">
                      <span className="badge badge-edit">Edit</span>
                      <span className="key-code">
                        {revealed ? p.editKey : `${p.editKey.slice(0, 7)}••••••••••`}
                      </span>
                      <div style={{ display: 'flex', gap: 4 }}>
                        <button
                          className="btn btn-sm"
                          onClick={() => void copyShareLink(p.editKey, 'Link Edit')}
                        >
                          <Copy size={12} /> Link
                        </button>
                        <button
                          className="btn btn-sm btn-ghost"
                          onClick={() => void copyRawKey(p.editKey, 'Edit Key')}
                        >
                          Key
                        </button>
                      </div>
                    </div>

                    <div className="key-row">
                      <span className="badge badge-view">View</span>
                      <span className="key-code">
                        {revealed ? p.viewKey : `${p.viewKey.slice(0, 7)}••••••••••`}
                      </span>
                      <div style={{ display: 'flex', gap: 4 }}>
                        <button
                          className="btn btn-sm"
                          onClick={() => void copyShareLink(p.viewKey, 'Link View')}
                        >
                          <Copy size={12} /> Link
                        </button>
                        <button
                          className="btn btn-sm btn-ghost"
                          onClick={() => void copyRawKey(p.viewKey, 'View Key')}
                        >
                          Key
                        </button>
                      </div>
                    </div>
                  </div>

                  <div className="project-actions">
                    <button
                      className="btn btn-sm btn-ghost"
                      onClick={() => toggleReveal(p.id)}
                    >
                      {revealed ? <EyeOff size={12} /> : <Eye size={12} />}
                      {revealed ? 'Ẩn key' : 'Hiện key'}
                    </button>
                    <button
                      className="btn btn-sm btn-ghost"
                      onClick={() => void handleRotate(p, 'both')}
                    >
                      <RotateCcw size={12} /> Đổi Key
                    </button>
                    <button
                      className="btn btn-sm btn-danger"
                      style={{ marginLeft: 'auto' }}
                      onClick={() => void handleDelete(p)}
                    >
                      <Trash2 size={12} /> Xóa
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </main>

      {showCreate && (
        <div className="modal-backdrop" onClick={() => setShowCreate(false)}>
          <form
            className="modal"
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleCreate}
          >
            <div className="modal-header">
              <h3>Tạo đồ án</h3>
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                onClick={() => setShowCreate(false)}
              >
                <X size={16} />
              </button>
            </div>

            <div className="field">
              <label htmlFor="proj-name">Tên đồ án</label>
              <input
                id="proj-name"
                className="input"
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Nhập tên đồ án..."
                maxLength={100}
                autoFocus
                required
              />
            </div>

            <div className="field">
              <label>Nguồn khởi tạo</label>
              {templates.map((t) => (
                <label
                  key={t.id}
                  className={`template-option ${newSource === t.id ? 'selected' : ''}`}
                >
                  <input
                    type="radio"
                    name="source"
                    value={t.id}
                    checked={newSource === t.id}
                    onChange={() => {
                      setNewSource(t.id);
                      setNewCompiler(t.defaultCompiler);
                    }}
                    style={{ display: 'none' }}
                  />
                  <div className="template-option-title">{t.label}</div>
                </label>
              ))}

              <label
                className={`template-option ${newSource === 'zip' ? 'selected' : ''}`}
              >
                <input
                  type="radio"
                  name="source"
                  value="zip"
                  checked={newSource === 'zip'}
                  onChange={() => {
                    setNewSource('zip');
                    setNewCompiler('auto');
                  }}
                  style={{ display: 'none' }}
                />
                <div
                  className="template-option-title"
                  style={{ display: 'flex', alignItems: 'center', gap: 6 }}
                >
                  <FolderArchive size={14} /> Tải file .zip sẵn có
                </div>

                {newSource === 'zip' && (
                  <div className="zip-dropzone">
                    <span
                      style={{
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {zipFile ? zipFile.name : 'Chưa chọn tệp .zip'}
                    </span>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={(e) => {
                        e.preventDefault();
                        zipInputRef.current?.click();
                      }}
                    >
                      Chọn .zip
                    </button>
                  </div>
                )}
              </label>

              <input
                ref={zipInputRef}
                type="file"
                accept=".zip,application/zip"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const f = e.target.files?.[0] || null;
                  setZipFile(f);
                  if (f && !newName.trim()) {
                    setNewName(f.name.replace(/\.zip$/i, ''));
                  }
                }}
              />
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <div className="field">
                <label htmlFor="proj-compiler">Compiler</label>
                <select
                  id="proj-compiler"
                  className="select"
                  value={newCompiler}
                  onChange={(e) =>
                    setNewCompiler(e.target.value as CompilerEngine | 'auto')
                  }
                >
                  {newSource === 'zip' && (
                    <option value="auto">Tự động phát hiện</option>
                  )}
                  <option value="xelatex">XeLaTeX</option>
                  <option value="pdflatex">pdfLaTeX</option>
                  <option value="lualatex">LuaLaTeX</option>
                </select>
              </div>

              <div className="field">
                <label htmlFor="proj-max-clients">Tối đa (người)</label>
                <input
                  id="proj-max-clients"
                  className="input"
                  type="number"
                  min={1}
                  max={50}
                  value={newMaxClients}
                  onChange={(e) => setNewMaxClients(Number(e.target.value) || 10)}
                />
              </div>
            </div>

            <div className="modal-footer">
              <button
                type="button"
                className="btn"
                onClick={() => setShowCreate(false)}
              >
                Hủy
              </button>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={
                  creating || !newName.trim() || (newSource === 'zip' && !zipFile)
                }
              >
                {creating ? 'Đang tạo...' : 'Tạo'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
