import { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  FileCode2,
  FileImage,
  FilePlus,
  FileText,
  Folder,
  FolderArchive,
  FolderOpen,
  FolderPlus,
  Pencil,
  Star,
  Trash2,
  Upload,
} from 'lucide-react';
import type { FileTreeNode } from '../types';

interface FileTreeProps {
  tree: FileTreeNode[];
  activePath: string | null;
  mainFile: string;
  canEdit: boolean;
  sizeBytes: number;
  maxProjectSizeBytes: number;
  onSelectFile: (node: FileTreeNode) => void;
  onCreateEntry: (type: 'file' | 'folder', defaultPrefix?: string) => void;
  onRenameEntry: (node: FileTreeNode) => void;
  onDeleteEntry: (node: FileTreeNode) => void;
  onSetMainFile: (filePath: string) => void;
  onUploadFiles: (files: FileList, folder?: string) => void;
  onImportZip: (file: File) => void;
}

function formatMB(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function FileTree({
  tree,
  activePath,
  mainFile,
  canEdit,
  sizeBytes,
  maxProjectSizeBytes,
  onSelectFile,
  onCreateEntry,
  onRenameEntry,
  onDeleteEntry,
  onSetMainFile,
  onUploadFiles,
  onImportZip,
}: FileTreeProps) {
  const [expanded, setExpanded] = useState<Set<string>>(
    () => new Set(['chapters', 'images', 'figures', 'frontmatter']),
  );
  const [uploadTargetFolder, setUploadTargetFolder] = useState<string>('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const zipInputRef = useRef<HTMLInputElement | null>(null);

  // Auto-expand ancestor folders when jumping to a file via SyncTeX / error log
  useEffect(() => {
    if (!activePath || !activePath.includes('/')) return;
    const parts = activePath.split('/');
    parts.pop();
    setExpanded((prev) => {
      let changed = false;
      const next = new Set(prev);
      let acc = '';
      for (const part of parts) {
        acc = acc ? `${acc}/${part}` : part;
        if (!next.has(acc)) {
          next.add(acc);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [activePath]);

  const toggleFolder = (folderPath: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(folderPath)) next.delete(folderPath);
      else next.add(folderPath);
      return next;
    });
  };

  const triggerUpload = (folder = '') => {
    setUploadTargetFolder(folder);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
      fileInputRef.current.click();
    }
  };

  const renderNodes = (nodes: FileTreeNode[], depth: number) =>
    nodes.map((node) => {
      const isFolder = node.type === 'folder';
      const isOpen = expanded.has(node.path);
      const isActive = activePath === node.path;
      const isMain = node.path === mainFile;
      const isTex = !isFolder && node.name.toLowerCase().endsWith('.tex');

      return (
        <div key={node.path}>
          <div
            className={`tree-row ${isActive ? 'active' : ''}`}
            style={{ paddingLeft: 8 + depth * 14 }}
            onClick={() => {
              if (isFolder) toggleFolder(node.path);
              else onSelectFile(node);
            }}
          >
            {isFolder ? (
              <>
                {isOpen ? (
                  <ChevronDown size={13} color="var(--text-muted)" />
                ) : (
                  <ChevronRight size={13} color="var(--text-muted)" />
                )}
                {isOpen ? (
                  <FolderOpen size={14} color="#d97706" />
                ) : (
                  <Folder size={14} color="#d97706" />
                )}
              </>
            ) : node.kind === 'image' ? (
              <FileImage size={14} color="#0284c7" style={{ marginLeft: 14 }} />
            ) : isTex ? (
              <FileCode2 size={14} color="#059669" style={{ marginLeft: 14 }} />
            ) : (
              <FileText size={14} color="#64748b" style={{ marginLeft: 14 }} />
            )}

            <span className="tree-name" title={node.path}>
              {node.name}
            </span>

            {isMain && (
              <span title="File biên dịch chính" style={{ display: 'inline-flex' }}>
                <Star size={12} color="#fbbf24" fill="#fbbf24" />
              </span>
            )}

            {canEdit && (
              <div
                className="tree-row-actions"
                onClick={(e) => e.stopPropagation()}
              >
                {isFolder && (
                  <>
                    <button
                      className="tree-mini-btn"
                      title="Tạo file trong thư mục này"
                      onClick={() => onCreateEntry('file', `${node.path}/`)}
                    >
                      <FilePlus size={12} />
                    </button>
                    <button
                      className="tree-mini-btn"
                      title="Upload vào thư mục này"
                      onClick={() => triggerUpload(node.path)}
                    >
                      <Upload size={12} />
                    </button>
                  </>
                )}
                {isTex && !isMain && (
                  <button
                    className="tree-mini-btn"
                    title="Đặt làm file biên dịch chính"
                    onClick={() => onSetMainFile(node.path)}
                  >
                    <Star size={12} />
                  </button>
                )}
                <button
                  className="tree-mini-btn"
                  title="Đổi tên"
                  onClick={() => onRenameEntry(node)}
                >
                  <Pencil size={12} />
                </button>
                {!isMain && (
                  <button
                    className="tree-mini-btn"
                    title="Xóa"
                    onClick={() => onDeleteEntry(node)}
                  >
                    <Trash2 size={12} />
                  </button>
                )}
              </div>
            )}
          </div>

          {isFolder && isOpen && node.children && node.children.length > 0 && (
            <div>{renderNodes(node.children, depth + 1)}</div>
          )}
        </div>
      );
    });

  return (
    <aside className="sidebar">
      <div className="sidebar-header">
        <span>Tệp tin</span>
        {canEdit && (
          <div className="sidebar-actions">
            <button
              className="tree-mini-btn"
              title="Tạo file mới"
              onClick={() => onCreateEntry('file')}
            >
              <FilePlus size={14} />
            </button>
            <button
              className="tree-mini-btn"
              title="Tạo thư mục mới"
              onClick={() => onCreateEntry('folder')}
            >
              <FolderPlus size={14} />
            </button>
            <button
              className="tree-mini-btn"
              title="Tải tệp / ảnh lên"
              onClick={() => triggerUpload('')}
            >
              <Upload size={14} />
            </button>
            <button
              className="tree-mini-btn"
              title="Nhập từ file .zip"
              onClick={() => {
                if (zipInputRef.current) {
                  zipInputRef.current.value = '';
                  zipInputRef.current.click();
                }
              }}
            >
              <FolderArchive size={14} />
            </button>
          </div>
        )}
      </div>

      <input
        ref={fileInputRef}
        type="file"
        multiple
        style={{ display: 'none' }}
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            onUploadFiles(e.target.files, uploadTargetFolder || undefined);
          }
        }}
      />

      <input
        ref={zipInputRef}
        type="file"
        accept=".zip,application/zip"
        style={{ display: 'none' }}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) onImportZip(file);
        }}
      />

      <div className="tree-list">
        {tree.length === 0 ? (
          <div style={{ padding: 12, color: 'var(--text-muted)', fontSize: 12 }}>
            Thư mục trống
          </div>
        ) : (
          renderNodes(tree, 0)
        )}
      </div>

      <div className="sidebar-footer">
        <span>Dung lượng</span>
        <span>
          {formatMB(sizeBytes)} / {formatMB(maxProjectSizeBytes)}
        </span>
      </div>
    </aside>
  );
}
