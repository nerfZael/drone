import React from 'react';
import { useWorkspaceNavigationId } from '../app/workspace-navigation-context';
import { beginDesktopWorkspaceLoad, desktopWorkspaceCommitted, desktopWorkspaceLoads } from './workspace-load-telemetry';
import { UiButton, UiCenteredLoadingState, UiDialog } from '../../ui/components';
import {
  defaultTextFileViewModeForFile,
  editorLanguageForPath,
  isHtmlFile,
  isMarkdownFile,
  type TextFileViewMode,
} from '../code-languages';
import { formatBytes } from '../app/selected-drone-workspace-utils';
import { copyText } from '../app/clipboard';
import { SidebarContextMenu } from '../app/SidebarContextMenu';
import { copyImageToClipboard, downloadFile } from '../media/image-actions';
import { requestJson } from '../http';
import { resolveMarkdownPreviewImageSrc, resolveMarkdownPreviewLinkTarget } from './markdown-preview-link-utils';
import { openWorkspaceLink, workspaceLinkForPath } from '../workspaces/workspace-links';
import type { DroneFsTextChunkPayload } from '../types';
import type { DroneOpenedFileState } from './opened-file-types';
import {
  activeLanguagePositionFromEditor,
  openLanguageLocationInEditor,
} from './editor-language-commands';
import {
  fetchLanguageDefinition,
  fetchLanguageReferences,
  type LanguageLocation,
} from './language-intelligence-api';
import { ReferencesResultsPanel, type ReferencesResultsState } from './ReferencesResultsPanel';
import { OpenedDroneFileTabs } from './OpenedDroneFileTabs';
import type { DroneOpenedFileTabState } from './opened-file-types';
import { VideoPreview } from '../media/VideoPreview';
import { useDroneHubUiStore } from '../app/use-drone-hub-ui-store';
import { desktopMonacoTheme } from '../../theme';
import {
  MarkdownOutlinePreview,
  type MarkdownOutlineExpansionCommand,
} from './MarkdownOutlinePreview';
import { IsolatedHtmlPreview } from './IsolatedHtmlPreview';
import { useHeldHtmlPreview } from './use-held-html-preview';
import { readLargeHtmlSource } from './read-large-html-source';
import { shouldRecoverPreviewAsSource, rememberPreviewRecovery } from './preview-recovery';
import { desktopFileMediaUrl } from './file-read-url';
import { configureMonacoTypeScriptDiagnostics } from './editor-monaco-configuration';
import { AppShortcutBoundary } from '../app/AppShortcutBoundary';
import { IconCopy } from '../icons';
import {
  defineDroneHubMonacoThemes,
  MonacoEditor,
  MonacoEditorErrorBoundary,
  type MonacoEditorInstance,
  type MonacoEditorMountHandler,
  type MonacoEditorProps,
} from './monaco-editor-loader';
import { useEditorZoomLevel } from './editor-zoom';
import {
  toggleMarkdownPreviewAlignment,
  useMarkdownPreviewAlignment,
} from './markdown-preview-alignment';
import { droneHubEditorTextStyle, droneHubMonacoEditorOptions } from './editor-monaco-options';
import { targetCodeColumns, usePanelExpansionMeasure, visualLineLength } from '../app/workspace-panel-expansion';
import { FileDictationEditorAction } from './FileDictationEditorAction';
import { takeSourceModeHint, textViewModeKey } from './text-view-mode-hints';
import { useCompanionWorkspace } from '../companion/CompanionWorkspaceContext';
import { fileDictationTargetKey } from './FileDictationContext';
import { fileDictationPreview, subscribeFileDictationPreview } from './file-dictation-preview';
import {
  MonacoEditorValueSynchronizer,
  replaceMonacoEditorValue,
} from './monaco-editor-value-sync';

const LARGE_TEXT_CHUNK_BYTES = 256 * 1024;

function PreviewAlignmentIcon({ alignment }: { alignment: 'center' | 'left' }) {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {alignment === 'left' ? (
        <>
          <path d="M2.5 4h11" />
          <path d="M2.5 8h7" />
          <path d="M2.5 12h9" />
        </>
      ) : (
        <>
          <path d="M2.5 4h11" />
          <path d="M4.5 8h7" />
          <path d="M3.5 12h9" />
        </>
      )}
    </svg>
  );
}

function CollapseAllHeadingsIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m4 3 4 4 4-4" />
      <path d="m4 13 4-4 4 4" />
    </svg>
  );
}

function ExpandAllHeadingsIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m4 6 4-4 4 4" />
      <path d="m4 10 4 4 4-4" />
    </svg>
  );
}

function PlainTextEditorFallback({
  value,
  saving,
  readOnly,
  onChange,
  onSave,
}: {
  value: string;
  saving: boolean;
  readOnly?: boolean;
  onChange?: (next: string) => void;
  onSave?: (contentOverride?: string) => Promise<boolean>;
}) {
  const editorZoomLevel = useEditorZoomLevel();
  const [localValue, setLocalValue] = React.useState(value);

  React.useEffect(() => {
    setLocalValue(value);
  }, [value]);

  return (
    <textarea
      value={localValue}
      onChange={(event) => {
        const next = event.currentTarget.value;
        setLocalValue(next);
        onChange?.(next);
      }}
      onKeyDown={(event) => {
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
          event.preventDefault();
          void onSave?.(localValue);
        }
      }}
      readOnly={saving || readOnly}
      spellCheck={false}
      data-editor-zoom-surface="file-editor"
      className="h-full w-full resize-none border-0 bg-[var(--editor-surface)] px-4 py-4 font-mono text-ui leading-5 text-[var(--editor-fg)] outline-none"
      style={droneHubEditorTextStyle(editorZoomLevel)}
      aria-label="Plain text editor"
    />
  );
}

function LargeTextFileViewer({
  droneId,
  path,
  size,
  revision,
}: {
  droneId: string;
  path: string;
  size: number;
  revision?: string | null;
}) {
  const [content, setContent] = React.useState('');
  const [nextOffset, setNextOffset] = React.useState(0);
  const [eof, setEof] = React.useState(false);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const requestSeqRef = React.useRef(0);

  React.useEffect(() => {
    requestSeqRef.current += 1;
    setContent('');
    setNextOffset(0);
    setEof(false);
    setLoading(false);
    setError(null);
  }, [droneId, path, revision]);

  const loadNextChunk = React.useCallback(async () => {
    if (!path || loading || eof) return;
    const seq = requestSeqRef.current + 1;
    requestSeqRef.current = seq;
    setLoading(true);
    setError(null);
    try {
      const data = await requestJson<DroneFsTextChunkPayload>(
        `/api/drones/${encodeURIComponent(droneId)}/fs/text-chunk?path=${encodeURIComponent(path)}&offset=${encodeURIComponent(String(nextOffset))}&limit=${encodeURIComponent(String(LARGE_TEXT_CHUNK_BYTES))}`,
      );
      if (requestSeqRef.current !== seq) return;
      if ((data as any)?.ok !== true) {
        throw new Error(String((data as any)?.error ?? 'file chunk request failed'));
      }
      const payload = data as Extract<DroneFsTextChunkPayload, { ok: true }>;
      setContent((prev) => `${prev}${String(payload.content ?? '')}`);
      setNextOffset(Number.isFinite(payload.nextOffset) ? Math.max(0, Math.floor(payload.nextOffset)) : nextOffset);
      setEof(Boolean(payload.eof));
    } catch (err: any) {
      if (requestSeqRef.current !== seq) return;
      setError(String(err?.message ?? err ?? 'file chunk request failed'));
    } finally {
      if (requestSeqRef.current === seq) setLoading(false);
    }
  }, [droneId, eof, loading, nextOffset, path]);

  React.useEffect(() => {
    if (!path || content || loading || eof || error) return;
    void loadNextChunk();
  }, [content, eof, error, loadNextChunk, loading, path]);

  const loadedLabel = `${formatBytes(nextOffset)} / ${formatBytes(size)}`;

  return (
    <div className="h-full min-h-0 flex flex-col bg-[var(--panel)]">
      <div className="flex items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-4 py-2.5">
        <div className="min-w-0">
          <div className="text-ui font-[var(--weight-emphasis)] text-[var(--fg-secondary)]">
            Large file
          </div>
          <div className="mt-0.5 text-compact text-[var(--muted-dim)]">{loadedLabel}</div>
        </div>
        <button
          type="button"
          onClick={() => void loadNextChunk()}
          disabled={loading || eof}
          className={`h-7 px-3 rounded-[var(--radius-medium)] border text-compact font-[var(--weight-emphasis)] transition-colors ${
            loading || eof
              ? 'border-[var(--border-subtle)] bg-transparent text-[var(--muted-dim)] opacity-50 cursor-not-allowed'
              : 'border-[var(--accent-muted)] bg-[var(--accent-subtle)] text-[var(--accent)] hover:shadow-[var(--glow-accent)]'
          }`}
        >
          {eof ? 'Loaded' : loading ? 'Loading...' : 'Load more'}
        </button>
      </div>
      {error ? (
        <div className="m-3 rounded border border-[var(--red-border)] bg-[var(--red-subtle)] px-3 py-2 text-11 text-[var(--red)]">
          {error}
        </div>
      ) : null}
      <pre className="flex-1 min-h-0 overflow-auto whitespace-pre-wrap break-words px-4 py-4 text-ui leading-5 text-[var(--fg-secondary)] font-mono">
        {content || (loading ? 'Loading...' : '')}
      </pre>
    </div>
  );
}

