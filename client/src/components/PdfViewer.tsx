import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
} from 'react';
import {
  ChevronDown,
  ChevronRight,
  CornerUpLeft,
  Download,
  ExternalLink,
  ListTree,
  Loader2,
  Maximize2,
  Minimize2,
  MoveHorizontal,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import * as pdfjsLib from 'pdfjs-dist';
import type {
  PDFDocumentProxy,
  RenderTask,
} from 'pdfjs-dist/types/src/display/api';
import { fetchPdfBytes } from '../api';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url,
).toString();

export interface PdfForwardTarget {
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  seq: number;
}

export interface PdfPoint {
  page: number;
  x: number;
  y: number;
}

interface PdfViewerProps {
  accessKey: string;
  projectId: string;
  pdfVersion: number;
  hasInitialPdf: boolean;
  forwardTarget: PdfForwardTarget | null;
  onDownloadPdf: () => void;
  onInverseSync?: (page: number, x: number, y: number) => void;
  onPdfPointSelect?: (point: PdfPoint) => void;
  onCurrentPageChange?: (page: number) => void;
}

interface LinkBox {
  id: string;
  left: number;
  top: number;
  width: number;
  height: number;
  dest?: string | unknown[] | null;
  url?: string;
}

interface OutlineNode {
  title: string;
  dest: string | unknown[] | null;
  url?: string | null;
  items: OutlineNode[];
}

interface HighlightBox {
  page: number;
  left: number; // PDF pt (unscaled)
  top: number; // PDF pt from top (unscaled)
  width: number;
  height: number;
  seq: number;
}

interface PageCanvasProps {
  pdfDoc: PDFDocumentProxy;
  pageNumber: number;
  scale: number;
  defaultPageSize: { w: number; h: number };
  containerRef: RefObject<HTMLDivElement | null>;
  highlight: HighlightBox | null;
  selectedMarker: PdfPoint | null;
  onNavigateDest: (dest: string | unknown[] | null | undefined) => void;
  onPageClickSync: (pageNumber: number, xPt: number, yPt: number) => void;
}

async function resolveDestTarget(
  pdfDoc: PDFDocumentProxy,
  dest: string | unknown[] | null | undefined,
): Promise<{ pageNumber: number; topPt?: number } | null> {
  if (!dest) return null;
  let explicit: unknown[] | null = null;
  if (typeof dest === 'string') {
    explicit = await pdfDoc.getDestination(dest);
  } else if (Array.isArray(dest)) {
    explicit = dest;
  }
  if (!explicit || !explicit[0]) return null;

  const ref = explicit[0];
  let pageIndex: number;
  if (typeof ref === 'number') {
    pageIndex = ref;
  } else {
    pageIndex = await pdfDoc.getPageIndex(
      ref as Parameters<PDFDocumentProxy['getPageIndex']>[0],
    );
  }
  const pageNumber = pageIndex + 1;

  let topPt: number | undefined;
  const viewType = (explicit[1] as { name?: string } | undefined)?.name;
  let yPdf: number | null = null;
  if (viewType === 'XYZ' && typeof explicit[3] === 'number') {
    yPdf = explicit[3];
  } else if (
    (viewType === 'FitH' || viewType === 'FitBH') &&
    typeof explicit[2] === 'number'
  ) {
    yPdf = explicit[2];
  }

  if (yPdf !== null) {
    try {
      const page = await pdfDoc.getPage(pageNumber);
      const [, yMin, , yMax] = page.view;
      const pageH = yMax - yMin;
      if (pageH > 0) {
        topPt = Math.max(0, Math.min(pageH, yMax - yPdf));
      }
    } catch {
      // ignore
    }
  }

  return { pageNumber, topPt };
}

