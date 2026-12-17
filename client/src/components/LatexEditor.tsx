import { useEffect, useRef } from 'react';
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { defaultKeymap, indentWithTab } from '@codemirror/commands';
import {
  bracketMatching,
  defaultHighlightStyle,
  foldGutter,
  foldKeymap,
  indentOnInput,
  StreamLanguage,
  syntaxHighlighting,
} from '@codemirror/language';
import { stex } from '@codemirror/legacy-modes/mode/stex';
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search';
import { Compartment, EditorState } from '@codemirror/state';
import { oneDark } from '@codemirror/theme-one-dark';
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from '@codemirror/view';
import { yCollab } from 'y-codemirror.next';
import * as Y from 'yjs';
import type { CollabClient } from '../collab-client';
import type { ResolvedTheme } from '../theme';

interface LatexEditorProps {
  collabClient: CollabClient | null;
  filePath: string;
  readOnly: boolean;
  theme: ResolvedTheme;
  jumpTarget: { file: string; line: number; seq: number } | null;
  onSaveCompile: () => void;
  onCursorChange?: (line: number, column: number) => void;
  onPasteImage?: (file: File) => Promise<string | null>;
}

function getThemeExtension(theme: ResolvedTheme) {
  return theme === 'dark'
    ? oneDark
    : syntaxHighlighting(defaultHighlightStyle, { fallback: true });
}

function buildFigureSnippet(relPath: string): {
  text: string;
  captionStartOffset: number;
  captionEndOffset: number;
} {
  const baseName =
    relPath
      .split('/')
      .pop()
      ?.replace(/\.[^.]+$/, '')
      .replace(/[^a-zA-Z0-9_-]+/g, '-') || 'image';
  const captionText = 'Chú thích hình ảnh';
  const prefix = `\\begin{figure}[htbp]\n  \\centering\n  \\includegraphics[width=0.8\\textwidth]{${relPath}}\n  \\caption{`;
  const suffix = `}\n  \\label{fig:${baseName}}\n\\end{figure}\n`;
  return {
    text: `${prefix}${captionText}${suffix}`,
    captionStartOffset: prefix.length,
    captionEndOffset: prefix.length + captionText.length,
  };
}