type OpenedDroneFilePanelProps = {
  droneId: string;
  droneName: string;
  /** Where its explorer starts, for workspace links to the file. */
  workspaceHomePath?: string;
  file: DroneOpenedFileState;
  fileTabs?: DroneOpenedFileTabState[];
  activeTabId?: string | null;
  onFileContentChange?: (next: string) => void;
  onSaveFile?: (contentOverride?: string) => Promise<boolean>;
  onReloadFromDisk?: () => void;
  onOverwriteFile?: () => Promise<boolean>;
  onCloseFile?: (tabId?: string | null) => void;
  onCloseFiles?: (tabIds: string[], keepActiveTabId: string) => void;
  onActivateFileTab?: (tabId: string) => void;
  onReorderFileTabs?: (fromTabId: string, toTabId: string) => void;
  /** Labels tabs whose file is in another workspace than the drone's own. */
  workspaceLabelForTab?: (tab: DroneOpenedFileTabState) => string | null;
  onOpenResolvedFile?: (next: { path: string; name: string; line?: number | null; column?: number | null }) => void;
  onAppendFileDictationLine?: (input: {
    droneId: string;
    path: string;
    line: string;
  }) => Promise<boolean>;
  onOpenFileDictationTarget?: (target: {
    droneId: string;
    path: string;
    name: string;
  }) => void;
  readOnly?: boolean;
};