function PdfPageCanvas({
  pdfDoc,
  pageNumber,
  scale,
  defaultPageSize,
  containerRef,
  highlight,
  selectedMarker,
  onNavigateDest,
  onPageClickSync,
}: PageCanvasProps) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const pointerDownRef = useRef<{ x: number; y: number } | null>(null);
  const [visible, setVisible] = useState(pageNumber <= 3);
  const [baseSize, setBaseSize] = useState<{ w: number; h: number } | null>(null);
  const [links, setLinks] = useState<LinkBox[]>([]);

  const effectiveBase = baseSize ?? defaultPageSize;
  const cssW = Math.floor(effectiveBase.w * scale);
  const cssH = Math.floor(effectiveBase.h * scale);

  useEffect(() => {
    const el = wrapRef.current;
    const root = containerRef.current;
    if (!el || !root) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setVisible(true);
          }
        }
      },
      { root, rootMargin: '650px 0px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [containerRef, pdfDoc]);

  useEffect(() => {
    if (highlight && highlight.page === pageNumber) {
      setVisible(true);
    }
  }, [highlight, pageNumber]);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    let renderTask: RenderTask | null = null;

    pdfDoc
      .getPage(pageNumber)
      .then((page) => {
        if (cancelled) return;
        const unscaled = page.getViewport({ scale: 1 });
        setBaseSize((prev) =>
          prev &&
          Math.abs(prev.w - unscaled.width) < 0.5 &&
          Math.abs(prev.h - unscaled.height) < 0.5
            ? prev
            : { w: unscaled.width, h: unscaled.height },
        );

        const viewport = page.getViewport({ scale });
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const renderW = Math.floor(viewport.width);
        const renderH = Math.floor(viewport.height);

        page
          .getAnnotations({ intent: 'display' })
          .then((annots) => {
            if (cancelled) return;
            const nextLinks: LinkBox[] = [];
            for (let i = 0; i < annots.length; i++) {
              const a = annots[i] as {
                id?: string;
                subtype?: string;
                rect?: number[];
                dest?: string | unknown[] | null;
                url?: string;
                unsafeUrl?: string;
              };
              if (a.subtype !== 'Link' || !Array.isArray(a.rect) || a.rect.length < 4) {
                continue;
              }
              const targetUrl = a.url || a.unsafeUrl;
              const isSafeExternal =
                typeof targetUrl === 'string' && /^https?:\/\//i.test(targetUrl);
              if (!a.dest && !isSafeExternal) continue;

              const [x1, y1, x2, y2] = viewport.convertToViewportRectangle(a.rect);
              const left = Math.min(x1, x2);
              const top = Math.min(y1, y2);
              const width = Math.abs(x2 - x1);
              const height = Math.abs(y2 - y1);
              if (width < 2 || height < 2) continue;

              nextLinks.push({
                id: a.id || `${pageNumber}-${i}`,
                left,
                top,
                width,
                height,
                dest: a.dest,
                url: isSafeExternal ? targetUrl : undefined,
              });
            }
            setLinks(nextLinks);
          })
          .catch(() => {
            // ignore annotation errors
          });

        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        const offscreen = document.createElement('canvas');
        offscreen.width = Math.floor(viewport.width * dpr);
        offscreen.height = Math.floor(viewport.height * dpr);
        const offCtx = offscreen.getContext('2d');
        if (!offCtx) return;

        renderTask = page.render({
          canvasContext: offCtx,
          viewport,
          transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
        });

        renderTask.promise
          .then(() => {
            if (cancelled) return;
            canvas.width = offscreen.width;
            canvas.height = offscreen.height;
            canvas.style.width = `${renderW}px`;
            canvas.style.height = `${renderH}px`;
            ctx.drawImage(offscreen, 0, 0);
          })
          .catch(() => {
            // Cancelled render task
          });
      })
      .catch(() => {
        // Ignore stale document error
      });

    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [pdfDoc, pageNumber, scale, visible]);

  const handleMouseDown = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    pointerDownRef.current = { x: e.clientX, y: e.clientY };
  };

  const handleClick = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('.pdf-link-annot')) return;

    // Ignore drags (e.g. accidental drag while scrolling)
    if (pointerDownRef.current) {
      const dist = Math.hypot(
        e.clientX - pointerDownRef.current.x,
        e.clientY - pointerDownRef.current.y,
      );
      pointerDownRef.current = null;
      if (dist > 5) return;
    }

    const rect = e.currentTarget.getBoundingClientRect();
    const xPt = (e.clientX - rect.left) / scale;
    const yPt = (e.clientY - rect.top) / scale;
    onPageClickSync(pageNumber, xPt, yPt);
  };

  const showHighlight = highlight && highlight.page === pageNumber;
  const showMarker = selectedMarker && selectedMarker.page === pageNumber;

  return (
    <div
      ref={wrapRef}
      className="pdf-page-wrap"
      data-page={pageNumber}
      style={{ width: cssW, height: cssH, cursor: 'crosshair' }}
      onMouseDown={handleMouseDown}
      onClick={handleClick}
    >
      <canvas ref={canvasRef} style={{ display: 'block' }} />

      {showHighlight && (
        <div
          key={highlight.seq}
          className="pdf-sync-highlight"
          style={{
            left: Math.max(0, highlight.left * scale),
            top: Math.max(0, highlight.top * scale),
            width: Math.min(cssW, Math.max(40, highlight.width * scale)),
            height: Math.max(18, highlight.height * scale),
          }}
        />
      )}

      {showMarker && (
        <div
          className="pdf-click-marker"
          style={{
            left: selectedMarker.x * scale,
            top: selectedMarker.y * scale,
          }}
        />
      )}

      {links.length > 0 && (
        <div className="pdf-annot-layer">
          {links.map((link) =>
            link.url ? (
              <a
                key={link.id}
                className="pdf-link-annot"
                href={link.url}
                target="_blank"
                rel="noopener noreferrer"
                title={link.url}
                style={{
                  left: link.left,
                  top: link.top,
                  width: link.width,
                  height: link.height,
                }}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => e.stopPropagation()}
              />
            ) : (
              <a
                key={link.id}
                className="pdf-link-annot"
                href="#pdf-jump"
                style={{
                  left: link.left,
                  top: link.top,
                  width: link.width,
                  height: link.height,
                }}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  onNavigateDest(link.dest);
                }}
              />
            ),
          )}
        </div>
      )}
    </div>
  );
}

