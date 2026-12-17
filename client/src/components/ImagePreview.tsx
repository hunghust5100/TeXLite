import { useEffect, useState } from 'react';
import { Copy, FileImage } from 'lucide-react';
import { fetchRawFileBlob } from '../api';

interface ImagePreviewProps {
  accessKey: string;
  projectId: string;
  filePath: string;
  onToast: (msg: string, isError?: boolean) => void;
}

export function ImagePreview({
  accessKey,
  projectId,
  filePath,
  onToast,
}: ImagePreviewProps) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;
    setUrl(null);
    setError(null);

    fetchRawFileBlob(accessKey, projectId, filePath)
      .then((blob) => {
        if (!active) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Không thể tải ảnh.');
      });

    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [accessKey, projectId, filePath]);

  const snippet = `\\includegraphics[width=0.8\\textwidth]{${filePath}}`;

  const copySnippet = async () => {
    try {
      await navigator.clipboard.writeText(snippet);
      onToast('Đã sao chép lệnh \\includegraphics!');
    } catch {
      window.prompt('Sao chép đoạn mã LaTeX:', snippet);
    }
  };

  return (
    <div className="image-preview-wrap">
      {error ? (
        <div className="alert-error">{error}</div>
      ) : url ? (
        <img src={url} alt={filePath} />
      ) : (
        <div style={{ color: 'var(--text-secondary)', display: 'flex', gap: 6, alignItems: 'center' }}>
          <FileImage size={16} /> Đang tải ảnh...
        </div>
      )}

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          background: 'var(--bg-panel)',
          border: '1px solid var(--border)',
          borderRadius: 7,
          padding: '6px 10px',
          maxWidth: '100%',
        }}
      >
        <code
          style={{
            fontFamily: 'var(--font-mono)',
            fontSize: 12,
            color: 'var(--code-link)',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {snippet}
        </code>
        <button className="btn btn-sm" onClick={() => void copySnippet()}>
          <Copy size={12} /> Copy
        </button>
      </div>
    </div>
  );
}