export function OpenedDroneFilePanel({
  droneId,
  droneName,
  workspaceHomePath,
  file,
  fileTabs = [],
  activeTabId = null,
  onFileContentChange,
  onSaveFile,
  onReloadFromDisk,
  onOverwriteFile,
  onCloseFile,
  onCloseFiles,
  onActivateFileTab,
  onReorderFileTabs,
  workspaceLabelForTab,
  onOpenResolvedFile,
  onAppendFileDictationLine,
  onOpenFileDictationTarget,
  readOnly = false,
}: OpenedDroneFilePanelProps) {
  const companionWorkspace = useCompanionWorkspace();
  const themeId = useDroneHubUiStore((state) => state.themeId);
  const monacoTheme = desktopMonacoTheme(themeId);
  const editorZoomLevel = useEditorZoomLevel();
  const {
    path: filePath,
    name: fileName,
    loading: fileLoading,
    saving: fileSaving,
    error: fileError,
    kind: fileKind,
    mime: fileMime,
    size: fileSize,
    content: fileContent,
    dirty: fileDirty,
    targetLine: fileTargetLine,
    targetColumn: fileTargetColumn,
    navigationSeq: fileNavigationSeq,
    revision: fileRevision,
  } = file;
  const activeFilePath = String(filePath ?? '').trim();
  const activeFileViewModeKey = textViewModeKey(droneId, activeFilePath);
  const openedEditorIsText = (fileKind ?? 'text') === 'text';
  const openedFileIsLargeText = fileKind === 'large-text';
  const openedFileIsMarkdown = openedEditorIsText && isMarkdownFile(activeFilePath, fileMime);
  const openedFileIsHtml = (openedEditorIsText || openedFileIsLargeText) && isHtmlFile(activeFilePath, fileMime);
  const openedFileHasTextMode = openedEditorIsText || openedFileIsHtml;
  const [openedTextMode, setOpenedTextMode] = React.useState<TextFileViewMode>(() =>
    activeFilePath && openedFileHasTextMode
      ? shouldRecoverPreviewAsSource(activeFileViewModeKey) ? 'edit' : defaultTextFileViewModeForFile(activeFilePath, fileMime)
      : 'edit',
  );
  const openedTextModeByPathRef = React.useRef(new Map<string, TextFileViewMode>());
  const [markdownOutlineExpansionCommand, setMarkdownOutlineExpansionCommand] =
    React.useState<MarkdownOutlineExpansionCommand | null>(null);
  const [previewSearchRequest, setPreviewSearchRequest] = React.useState(0);
  const markdownPreviewAlignment = useMarkdownPreviewAlignment();
  const [previewContentsCopied, setPreviewContentsCopied] = React.useState(false);
  const [previewCopyError, setPreviewCopyError] = React.useState<string | null>(null);
  const previewCopyTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const panelRef = React.useRef<HTMLDivElement | null>(null);
  const [fullScreen, setFullScreen] = React.useState(false);
  const editorRef = React.useRef<MonacoEditorInstance | null>(null);
  const editorMonacoRef = React.useRef<Parameters<MonacoEditorMountHandler>[1] | null>(null);
  const editorModelChangeListenerRef = React.useRef<{ dispose: () => void } | null>(null);
  const applyingIncomingEditorValueRef = React.useRef(false);
  const editorValueSynchronizerRef = React.useRef(new MonacoEditorValueSynchronizer());
  const incomingEditorValueRef = React.useRef({ path: activeFilePath, value: fileContent ?? '' });
  incomingEditorValueRef.current = { path: activeFilePath, value: fileContent ?? '' };
  const editorTargetHighlightRef = React.useRef<{
    editor: MonacoEditorInstance;
    decorationIds: string[];
  } | null>(null);
  const editorTargetHighlightTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const companionContentRef = React.useRef({ path: activeFilePath, content: fileContent ?? '', revision: 0 });
  if (
    companionContentRef.current.path !== activeFilePath ||
    companionContentRef.current.content !== (fileContent ?? '')
  ) {
    companionContentRef.current = {
      path: activeFilePath,
      content: fileContent ?? '',
      revision: companionContentRef.current.revision + 1,
    };
  }
  const updateCompanionContentRef = React.useCallback((content: string) => {
    if (
      companionContentRef.current.path === activeFilePath &&
      companionContentRef.current.content === content
    ) return;
    companionContentRef.current = {
      path: activeFilePath,
      content,
      revision: companionContentRef.current.revision + 1,
    };
  }, [activeFilePath]);
  const languageActionsRef = React.useRef<{
    goToDefinition: () => void;
    findReferences: () => void;
  } | null>(null);
  const languageRequestSeqRef = React.useRef(0);
  const [referencesState, setReferencesState] = React.useState<ReferencesResultsState>({
    open: false,
    loading: false,
    error: null,
    references: [],
    truncated: false,
  });
  const [openedFileImageZoom, setOpenedFileImageZoom] = React.useState(1);
  const [openedFileImagePan, setOpenedFileImagePan] = React.useState<{ x: number; y: number }>({
    x: 0,
    y: 0,
  });
  const [openedFileImagePanning, setOpenedFileImagePanning] = React.useState(false);
  const openedFileImagePanDragRef = React.useRef<{
    startX: number;
    startY: number;
    baseX: number;
    baseY: number;
  } | null>(null);
  // Right-click on an open image: a menu (copy, download, copy path). A right-drag still pans a zoomed image, so the
  // menu opens when the button comes up where it went down.
  const imageRightDownRef = React.useRef<{ x: number; y: number } | null>(null);
  const [imageMenu, setImageMenu] = React.useState<{ x: number; y: number; view: Window | undefined } | null>(null);
  const [imageNotice, setImageNotice] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (!imageNotice) return;
    const timer = window.setTimeout(() => setImageNotice(null), 1800);
    return () => window.clearTimeout(timer);
  }, [imageNotice]);

  React.useEffect(() => {
    const handleFullScreenChange = () => {
      setFullScreen(document.fullscreenElement === panelRef.current);
    };
    document.addEventListener('fullscreenchange', handleFullScreenChange);
    handleFullScreenChange();
    return () => document.removeEventListener('fullscreenchange', handleFullScreenChange);
  }, []);

  const toggleFullScreen = React.useCallback(() => {
    if (document.fullscreenElement === panelRef.current) {
      void document.exitFullscreen();
      return;
    }
    const panel = panelRef.current;
    if (!panel) return;
    void panel.requestFullscreen().catch((error: unknown) => {
      console.warn(`Unable to enter file editor full screen: ${String(error)}`);
    });
  }, []);

  React.useEffect(() => {
    if (!activeFilePath || !openedFileHasTextMode) {
      setOpenedTextMode('edit');
      return;
    }
    if (takeSourceModeHint(activeFileViewModeKey)) openedTextModeByPathRef.current.set(activeFileViewModeKey, 'edit');
    setOpenedTextMode(
      openedTextModeByPathRef.current.get(activeFileViewModeKey) ??
        (shouldRecoverPreviewAsSource(activeFileViewModeKey) ? 'edit' : defaultTextFileViewModeForFile(activeFilePath, fileMime)),
    );
    setMarkdownOutlineExpansionCommand(null);
  }, [activeFilePath, activeFileViewModeKey, fileMime, openedFileHasTextMode]);

  const setOpenedTextModeForActiveFile = React.useCallback(
    (mode: TextFileViewMode) => {
      if (activeFilePath) openedTextModeByPathRef.current.set(activeFileViewModeKey, mode);
      if (activeFilePath) rememberPreviewRecovery(activeFileViewModeKey, mode === 'edit');
      setOpenedTextMode(mode);
    },
    [activeFilePath, activeFileViewModeKey],
  );

  React.useEffect(() => {
    setPreviewContentsCopied(false);
    if (previewCopyTimerRef.current != null) {
      clearTimeout(previewCopyTimerRef.current);
      previewCopyTimerRef.current = null;
    }
    return () => {
      if (previewCopyTimerRef.current != null) clearTimeout(previewCopyTimerRef.current);
    };
  }, [activeFilePath, fileContent]);

  React.useEffect(() => {
    if ((fileKind ?? 'text') !== 'image' || !activeFilePath) {
      setOpenedFileImageZoom(1);
      setOpenedFileImagePan({ x: 0, y: 0 });
      setOpenedFileImagePanning(false);
      openedFileImagePanDragRef.current = null;
      return;
    }
    setOpenedFileImageZoom(1);
    setOpenedFileImagePan({ x: 0, y: 0 });
    setOpenedFileImagePanning(false);
    openedFileImagePanDragRef.current = null;
  }, [activeFilePath, fileKind]);

  React.useEffect(() => {
    if (!openedFileImagePanning) return;
    const onMouseMove = (event: MouseEvent) => {
      const drag = openedFileImagePanDragRef.current;
      if (!drag) return;
      setOpenedFileImagePan({
        x: drag.baseX + (event.clientX - drag.startX),
        y: drag.baseY + (event.clientY - drag.startY),
      });
    };
    const onMouseUp = () => {
      setOpenedFileImagePanning(false);
      openedFileImagePanDragRef.current = null;
    };
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    return () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };
  }, [openedFileImagePanning]);

  const openedFileShowsMarkdownPreview = openedFileIsMarkdown && openedTextMode === 'preview';
  const openedFileShowsHtmlPreview = openedFileIsHtml && openedTextMode === 'preview';
  const openedFileShowsPreview =
    openedFileShowsMarkdownPreview || openedFileShowsHtmlPreview;
  const openedFileEditorVisible =
    openedEditorIsText && Boolean(activeFilePath) && !openedFileShowsPreview;
  const htmlPreviewLoading = Boolean(fileLoading);
  // A rendered page is not swapped under the reader: newer contents wait behind a prompt.
  // A file too large for the editor is never loaded here; its revision stands for its contents.
  const heldHtmlPreview = useHeldHtmlPreview({
    fileKey: activeFileViewModeKey,
    showing: openedFileShowsHtmlPreview,
    loading: htmlPreviewLoading,
    source: openedFileIsLargeText ? `${fileRevision ?? ''}:${fileSize ?? ''}` : fileContent ?? '',
  });
  const [reloadPromptOpen, setReloadPromptOpen] = React.useState(false);
  React.useEffect(() => setReloadPromptOpen(false), [activeFileViewModeKey]);
  React.useEffect(() => setPreviewCopyError(null), [activeFileViewModeKey]);
  // Unsaved edits are never dropped by one click; the dialog asks what to do with them.
  const requestReloadFromDisk = () => {
    if (fileDirty) setReloadPromptOpen(true);
    else onReloadFromDisk?.();
  };
  const canSaveOverExternalChange = Boolean(file.canOverwriteExternalChange && onOverwriteFile);
  const companionEditorTargetId = `editor:${droneId}:${activeFilePath}`;
  const companionEditorMode = openedFileIsLargeText
    ? 'large-file'
    : fileLoading
      ? 'loading'
      : fileSaving
        ? 'saving'
        : readOnly
          ? 'read-only'
          : openedFileShowsPreview
            ? 'preview'
            : 'edit';
  const companionRevision = () =>
    `${fileRevision ?? ''}:${fileNavigationSeq ?? 0}:${companionContentRef.current.revision}`;

  React.useEffect(() => {
    if (!companionWorkspace || !activeFilePath || (!openedEditorIsText && !openedFileIsLargeText)) return;
    return companionWorkspace.registerEditor({
      id: companionEditorTargetId,
      isEligible: () => Boolean(activeFilePath && (openedEditorIsText || openedFileIsLargeText)),
      read: () => ({
        targetId: companionEditorTargetId,
        path: activeFilePath,
        content: companionEditorMode === 'large-file' ? '' : companionContentRef.current.content,
        revision: companionRevision(),
        mode: companionEditorMode,
        dirty: Boolean(fileDirty),
      }),
      apply: (baseRevision, content) => {
        if (companionEditorMode !== 'edit') throw new Error('EDITOR_NOT_EDITABLE');
        if (baseRevision !== companionRevision()) throw new Error('STALE_EDITOR_REVISION');
        const editor = editorRef.current;
        const model = editor?.getModel();
        if (!editor || !model) throw new Error('EDITOR_NOT_READY');
        editor.pushUndoStop();
        editor.executeEdits('companion', [{ range: model.getFullModelRange(), text: content }]);
        editor.pushUndoStop();
        updateCompanionContentRef(content);
        return { ok: true, revision: companionRevision() };
      },
    });
  }, [
    activeFilePath,
    companionEditorMode,
    companionEditorTargetId,
    companionWorkspace,
    fileDirty,
    fileNavigationSeq,
    fileRevision,
    openedFileIsLargeText,
    openedEditorIsText,
    updateCompanionContentRef,
  ]);
  const monacoOptions = React.useMemo<MonacoEditorProps['options']>(
    () => ({
      ...droneHubMonacoEditorOptions(editorZoomLevel),
      readOnly: Boolean(fileSaving) || readOnly,
    }),
    [editorZoomLevel, fileSaving, readOnly],
  );
  const openedFileMediaSrc = React.useMemo(() => {
    if (!activeFilePath) return '';
    if (fileKind !== 'image' && fileKind !== 'video') return '';
    return desktopFileMediaUrl(droneId, activeFilePath, fileRevision);
  }, [activeFilePath, droneId, fileKind, fileRevision]);
  const clearEditorTargetHighlight = React.useCallback(() => {
    if (editorTargetHighlightTimerRef.current != null) {
      clearTimeout(editorTargetHighlightTimerRef.current);
      editorTargetHighlightTimerRef.current = null;
    }
    const highlight = editorTargetHighlightRef.current;
    editorTargetHighlightRef.current = null;
    if (highlight?.editor.getModel?.()) {
      highlight.editor.deltaDecorations(highlight.decorationIds, []);
    }
  }, []);
  const applyEditorCursorTarget = React.useCallback(() => {
    if (!openedFileEditorVisible || !activeFilePath || !fileTargetLine) return;
    const editor = editorRef.current;
    if (!editor) return;
    const model = editor.getModel?.();
    const maxLine = Number(model?.getLineCount?.() ?? fileTargetLine);
    const line = Math.min(
      Math.max(1, fileTargetLine),
      Number.isFinite(maxLine) && maxLine > 0 ? maxLine : fileTargetLine,
    );
    const requestedColumn = fileTargetColumn ?? 1;
    const maxColumn = Number(model?.getLineMaxColumn?.(line) ?? requestedColumn);
    const column = Math.min(
      Math.max(1, requestedColumn),
      Number.isFinite(maxColumn) && maxColumn > 0 ? maxColumn : requestedColumn,
    );
    editor.setPosition?.({ lineNumber: line, column });
    editor.revealPositionInCenter?.({ lineNumber: line, column });
    clearEditorTargetHighlight();
    const decorationIds = editor.deltaDecorations([], [
      {
        range: {
          startLineNumber: line,
          startColumn: 1,
          endLineNumber: line,
          endColumn: 1,
        },
        options: {
          isWholeLine: true,
          className: 'dh-editor-target-line-highlight',
        },
      },
    ]);
    editorTargetHighlightRef.current = { editor, decorationIds };
    editorTargetHighlightTimerRef.current = setTimeout(clearEditorTargetHighlight, 1_800);
    editor.focus?.();
  }, [
    activeFilePath,
    clearEditorTargetHighlight,
    fileTargetColumn,
    fileTargetLine,
    openedFileEditorVisible,
  ]);
  // Live dictation's thought in progress for this file, shown under its last line until it becomes a line itself.
  const dictationPreviewKey = activeFilePath && droneId ? fileDictationTargetKey({ droneId, path: activeFilePath }) : '';
  const readDictationPreview = React.useCallback(
    () => (dictationPreviewKey ? fileDictationPreview(dictationPreviewKey) : ''),
    [dictationPreviewKey],
  );
  const dictationPreview = React.useSyncExternalStore(subscribeFileDictationPreview, readDictationPreview, readDictationPreview);
  const dictationPreviewZoneRef = React.useRef<{
    editor: MonacoEditorInstance;
    id: string;
    afterLine: number;
    lines: number;
    node: HTMLDivElement;
  } | null>(null);
  const removeDictationPreviewZone = React.useCallback(() => {
    const zone = dictationPreviewZoneRef.current;
    dictationPreviewZoneRef.current = null;
    if (zone?.editor.getModel()) zone.editor.changeViewZones((accessor) => accessor.removeZone(zone.id));
  }, []);
  React.useEffect(() => {
    const editor = editorRef.current;
    const model = editor?.getModel();
    if (!editor || !model || !openedFileEditorVisible || !dictationPreview) {
      removeDictationPreviewZone();
      return;
    }
    const afterLine = model.getLineCount();
    // A zone has a fixed height: a long thought gets a taller one rather than running off the side.
    const lines = Math.min(6, Math.max(1, Math.ceil(dictationPreview.length / 90)));
    let zone = dictationPreviewZoneRef.current;
    if (zone && (zone.editor !== editor || zone.afterLine !== afterLine || zone.lines !== lines)) {
      removeDictationPreviewZone();
      zone = null;
    }
    if (!zone) {
      const node = editor.getDomNode()?.ownerDocument.createElement('div') ?? document.createElement('div');
      node.className = 'dh-file-dictation-preview';
      let id = '';
      editor.changeViewZones((accessor) => {
        id = accessor.addZone({ afterLineNumber: afterLine, heightInLines: lines, domNode: node });
      });
      zone = { editor, id, afterLine, lines, node };
      dictationPreviewZoneRef.current = zone;
    }
    zone.node.textContent = dictationPreview;
  }, [activeFilePath, dictationPreview, fileContent, openedFileEditorVisible, removeDictationPreviewZone]);
  React.useEffect(() => removeDictationPreviewZone, [removeDictationPreviewZone]);
  const handleEditorChange = React.useCallback<NonNullable<MonacoEditorProps['onChange']>>(
    (next) => {
      const content = next ?? '';
      updateCompanionContentRef(content);
      if (applyingIncomingEditorValueRef.current) return;
      editorValueSynchronizerRef.current.recordLocalChange(activeFilePath, content);
      onFileContentChange?.(content);
    },
    [activeFilePath, onFileContentChange, updateCompanionContentRef],
  );
  const handleEditorBeforeMount = React.useCallback<
    NonNullable<MonacoEditorProps['beforeMount']>
  >((monaco) => {
    defineDroneHubMonacoThemes(monaco);
    configureMonacoTypeScriptDiagnostics(monaco.languages.typescript);
  }, []);
  const workspaceNavigationId = useWorkspaceNavigationId(droneId);
  const syncIncomingEditorValue = React.useCallback((editor: MonacoEditorInstance) => {
    const model = editor.getModel();
    const monaco = editorMonacoRef.current;
    const incoming = incomingEditorValueRef.current;
    if (!model || !monaco || !incoming.path) return;
    if (model.uri.toString() !== monaco.Uri.parse(incoming.path).toString()) return;
    if (
      !editorValueSynchronizerRef.current.shouldApplyIncoming(
        incoming.path,
        incoming.value,
        model.getValue(),
      )
    ) return;

    applyingIncomingEditorValueRef.current = true;
    try {
      replaceMonacoEditorValue(editor, incoming.value);
    } finally {
      applyingIncomingEditorValueRef.current = false;
    }
  }, []);

  React.useEffect(() => {
    const editor = editorRef.current;
    if (editor && openedFileEditorVisible) syncIncomingEditorValue(editor);
  }, [activeFilePath, fileContent, openedFileEditorVisible, syncIncomingEditorValue]);

  React.useEffect(() => {
    if (!activeFilePath || !droneId) return;
    let id = desktopWorkspaceLoads.find('file-open', { droneId, path: activeFilePath });
    if (!id) {
      id = beginDesktopWorkspaceLoad('file-open', droneId, activeFilePath);
      if (!fileLoading) desktopWorkspaceLoads.mark(id, 'cacheHit', 1);
    }
    return () => desktopWorkspaceLoads.finish(id, 'superseded');
  }, [activeFilePath, droneId, fileNavigationSeq, workspaceNavigationId]);
  // Monaco keeps the editor across tab switches and runs onMount once, so its
  // commands must read the current tab's save handler, not the first one's.
  const onSaveFileRef = React.useRef(onSaveFile);
  onSaveFileRef.current = onSaveFile;
  // A link to this file at the cursor's line, to paste into documents and chats.
  const copyWorkspaceLinkRef = React.useRef<(line: number | null) => void>(() => {});
  copyWorkspaceLinkRef.current = (line) => {
    const path = activeFilePath;
    if (!path) return;
    void workspaceLinkForPath({ shownId: droneId, homePath: workspaceHomePath ?? '', path, line })
      .then((link) => (link ? copyText(link) : false))
      .catch(() => false);
  };
  const handleEditorMount = React.useCallback<MonacoEditorMountHandler>(
    (editor, monaco) => {
      editorRef.current = editor;
      editorMonacoRef.current = monaco;
      editorModelChangeListenerRef.current?.dispose();
      editorModelChangeListenerRef.current = editor.onDidChangeModel(() => {
        syncIncomingEditorValue(editor);
      });
      editor.onDidFocusEditorText(() => companionWorkspace?.focusEditor(companionEditorTargetId));
      editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
        void onSaveFileRef.current?.(editor.getValue());
      });
      editor.addCommand(monaco.KeyCode.F12, () => {
        languageActionsRef.current?.goToDefinition();
      });
      editor.addCommand(monaco.KeyMod.Shift | monaco.KeyCode.F12, () => {
        languageActionsRef.current?.findReferences();
      });
      editor.addAction({
        id: 'drone-hub.copy-workspace-link',
        label: 'Copy Workspace Link',
        contextMenuGroupId: '9_cutcopypaste',
        contextMenuOrder: 10,
        run: (current) => copyWorkspaceLinkRef.current(current.getPosition()?.lineNumber ?? null),
      });
      applyEditorCursorTarget();
      syncIncomingEditorValue(editor);
      const diagnosticId = desktopWorkspaceLoads.find('file-open', { droneId, path: activeFilePath ?? '' });
      desktopWorkspaceLoads.mark(diagnosticId, 'editorMounted');
      desktopWorkspaceLoads.mark(diagnosticId, 'editorReady');
      desktopWorkspaceLoads.committed(diagnosticId);
    },
    [activeFilePath, droneId, applyEditorCursorTarget, companionEditorTargetId, companionWorkspace, syncIncomingEditorValue],
  );
  const imageDiagnosticRef = React.useRef<HTMLImageElement | null>(null);
  React.useEffect(() => {
    if (fileLoading || !activeFilePath) return;
    const id = desktopWorkspaceLoads.find('file-open', { droneId, path: activeFilePath });
    if (fileError) { desktopWorkspaceLoads.finish(id, 'error'); return; }
    desktopWorkspaceLoads.mark(id, 'surfaceCommitted');
    if (fileKind === 'image') {
      if (imageDiagnosticRef.current?.complete && imageDiagnosticRef.current.naturalWidth > 0) {
        desktopWorkspaceLoads.mark(id, 'imageDecoded');
        desktopWorkspaceLoads.committed(id);
      }
    } else if (!openedFileEditorVisible || editorRef.current) {
      desktopWorkspaceLoads.mark(id, openedFileEditorVisible ? 'editorReady' : 'previewReady');
      desktopWorkspaceLoads.committed(id);
    }
  }, [activeFilePath, droneId, fileLoading, fileError, fileKind, fileNavigationSeq, openedFileEditorVisible, workspaceNavigationId]);

  React.useEffect(() => {
    if (!openedFileEditorVisible) {
      clearEditorTargetHighlight();
      editorModelChangeListenerRef.current?.dispose();
      editorModelChangeListenerRef.current = null;
      editorRef.current = null;
      editorMonacoRef.current = null;
    }
  }, [clearEditorTargetHighlight, openedFileEditorVisible]);

  React.useEffect(() => () => {
    clearEditorTargetHighlight();
    editorModelChangeListenerRef.current?.dispose();
  }, [clearEditorTargetHighlight]);

  React.useEffect(() => {
    languageRequestSeqRef.current += 1;
    setReferencesState({
      open: false,
      loading: false,
      error: null,
      references: [],
      truncated: false,
    });
  }, [activeFilePath, droneId]);

  React.useEffect(() => {
    if (!fileDirty) return;
    languageRequestSeqRef.current += 1;
    setReferencesState((prev) => {
      if (!prev.open && !prev.loading && !prev.error && prev.references.length === 0) return prev;
      return {
        open: false,
        loading: false,
        error: null,
        references: [],
        truncated: false,
      };
    });
  }, [fileDirty]);

  React.useEffect(() => {
    if (!openedFileEditorVisible || Boolean(fileLoading) || !activeFilePath || !fileTargetLine)
      return;
    if (!fileNavigationSeq) return;
    applyEditorCursorTarget();
  }, [
    activeFilePath,
    applyEditorCursorTarget,
    fileLoading,
    fileNavigationSeq,
    fileTargetLine,
    openedFileEditorVisible,
  ]);

  React.useEffect(() => {
    if (!openedFileEditorVisible || Boolean(fileLoading) || !activeFilePath || fileTargetLine)
      return;
    editorRef.current?.focus?.();
  }, [activeFilePath, fileLoading, fileTargetLine, openedFileEditorVisible]);

  const resolvePreviewImageSrc = React.useCallback(
    (src: string) => resolveMarkdownPreviewImageSrc(droneId, activeFilePath, src),
    [activeFilePath, droneId],
  );
  const openPreviewLink = React.useCallback(
    (href: string, fromPath?: string): boolean => {
      // A file in a workspace, this one or another: the Hub's window opens it.
      if (openWorkspaceLink(href)) return true;
      if (!onOpenResolvedFile) return false;
      // A link in a page framed inside an HTML preview is relative to that page.
      const resolved = resolveMarkdownPreviewLinkTarget(fromPath ?? activeFilePath, href);
      if (!resolved) return false;
      const name = resolved.path.split('/').filter(Boolean).pop() || resolved.path;
      onOpenResolvedFile({
        path: resolved.path,
        name,
        line: resolved.line,
        column: resolved.column,
      });
      return true;
    },
    [activeFilePath, onOpenResolvedFile],
  );

  const copyPreviewContents = React.useCallback(async () => {
    let text = fileContent ?? '';
    let failed = false;
    setPreviewCopyError(null);
    if (openedFileIsLargeText) {
      try {
        text = await readLargeHtmlSource(droneId, activeFilePath, new AbortController().signal, fileSize);
      } catch (error) {
        failed = true;
        setPreviewCopyError(String((error as Error)?.message ?? error));
      }
    }
    if (!failed && !(await copyText(text))) return;
    if (!failed) setPreviewContentsCopied(true);
    if (previewCopyTimerRef.current != null) clearTimeout(previewCopyTimerRef.current);
    previewCopyTimerRef.current = setTimeout(() => {
      setPreviewContentsCopied(false);
      setPreviewCopyError(null);
      previewCopyTimerRef.current = null;
    }, failed ? 4000 : 1200);
  }, [fileContent, openedFileIsLargeText, droneId, activeFilePath, fileSize]);

  const languageCommandsDisabled =
    !openedFileEditorVisible ||
    Boolean(fileLoading) ||
    Boolean(fileSaving) ||
    Boolean(fileDirty) ||
    !onOpenResolvedFile ||
    readOnly;

  const activeLanguagePosition = React.useCallback(() => {
    if (languageCommandsDisabled) return null;
    return activeLanguagePositionFromEditor(editorRef.current, activeFilePath);
  }, [activeFilePath, languageCommandsDisabled]);

  const openLanguageLocation = React.useCallback(
    (location: LanguageLocation) => {
      if (!onOpenResolvedFile) return;
      openLanguageLocationInEditor(location, onOpenResolvedFile);
    },
    [onOpenResolvedFile],
  );

  const goToDefinition = React.useCallback(() => {
    const position = activeLanguagePosition();
    if (!position) return;
    const seq = languageRequestSeqRef.current + 1;
    languageRequestSeqRef.current = seq;
    void fetchLanguageDefinition(droneId, position)
      .then((payload) => {
        if (languageRequestSeqRef.current !== seq) return;
        if (payload.ok !== true)
          throw new Error(String((payload as any).error ?? 'definition lookup failed'));
        if (!payload.target) return;
        openLanguageLocation(payload.target);
      })
      .catch((error: any) => {
        if (languageRequestSeqRef.current !== seq) return;
        console.warn(String(error?.message ?? error ?? 'definition lookup failed'));
      });
  }, [activeLanguagePosition, droneId, openLanguageLocation]);

  const findReferences = React.useCallback(() => {
    const position = activeLanguagePosition();
    if (!position) return;
    const seq = languageRequestSeqRef.current + 1;
    languageRequestSeqRef.current = seq;
    setReferencesState({
      open: true,
      loading: true,
      error: null,
      references: [],
      truncated: false,
    });
    void fetchLanguageReferences(droneId, position)
      .then((payload) => {
        if (languageRequestSeqRef.current !== seq) return;
        if (payload.ok !== true)
          throw new Error(String((payload as any).error ?? 'reference lookup failed'));
        setReferencesState({
          open: true,
          loading: false,
          error: null,
          references: payload.references,
          truncated: Boolean(payload.truncated),
        });
      })
      .catch((error: any) => {
        if (languageRequestSeqRef.current !== seq) return;
        setReferencesState({
          open: true,
          loading: false,
          error: String(error?.message ?? error ?? 'reference lookup failed'),
          references: [],
          truncated: false,
        });
      });
  }, [activeLanguagePosition, droneId]);

  React.useEffect(() => {
    languageActionsRef.current = { goToDefinition, findReferences };
  }, [findReferences, goToDefinition]);

  const modeButtonClassName = (disabled: boolean) =>
    `h-6 rounded-[var(--radius-small)] bg-transparent px-2 text-10 font-[var(--weight-semibold)] text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--fg-secondary)] ${
      disabled ? 'cursor-not-allowed opacity-50' : ''
    }`;
  const headingActionClassName = (disabled: boolean) =>
    `flex h-5 w-5 items-center justify-center rounded-[var(--radius-small)] bg-transparent text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--fg-secondary)] ${
      disabled ? 'cursor-not-allowed opacity-50' : ''
    }`;
  const plainTextEditorFallback = (
    <PlainTextEditorFallback
      value={fileContent ?? ''}
      saving={Boolean(fileSaving)}
      readOnly={readOnly}
      onChange={(next) => {
        updateCompanionContentRef(next);
        onFileContentChange?.(next);
      }}
      onSave={onSaveFile}
    />
  );
  // Expand on focus widens the editor just enough for most of its lines; previews ask for nothing.
  usePanelExpansionMeasure(panelRef, () => {
    const editor = editorRef.current;
    const monaco = editorMonacoRef.current;
    const model = editor?.getModel();
    if (!openedFileEditorVisible || !editor || !monaco || !model) return 0;
    const tabSize = model.getOptions().tabSize;
    const lineCount = model.getLineCount();
    // Large files are sampled; a percentile does not need every line.
    const step = Math.max(1, Math.floor(lineCount / 20_000));
    const lengths: number[] = [];
    for (let line = 1; line <= lineCount; line += step) lengths.push(visualLineLength(model.getLineContent(line), tabSize));
    const columns = targetCodeColumns(lengths);
    if (!columns) return 0;
    const characterWidth = editor.getOption(monaco.editor.EditorOption.fontInfo).typicalHalfwidthCharacterWidth;
    return Math.max(0, Math.ceil((columns + 2) * characterWidth - editor.getLayoutInfo().contentWidth));
  });
  return (
    <React.Profiler id="file-pane" onRender={(_id, _phase, duration) => {
      const id = desktopWorkspaceLoads.find('file-open', { droneId, path: activeFilePath ?? '' });
      desktopWorkspaceLoads.accumulate(id, 'reactRenderMs', duration);
    }}>
    <div
      ref={panelRef}
      onKeyDownCapture={(event) => {
        if (openedFileShowsMarkdownPreview && (event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'f') {
          event.preventDefault();
          event.stopPropagation();
          setPreviewSearchRequest((previous) => previous + 1);
        }
      }}
      className="dh-opened-file-panel h-full min-h-0 overflow-hidden bg-[var(--panel-alt)]"
    >
      <div className="min-w-0 h-full min-h-0 bg-[var(--panel-alt)] flex flex-col">
        <OpenedDroneFileTabs
          tabs={fileTabs}
          activeTabId={activeTabId}
          onActivateTab={(tabId) => onActivateFileTab?.(tabId)}
          onCloseTab={(tabId) => onCloseFile?.(tabId)}
          onCloseTabs={onCloseFiles}
          onReorderTabs={(fromTabId, toTabId) => onReorderFileTabs?.(fromTabId, toTabId)}
          workspaceLabel={workspaceLabelForTab}
          trailingActions={
            (onAppendFileDictationLine && onOpenFileDictationTarget) ||
            openedFileIsMarkdown ||
            openedFileIsHtml ? (
              <div className="flex items-center gap-1.5">
                {onAppendFileDictationLine && onOpenFileDictationTarget ? (
                  <FileDictationEditorAction
                    droneId={droneId}
                    droneName={droneName}
                    path={activeFilePath}
                    name={fileName || activeFilePath}
                    editable={!readOnly && openedEditorIsText}
                    loading={Boolean(fileLoading)}
                    saving={Boolean(fileSaving)}
                    externallyChanged={Boolean(file.externallyChanged)}
                    onAppendLine={onAppendFileDictationLine}
                    onOpenTarget={onOpenFileDictationTarget}
                  />
                ) : null}
                {openedFileShowsMarkdownPreview ? (
                  <button
                    type="button"
                    onClick={toggleMarkdownPreviewAlignment}
                    className={`${headingActionClassName(false)} ${
                      markdownPreviewAlignment === 'left' ? '!bg-[var(--hover)] !text-[var(--fg-secondary)]' : ''
                    }`}
                    aria-pressed={markdownPreviewAlignment === 'left'}
                    title={
                      markdownPreviewAlignment === 'left'
                        ? 'Centre the preview text'
                        : 'Align the preview text with the editor'
                    }
                    aria-label="Align the preview text with the editor"
                  >
                    <PreviewAlignmentIcon alignment={markdownPreviewAlignment} />
                  </button>
                ) : null}
                {openedFileIsMarkdown || openedFileIsHtml ? (
                  <>
                    {openedFileShowsPreview ? (
                      <div className="relative">
                        {previewContentsCopied || previewCopyError ? (
                          <div
                            role="status"
                            aria-live="polite"
                            className="pointer-events-none absolute right-0 top-full z-20 mt-1 whitespace-nowrap rounded-[var(--radius-medium)] border border-[var(--border-subtle)] bg-[var(--panel-overlay)] px-2 py-1 text-caption text-[var(--fg-secondary)] shadow-[0_6px_14px_var(--shadow-color)]"
                          >
                            {previewCopyError ?? 'Copied'}
                          </div>
                        ) : null}
                        <button
                          type="button"
                          onClick={() => void copyPreviewContents()}
                          disabled={htmlPreviewLoading}
                          className={headingActionClassName(htmlPreviewLoading)}
                          title={previewContentsCopied ? 'Copied file contents' : 'Copy file contents'}
                          aria-label="Copy file contents"
                        >
                          <IconCopy className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ) : null}
                    {openedFileShowsHtmlPreview ? (
                      <button
                        type="button"
                        onClick={heldHtmlPreview.refresh}
                        disabled={htmlPreviewLoading}
                        className={headingActionClassName(htmlPreviewLoading)}
                        title="Reload preview"
                        aria-label="Reload preview"
                      >
                        <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="M20 11a8 8 0 1 0-2.3 5.7" />
                          <path d="M20 4v7h-7" />
                        </svg>
                      </button>
                    ) : null}
                    {openedFileShowsMarkdownPreview ? (
                      <div
                        className="flex h-7 items-center gap-0.5 rounded-[var(--radius-medium)] border border-[var(--border-subtle)] bg-[var(--surface-softest)] p-0.5"
                        role="group"
                        aria-label="Heading expansion"
                      >
                        <button
                          type="button"
                          onClick={() =>
                            setMarkdownOutlineExpansionCommand((previous) => ({
                              action: 'collapse',
                              sequence: (previous?.sequence ?? 0) + 1,
                            }))
                          }
                          disabled={Boolean(fileLoading)}
                          className={headingActionClassName(Boolean(fileLoading))}
                          title="Collapse all Markdown headings"
                          aria-label="Collapse all Markdown headings"
                        >
                          <CollapseAllHeadingsIcon />
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setMarkdownOutlineExpansionCommand((previous) => ({
                              action: 'expand',
                              sequence: (previous?.sequence ?? 0) + 1,
                            }))
                          }
                          disabled={Boolean(fileLoading)}
                          className={headingActionClassName(Boolean(fileLoading))}
                          title="Expand all Markdown headings"
                          aria-label="Expand all Markdown headings"
                        >
                          <ExpandAllHeadingsIcon />
                        </button>
                      </div>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => {
                        if (openedFileShowsPreview) {
                          setOpenedTextModeForActiveFile('edit');
                          setMarkdownOutlineExpansionCommand(null);
                        } else {
                          setOpenedTextModeForActiveFile('preview');
                          setMarkdownOutlineExpansionCommand(null);
                        }
                      }}
                      disabled={Boolean(fileLoading)}
                      className={modeButtonClassName(Boolean(fileLoading))}
                      title={
                        openedFileShowsPreview
                          ? readOnly || openedFileIsLargeText
                            ? `View ${openedFileIsHtml ? 'HTML' : 'markdown'} source`
                            : `Edit ${openedFileIsHtml ? 'HTML' : 'markdown'} source`
                          : `Render ${openedFileIsHtml ? 'isolated HTML' : 'markdown'} preview`
                      }
                    >
                      {openedFileShowsPreview ? (readOnly || openedFileIsLargeText ? 'Source' : 'Edit') : 'Preview'}
                    </button>
                  </>
                ) : null}
              </div>
            ) : null
          }
          fullScreenAction={{ active: fullScreen, onToggle: toggleFullScreen }}
        />
        {fileError ? (
          <div className="m-3 rounded-[var(--radius-medium)] border border-[var(--red-border)] bg-[var(--red-subtle)] px-3 py-2 text-compact text-[var(--red)]">
            {fileError}
          </div>
        ) : null}
        {file.externallyChanged ? (
          <div className="mx-3 mt-3 flex items-center justify-between gap-3 rounded-[var(--radius-medium)] border border-[var(--yellow-border)] bg-[var(--yellow-subtle)] px-3 py-2 text-compact text-[var(--fg-secondary)]">
            <span>
              This file changed on disk{fileDirty ? ' while you have unsaved edits.' : '.'}
            </span>
            <div className="flex shrink-0 items-center gap-1.5">
              {fileDirty && file.canOverwriteExternalChange && onOverwriteFile ? (
                <button
                  type="button"
                  onClick={() => void onOverwriteFile()}
                  className="rounded-[var(--radius-medium)] border border-[var(--yellow-border)] bg-transparent px-2 py-1 font-[var(--weight-semibold)] text-[var(--yellow)] hover:bg-[var(--yellow-subtle)]"
                >
                  Overwrite
                </button>
              ) : null}
              <button
                type="button"
                onClick={requestReloadFromDisk}
                className="rounded-[var(--radius-medium)] border border-[var(--border)] bg-[var(--panel)] px-2 py-1 font-[var(--weight-semibold)] text-[var(--fg)] hover:bg-[var(--hover)]"
              >
                {fileDirty ? 'Reload from disk…' : 'Reload from disk'}
              </button>
            </div>
          </div>
        ) : null}
        {openedFileShowsHtmlPreview && heldHtmlPreview.stale ? (
          <div role="status" className="mx-3 mt-3 flex items-center justify-between gap-3 rounded-[var(--radius-medium)] border border-[var(--border)] bg-[var(--surface-softest)] px-3 py-2 text-compact text-[var(--fg-secondary)]">
            <span>This page changed. The preview still shows the earlier version.</span>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={heldHtmlPreview.ignore}
                className="rounded-[var(--radius-medium)] border border-transparent bg-transparent px-2 py-1 font-[var(--weight-semibold)] text-[var(--muted)] hover:bg-[var(--hover)]"
              >
                Ignore
              </button>
              <button
                type="button"
                onClick={heldHtmlPreview.refresh}
                className="rounded-[var(--radius-medium)] border border-[var(--border)] bg-[var(--panel)] px-2 py-1 font-[var(--weight-semibold)] text-[var(--fg)] hover:bg-[var(--hover)]"
              >
                Reload preview
              </button>
            </div>
          </div>
        ) : null}
        <UiDialog
          open={reloadPromptOpen}
          onClose={() => setReloadPromptOpen(false)}
          title={`Reload ${fileName || 'this file'} from disk?`}
          description={
            canSaveOverExternalChange
              ? 'The file changed on disk and you have unsaved edits. Save your edits over the new version, or discard them and load what is on disk.'
              : 'The file on disk is gone or changed and you have unsaved edits. Reloading discards them.'
          }
          tone="danger"
          size="small"
          showCloseButton={false}
          // Full screen shows only this panel, so the dialog has to live inside it.
          portalContainer={fullScreen ? panelRef.current ?? undefined : undefined}
          footer={
            <>
              <UiButton size="medium" onClick={() => setReloadPromptOpen(false)}>Cancel</UiButton>
              <UiButton
                size="medium"
                variant="danger"
                onClick={() => {
                  setReloadPromptOpen(false);
                  onReloadFromDisk?.();
                }}
              >
                Discard my edits and reload
              </UiButton>
              {canSaveOverExternalChange ? (
                <UiButton
                  size="medium"
                  variant="primary"
                  onClick={() => {
                    setReloadPromptOpen(false);
                    void onOverwriteFile?.();
                  }}
                >
                  Save my edits
                </UiButton>
              ) : null}
            </>
          }
        />
        <div className="flex-1 min-h-[360px] flex flex-col">
          <div className="flex-1 min-h-0">
            {fileLoading ? (
              <div className="h-full w-full">
                <UiCenteredLoadingState message="Loading file…" />
              </div>
            ) : fileKind === 'image' && openedFileMediaSrc ? (
              <div
                className="relative h-full w-full p-3 flex items-center justify-center select-none"
                style={{
                  cursor:
                    openedFileImageZoom > 1
                      ? openedFileImagePanning
                        ? 'grabbing'
                        : 'grab'
                      : 'default',
                }}
                onWheel={(event) => {
                  event.preventDefault();
                  const factor = event.deltaY < 0 ? 1.15 : 1 / 1.15;
                  setOpenedFileImageZoom((prev) => {
                    const next = Math.max(1, Math.min(8, prev * factor));
                    if (next === 1 && prev !== 1) {
                      setOpenedFileImagePan({ x: 0, y: 0 });
                      setOpenedFileImagePanning(false);
                      openedFileImagePanDragRef.current = null;
                    }
                    return next;
                  });
                }}
                onMouseUp={(event) => {
                  if (event.button !== 2) return;
                  const down = imageRightDownRef.current;
                  imageRightDownRef.current = null;
                  if (!down || Math.hypot(event.clientX - down.x, event.clientY - down.y) > 4) return;
                  setImageMenu({ x: event.clientX, y: event.clientY, view: event.currentTarget.ownerDocument.defaultView ?? undefined });
                }}
                onMouseDown={(event) => {
                  if (event.button !== 2) return;
                  imageRightDownRef.current = { x: event.clientX, y: event.clientY };
                  if (openedFileImageZoom <= 1) return;
                  event.preventDefault();
                  openedFileImagePanDragRef.current = {
                    startX: event.clientX,
                    startY: event.clientY,
                    baseX: openedFileImagePan.x,
                    baseY: openedFileImagePan.y,
                  };
                  setOpenedFileImagePanning(true);
                }}
                onContextMenu={(event) => {
                  event.preventDefault();
                  // A right button press opens the menu when it comes up (above); a Ctrl-click on a Mac or the Menu
                  // key arrive here without one.
                  if (imageRightDownRef.current) return;
                  setImageMenu({ x: event.clientX, y: event.clientY, view: event.currentTarget.ownerDocument.defaultView ?? undefined });
                }}
              >
                <img
                  ref={imageDiagnosticRef}
                  onLoad={() => {
                    const id = desktopWorkspaceLoads.find('file-open', { droneId, path: activeFilePath ?? '' });
                    desktopWorkspaceLoads.mark(id, 'imageDecoded');
                    desktopWorkspaceLoads.committed(id);
                  }}
                  onError={() => desktopWorkspaceCommitted('file-open', droneId, activeFilePath ?? '', true)}
                  src={openedFileMediaSrc}
                  alt={fileName ?? 'image preview'}
                  draggable={false}
                  onDragStart={(event) => event.preventDefault()}
                  className="max-w-full max-h-full object-contain rounded border border-[var(--border-subtle)] bg-[var(--panel-alt)]"
                  style={{
                    transform: `translate(${openedFileImagePan.x}px, ${openedFileImagePan.y}px) scale(${openedFileImageZoom})`,
                    transformOrigin: 'center center',
                  }}
                />
                {imageNotice ? (
                  <div role="status" className="pointer-events-none absolute bottom-4 left-1/2 -translate-x-1/2 rounded-[var(--radius-medium)] border border-[var(--border-subtle)] bg-[var(--panel-raised)] px-3 py-1.5 text-12 text-[var(--fg-secondary)] shadow-[var(--shadow-menu)]">
                    {imageNotice}
                  </div>
                ) : null}
                {imageMenu ? (
                  <SidebarContextMenu
                    x={imageMenu.x}
                    y={imageMenu.y}
                    view={imageMenu.view}
                    label={fileName ?? 'Image'}
                    onClose={() => setImageMenu(null)}
                    items={[
                      {
                        id: 'copy-image',
                        label: 'Copy image',
                        onSelect: () => {
                          void copyImageToClipboard(openedFileMediaSrc)
                            .then(() => setImageNotice('Image copied'))
                            .catch((error: unknown) => setImageNotice(error instanceof Error ? error.message : String(error)));
                        },
                      },
                      {
                        id: 'download',
                        label: 'Download',
                        onSelect: () => {
                          if (activeFilePath) downloadFile(`/api/drones/${encodeURIComponent(droneId)}/fs/download?path=${encodeURIComponent(activeFilePath)}`, fileName ?? undefined);
                        },
                      },
                      {
                        id: 'copy-path',
                        label: 'Copy path',
                        separatorBefore: true,
                        onSelect: () => {
                          if (activeFilePath) void copyText(activeFilePath).then((ok) => ok && setImageNotice('Path copied'));
                        },
                      },
                    ]}
                  />
                ) : null}
              </div>
            ) : fileKind === 'video' && openedFileMediaSrc ? (
              <div className="h-full w-full p-3 flex items-center justify-center">
                <VideoPreview
                  src={openedFileMediaSrc}
                  label={fileName ?? 'video preview'}
                  mime={fileMime}
                  className="max-w-full max-h-full rounded border border-[var(--border-subtle)] bg-[var(--panel-alt)]"
                  loadingClassName="min-h-[120px] flex items-center justify-center text-12 text-[var(--muted)] px-3 text-center"
                />
              </div>
            ) : openedFileIsLargeText && activeFilePath && !openedFileShowsHtmlPreview ? (
              <LargeTextFileViewer
                droneId={droneId}
                path={activeFilePath}
                size={fileSize}
                revision={fileRevision}
              />
            ) : fileKind === 'binary' ? (
              <div className="h-full w-full flex items-center justify-center px-6">
                <div className="max-w-[560px] rounded border border-[var(--border-subtle)] bg-[var(--panel-alt)] px-4 py-3 text-center">
                  <div className="text-12 text-[var(--fg-secondary)]">
                    Binary file preview is not available.
                  </div>
                  <div className="mt-1 text-11 text-[var(--muted)]">
                    {fileMime ? `${fileMime} • ` : ''}
                    {formatBytes(fileSize)}
                  </div>
                </div>
              </div>
            ) : openedFileShowsMarkdownPreview ? (
              <MarkdownOutlinePreview
                key={activeFileViewModeKey}
                searchRequest={previewSearchRequest}
                text={fileContent ?? ''}
                onOpenLink={openPreviewLink}
                resolveImageSrc={resolvePreviewImageSrc}
                expansionCommand={markdownOutlineExpansionCommand}
                alignment={markdownPreviewAlignment}
                targetLine={fileTargetLine}
                targetNavigationSeq={fileNavigationSeq}
              />
            ) : openedFileShowsHtmlPreview && htmlPreviewLoading ? (
              <UiCenteredLoadingState message="Loading HTML file…" />
            ) : openedFileShowsHtmlPreview ? (
              <IsolatedHtmlPreview key={`${activeFileViewModeKey}:${heldHtmlPreview.renderSeq}`} source={openedFileIsLargeText ? null : heldHtmlPreview.source} fileName={fileName} droneId={droneId} filePath={activeFilePath} onOpenLink={openPreviewLink} />
            ) : openedFileEditorVisible ? (
              <AppShortcutBoundary
                data-editor-zoom-surface="file-editor"
                className="h-full w-full"
              >
                <MonacoEditorErrorBoundary fallback={plainTextEditorFallback}>
                  <React.Suspense fallback={plainTextEditorFallback}>
                    <MonacoEditor
                      path={activeFilePath || undefined}
                      language={editorLanguageForPath(activeFilePath)}
                      defaultValue={fileContent ?? ''}
                      loading={plainTextEditorFallback}
                      onChange={handleEditorChange}
                      beforeMount={handleEditorBeforeMount}
                      onMount={handleEditorMount}
                      theme={monacoTheme.id}
                      options={monacoOptions}
                    />
                  </React.Suspense>
                </MonacoEditorErrorBoundary>
              </AppShortcutBoundary>
            ) : (
              <div className="h-full w-full flex items-center justify-center text-12 text-[var(--muted)]">
                No file selected.
              </div>
            )}
          </div>
          {openedFileEditorVisible ? (
            <ReferencesResultsPanel
              state={referencesState}
              onOpenReference={(next) => onOpenResolvedFile?.(next)}
              onClose={() =>
                setReferencesState((prev) => ({
                  ...prev,
                  open: false,
                  loading: false,
                }))
              }
            />
          ) : null}
        </div>
      </div>
    </div>
    </React.Profiler>
  );
}