function OutlineList({
  items,
  depth,
  onSelect,
}: {
  items: OutlineNode[];
  depth: number;
  onSelect: (node: OutlineNode) => void;
}) {
  const [collapsed, setCollapsed] = useState<Set<number>>(new Set());

  const toggle = (idx: number) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  };

  return (
    <>
      {items.map((item, idx) => {
        const hasChildren = item.items && item.items.length > 0;
        const isCollapsed = collapsed.has(idx);
        return (
          <div key={`${depth}-${idx}-${item.title}`}>
            <div
              className="pdf-outline-row"
              style={{ paddingLeft: 8 + depth * 12 }}
            >
              {hasChildren ? (
                <button
                  type="button"
                  className="tree-mini-btn"
                  onClick={() => toggle(idx)}
                >
                  {isCollapsed ? (
                    <ChevronRight size={12} />
                  ) : (
                    <ChevronDown size={12} />
                  )}
                </button>
              ) : (
                <span style={{ width: 18, flexShrink: 0 }} />
              )}
              <button
                type="button"
                className="pdf-outline-btn"
                title={item.title}
                onClick={() => onSelect(item)}
              >
                {item.title}
              </button>
            </div>
            {hasChildren && !isCollapsed && (
              <OutlineList
                items={item.items}
                depth={depth + 1}
                onSelect={onSelect}
              />
            )}
          </div>
        );
      })}
    </>
  );
}