export function LatexEditor({
  collabClient,
  filePath,
  readOnly,
  theme,
  jumpTarget,
  onSaveCompile,
  onCursorChange,
  onPasteImage,
}: LatexEditorProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const themeCompartmentRef = useRef(new Compartment());
  const pendingJumpRef = useRef<{ file: string; line: number; seq: number } | null>(
    null,
  );
  const lastAppliedSeqRef = useRef<number>(0);

  const onSaveRef = useRef(onSaveCompile);
  onSaveRef.current = onSaveCompile;
  const onCursorRef = useRef(onCursorChange);
  onCursorRef.current = onCursorChange;
  const onPasteImageRef = useRef(onPasteImage);
  onPasteImageRef.current = onPasteImage;
  const initialThemeRef = useRef(theme);
  initialThemeRef.current = theme;

  const tryApplyJump = (
    view: EditorView,
    target: { file: string; line: number; seq: number },
  ): boolean => {
    if (target.file !== filePath) return false;
    if (view.state.doc.length === 0) {
      // Wait for Yjs initial sync to populate the document
      return false;
    }
    const clampedLine = Math.max(1, Math.min(target.line, view.state.doc.lines));
    const lineInfo = view.state.doc.line(clampedLine);
    view.dispatch({
      selection: { anchor: lineInfo.from, head: lineInfo.to },
      effects: EditorView.scrollIntoView(lineInfo.from, { y: 'center' }),
    });
    view.focus();
    // Re-center once after CodeMirror settles wrapped line height measurements
    window.setTimeout(() => {
      if (viewRef.current === view && clampedLine <= view.state.doc.lines) {
        const settled = view.state.doc.line(clampedLine);
        view.dispatch({
          effects: EditorView.scrollIntoView(settled.from, { y: 'center' }),
        });
      }
    }, 60);
    lastAppliedSeqRef.current = target.seq;
    pendingJumpRef.current = null;
    return true;
  };

  useEffect(() => {
    if (!collabClient || !hostRef.current) return;

    const binding = collabClient.openDoc(filePath);
    const undoManager = readOnly ? null : new Y.UndoManager(binding.ytext);
    const themeCompartment = themeCompartmentRef.current;

    const saveKeymap = keymap.of([
      {
        key: 'Mod-s',
        preventDefault: true,
        run: () => {
          if (!readOnly) {
            onSaveRef.current();
          }
          return true;
        },
      },
    ]);

    const cursorListener = EditorView.updateListener.of((update) => {
      if (update.selectionSet || update.docChanged) {
        const pos = update.state.selection.main.head;
        const line = update.state.doc.lineAt(pos);
        onCursorRef.current?.(line.number, pos - line.from + 1);
      }
    });

    const handleImageFileInsert = async (file: File, view: EditorView) => {
      if (readOnly || !onPasteImageRef.current) return;
      const insertPos = view.state.selection.main.from;
      const insertTo = view.state.selection.main.to;
      const uploadedPath = await onPasteImageRef.current(file);
      if (!uploadedPath || viewRef.current !== view) return;

      const safeFrom = Math.min(insertPos, view.state.doc.length);
      const safeTo = Math.min(insertTo, view.state.doc.length);
      const snippet = buildFigureSnippet(uploadedPath);
      view.dispatch({
        changes: { from: safeFrom, to: safeTo, insert: snippet.text },
        selection: {
          anchor: safeFrom + snippet.captionStartOffset,
          head: safeFrom + snippet.captionEndOffset,
        },
        effects: EditorView.scrollIntoView(safeFrom, { y: 'center' }),
      });
      view.focus();
    };

    const pasteAndDropHandlers = EditorView.domEventHandlers({
      paste(event, view) {
        if (readOnly || !onPasteImageRef.current) return false;
        const items = event.clipboardData?.items;
        if (!items) return false;
        for (const item of Array.from(items)) {
          if (item.type.startsWith('image/')) {
            const file = item.getAsFile();
            if (file) {
              event.preventDefault();
              void handleImageFileInsert(file, view);
              return true;
            }
          }
        }
        return false;
      },
      drop(event, view) {
        if (readOnly || !onPasteImageRef.current) return false;
        const files = event.dataTransfer?.files;
        if (!files || files.length === 0) return false;
        const img = Array.from(files).find((f) => f.type.startsWith('image/'));
        if (!img) return false;
        event.preventDefault();
        void handleImageFileInsert(img, view);
        return true;
      },
    });

    const extensions = [
      lineNumbers(),
      highlightActiveLineGutter(),
      foldGutter(),
      drawSelection(),
      indentOnInput(),
      bracketMatching(),
      closeBrackets(),
      highlightActiveLine(),
      highlightSelectionMatches(),
      StreamLanguage.define(stex),
      themeCompartment.of(getThemeExtension(initialThemeRef.current)),
      EditorView.lineWrapping,
      EditorState.readOnly.of(readOnly),
      EditorView.editable.of(!readOnly),
      saveKeymap,
      cursorListener,
      pasteAndDropHandlers,
      keymap.of([
        ...closeBracketsKeymap,
        ...defaultKeymap,
        ...searchKeymap,
        ...foldKeymap,
        indentWithTab,
      ]),
      yCollab(
        binding.ytext,
        readOnly ? null : binding.awareness,
        undoManager ? { undoManager } : { undoManager: false },
      ),
    ];

    const state = EditorState.create({
      doc: binding.ytext.toString(),
      extensions,
    });

    const view = new EditorView({
      state,
      parent: hostRef.current,
    });
    viewRef.current = view;

    // Apply any pending cross-file jump as soon as Yjs finishes initial sync
    const onYjsUpdate = () => {
      const pending = pendingJumpRef.current;
      if (pending && pending.file === filePath && viewRef.current === view) {
        requestAnimationFrame(() => {
          if (viewRef.current === view && pendingJumpRef.current === pending) {
            tryApplyJump(view, pending);
          }
        });
      }
    };
    binding.ydoc.on('update', onYjsUpdate);

    if (
      pendingJumpRef.current &&
      pendingJumpRef.current.file === filePath &&
      view.state.doc.length > 0
    ) {
      tryApplyJump(view, pendingJumpRef.current);
    }

    return () => {
      binding.ydoc.off('update', onYjsUpdate);
      viewRef.current = null;
      view.destroy();
      undoManager?.destroy();
      binding.destroy();
    };
  }, [collabClient, filePath, readOnly]);

  // Dynamically switch editor theme without recreating Yjs binding or losing cursor
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: themeCompartmentRef.current.reconfigure(getThemeExtension(theme)),
    });
  }, [theme]);

  useEffect(() => {
    if (!jumpTarget || jumpTarget.seq === lastAppliedSeqRef.current) return;
    pendingJumpRef.current = jumpTarget;
    if (jumpTarget.file === filePath && viewRef.current) {
      tryApplyJump(viewRef.current, jumpTarget);
    }
  }, [jumpTarget, filePath]);

  return <div ref={hostRef} className="editor-host" />;
}