export function PdfViewer({
  accessKey,
  projectId,
  pdfVersion,
  hasInitialPdf,
  forwardTarget,
  onDownloadPdf,
  onInverseSync,
  onPdfPointSelect,
  onCurrentPageChange,
}: PdfViewerProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const currentPageRef = useRef<number>(1);
  const lastAppliedForwardSeqRef = useRef<number>(0);

  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [defaultPageSize, setDefaultPageSize] = useState<{ w: number; h: number }>({
    w: 595.28,
    h: 841.89,
  });
  const [scale, setScale] = useState(1.1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outline, setOutline] = useState<OutlineNode[]>([]);
  const [showOutline, setShowOutline] = useState(false);
  const [jumpBack, setJumpBack] = useState<{ page: number; scrollTop: number } | null>(
    null,
  );
  const [highlight, setHighlight] = useState<HighlightBox | null>(null);
  const [selectedMarker, setSelectedMarker] = useState<PdfPoint | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);

  // Exit fullscreen with Escape key
  useEffect(() => {
    if (!isFullscreen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsFullscreen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isFullscreen]);

  const handleOpenInNewTab = useCallback(async () => {
    try {
      const bytes = await fetchPdfBytes(accessKey, projectId, pdfVersion);
      if (!bytes) return;
      const blob = new Blob([bytes], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);
      window.open(url, '_blank', 'noopener,noreferrer');
      window.setTimeout(() => URL.revokeObjectURL(url), 120_000);
    } catch {
      // ignore
    }
  }, [accessKey, projectId, pdfVersion]);

  const loadPdf = useCallback(async () => {
    if (pdfVersion === 0 && !hasInitialPdf) {
      return;
    }

    const savedScrollTop = scrollRef.current?.scrollTop ?? 0;
    const savedScrollLeft = scrollRef.current?.scrollLeft ?? 0;

    setLoading(true);
    setError(null);

    try {
      const bytes = await fetchPdfBytes(accessKey, projectId, pdfVersion);
      if (!bytes) {
        setLoading(false);
        return;
      }

      const loadingTask = pdfjsLib.getDocument({ data: bytes });
      const nextDoc = await loadingTask.promise;

      try {
        const p1 = await nextDoc.getPage(1);
        const vp1 = p1.getViewport({ scale: 1 });
        setDefaultPageSize({ w: vp1.width, h: vp1.height });
      } catch {
        // keep A4 default
      }

      setPdfDoc((prevDoc) => {
        if (prevDoc) {
          void prevDoc.destroy();
        }
        return nextDoc;
      });
      setNumPages(nextDoc.numPages);

      nextDoc
        .getOutline()
        .then((items) => {
          setOutline((items as unknown as OutlineNode[]) || []);
        })
        .catch(() => {
          setOutline([]);
        });

      requestAnimationFrame(() => {
        if (scrollRef.current) {
          scrollRef.current.scrollTop = savedScrollTop;
          scrollRef.current.scrollLeft = savedScrollLeft;
        }
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Lỗi hiển thị PDF.');
    } finally {
      setLoading(false);
    }
  }, [accessKey, projectId, pdfVersion, hasInitialPdf]);

  useEffect(() => {
    void loadPdf();
  }, [loadPdf]);

  useEffect(() => {
    return () => {
      if (pdfDoc) {
        void pdfDoc.destroy();
      }
    };
  }, []);

  useEffect(() => {
    if (!highlight) return;
    const timer = window.setTimeout(() => setHighlight(null), 2200);
    return () => clearTimeout(timer);
  }, [highlight]);

  const scrollToPagePoint = useCallback(
    (
      pageNumber: number,
      topPt?: number,
      highlightRect?: { left: number; top: number; width: number; height: number },
      recordBack = false,
    ) => {
      const container = scrollRef.current;
      if (!container) return;
      const pageEl = container.querySelector<HTMLElement>(
        `[data-page="${pageNumber}"]`,
      );
      if (!pageEl) return;

      if (recordBack) {
        setJumpBack({
          page: currentPageRef.current,
          scrollTop: container.scrollTop,
        });
      }

      const offsetWithinPage =
        topPt !== undefined ? Math.max(0, topPt * scale - 28) : 0;
      const targetScrollTop = Math.max(
        0,
        pageEl.offsetTop - 16 + offsetWithinPage,
      );

      container.scrollTop = targetScrollTop;
      currentPageRef.current = pageNumber;
      setCurrentPage(pageNumber);
      onCurrentPageChange?.(pageNumber);

      if (highlightRect) {
        setHighlight({
          page: pageNumber,
          left: highlightRect.left,
          top: highlightRect.top,
          width: highlightRect.width,
          height: highlightRect.height,
          seq: Date.now(),
        });
      }
    },
    [scale, onCurrentPageChange],
  );

  // React ONCE per new Forward SyncTeX seq (never snaps back on subsequent scroll/zoom/TOC clicks!)
  useEffect(() => {
    if (!forwardTarget || numPages === 0) return;
    if (forwardTarget.seq === lastAppliedForwardSeqRef.current) return;
    lastAppliedForwardSeqRef.current = forwardTarget.seq;

    const page = Math.max(1, Math.min(forwardTarget.page, numPages));
    scrollToPagePoint(
      page,
      Math.max(0, forwardTarget.y - 40),
      {
        left: Math.max(24, forwardTarget.x - 4),
        top: Math.max(0, forwardTarget.y - forwardTarget.height),
        width: Math.max(forwardTarget.width, 160),
        height: Math.max(forwardTarget.height + 6, 20),
      },
      false,
    );
  }, [forwardTarget, numPages, scrollToPagePoint]);

  const navigateToDest = useCallback(
    async (dest: string | unknown[] | null | undefined) => {
      if (!pdfDoc) return;
      try {
        const target = await resolveDestTarget(pdfDoc, dest);
        if (!target) return;
        scrollToPagePoint(
          target.pageNumber,
          target.topPt,
          {
            left: 36,
            top: Math.max(0, (target.topPt ?? 40) - 4),
            width: Math.max(defaultPageSize.w - 72, 240),
            height: 24,
          },
          true,
        );
      } catch {
        // ignore invalid dest
      }
    },
    [pdfDoc, defaultPageSize.w, scrollToPagePoint],
  );

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el || numPages === 0) return;
    const children = el.querySelectorAll<HTMLElement>('[data-page]');
    const mid = el.scrollTop + el.clientHeight * 0.35;
    let active = 1;
    for (const child of children) {
      if (child.offsetTop <= mid) {
        active = Number(child.dataset.page) || 1;
      } else {
        break;
      }
    }
    if (active !== currentPageRef.current) {
      currentPageRef.current = active;
      setCurrentPage(active);
      onCurrentPageChange?.(active);
    }
  };

  const fitWidth = () => {
    const el = scrollRef.current;
    if (!el) return;
    const avail = Math.max(el.clientWidth - 40, 300);
    const next = Math.max(
      0.5,
      Math.min(2.5, Number((avail / defaultPageSize.w).toFixed(2))),
    );
    setScale(next);
  };

  const handleReturnJump = () => {
    if (!jumpBack || !scrollRef.current) return;
    scrollRef.current.scrollTop = jumpBack.scrollTop;
    currentPageRef.current = jumpBack.page;
    setCurrentPage(jumpBack.page);
    onCurrentPageChange?.(jumpBack.page);
    setJumpBack(null);
  };

  return (
    <div
      className={isFullscreen ? 'pdf-viewer-root pdf-fullscreen' : 'pdf-viewer-root'}
    >
      <div className="pdf-toolbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {outline.length > 0 && (
            <button
              className={`btn btn-ghost btn-icon ${showOutline ? 'pdf-outline-active' : ''}`}
              onClick={() => setShowOutline((s) => !s)}
              title="Mục lục PDF"
            >
              <ListTree size={14} />
            </button>
          )}
          <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
            {numPages > 0 ? `${currentPage} / ${numPages}` : 'PDF'}
          </span>
          {jumpBack && (
            <button
              className="btn btn-ghost btn-sm"
              onClick={handleReturnJump}
              title={`Quay lại trang ${jumpBack.page}`}
              style={{ padding: '2px 6px', fontSize: 11 }}
            >
              <CornerUpLeft size={12} /> Tr.{jumpBack.page}
            </button>
          )}
          {loading && <Loader2 size={13} className="spin" color="#2563eb" />}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <button
            className="btn btn-ghost btn-icon"
            onClick={() => setScale((s) => Math.max(0.5, Number((s - 0.15).toFixed(2))))}
            title="Thu nhỏ"
          >
            <ZoomOut size={14} />
          </button>
          <span
            style={{
              fontSize: 11.5,
              minWidth: 42,
              textAlign: 'center',
              color: 'var(--text-secondary)',
            }}
          >
            {Math.round(scale * 100)}%
          </span>
          <button
            className="btn btn-ghost btn-icon"
            onClick={() => setScale((s) => Math.min(2.5, Number((s + 0.15).toFixed(2))))}
            title="Phóng to"
          >
            <ZoomIn size={14} />
          </button>
          <button
            className="btn btn-ghost btn-icon"
            onClick={fitWidth}
            title="Vừa chiều ngang"
          >
            <MoveHorizontal size={14} />
          </button>
          <button
            className="btn btn-ghost btn-icon"
            onClick={() => setIsFullscreen((f) => !f)}
            title={isFullscreen ? 'Thu nhỏ (Esc)' : 'Xem PDF toàn màn hình'}
            disabled={numPages === 0}
          >
            {isFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>
          <button
            className="btn btn-ghost btn-icon"
            onClick={() => void handleOpenInNewTab()}
            title="Mở PDF ở tab mới"
            disabled={numPages === 0}
          >
            <ExternalLink size={14} />
          </button>
          <button
            className="btn btn-ghost btn-icon"
            onClick={onDownloadPdf}
            title="Tải xuống PDF"
            disabled={numPages === 0}
          >
            <Download size={14} />
          </button>
        </div>
      </div>

      <div className="pdf-body-wrap">
        {showOutline && outline.length > 0 && (
          <aside className="pdf-outline-drawer">
            <div className="pdf-outline-header">
              <span>Mục lục</span>
              <button
                className="btn btn-ghost btn-icon"
                onClick={() => setShowOutline(false)}
                title="Đóng mục lục"
              >
                <X size={13} />
              </button>
            </div>
            <div className="pdf-outline-body">
              <OutlineList
                items={outline}
                depth={0}
                onSelect={(node) => {
                  if (node.dest) {
                    void navigateToDest(node.dest);
                  } else if (node.url && /^https?:\/\//i.test(node.url)) {
                    window.open(node.url, '_blank', 'noopener,noreferrer');
                  }
                }}
              />
            </div>
          </aside>
        )}

        <div ref={scrollRef} className="pdf-scroll" onScroll={handleScroll}>
          {error ? (
            <div className="alert-error">{error}</div>
          ) : !pdfDoc ? (
            <div className="pdf-empty">Nhấn Ctrl+S để biên dịch PDF.</div>
          ) : (
            Array.from({ length: numPages }, (_, idx) => (
              <PdfPageCanvas
                key={`${idx + 1}`}
                pdfDoc={pdfDoc}
                pageNumber={idx + 1}
                scale={scale}
                defaultPageSize={defaultPageSize}
                containerRef={scrollRef}
                highlight={highlight}
                selectedMarker={selectedMarker}
                onNavigateDest={(dest) => void navigateToDest(dest)}
                onPageClickSync={(page, x, y) => {
                  const pt = { page, x, y };
                  setSelectedMarker(pt);
                  onPdfPointSelect?.(pt);
                  if (isFullscreen) {
                    setIsFullscreen(false);
                  }
                  onInverseSync?.(page, x, y);
                }}
              />
            ))
          )}
        </div>
      </div>
    </div>
  );
}
