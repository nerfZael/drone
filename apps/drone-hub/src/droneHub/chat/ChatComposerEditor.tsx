import React from 'react';
import { PortableEditorHost } from './PortableEditorHost';
import { desktopMonacoTheme } from '../../theme';
import { AppShortcutBoundary } from '../app/AppShortcutBoundary';
import { useDroneHubUiStore } from '../app/use-drone-hub-ui-store';
import { isChatEditorQueueShortcut } from './chat-send-shortcuts';
import {
  DRONE_HUB_MONACO_SCROLLBAR_OPTIONS,
  defineDroneHubMonacoThemes,
  MonacoEditor,
  MonacoEditorErrorBoundary,
  type MonacoEditorInstance,
  type MonacoEditorMountHandler,
  type MonacoEditorProps,
} from '../files/monaco-editor-loader';
import { editorZoomedPixels, useEditorZoomLevel } from '../files/editor-zoom';

export type ChatComposerSelection = {
  start: number;
  end: number;
};

export type ChatComposerEditorHandle = {
  blur: () => void;
  focus: () => void;
  getSelection: () => ChatComposerSelection;
  setSelection: (selection: ChatComposerSelection) => void;
  applyCompanionEdit: (content: string) => boolean;
};

// One line: the 20px line plus 10px padding above and below; it grows with the text.
const CHAT_COMPOSER_EDITOR_MIN_HEIGHT = '2.5rem';
const CHAT_COMPOSER_EDITOR_MAX_HEIGHT = '80cqh';

type ChatComposerEditorProps = {
  value: string;
  disabled: boolean;
  readOnly?: boolean;
  autoFocus?: boolean;
  focusTargetId?: string;
  initialSelection: ChatComposerSelection;
  onChange: (next: string) => void;
  onSelectionChange: (selection: ChatComposerSelection) => void;
  onFocus?: () => void;
  onSendQueued: () => void;
  ariaLabel: string;
  maxHeight?: string;
  /** Fills its container's height instead of growing with the text. */
  fillHeight?: boolean;
  /** Keep input and keyboard focus scoped to an editor that can move between windows. */
  portable?: boolean;
  /** `@` completions, as the text box's menu offers them: who can be mentioned, and what each inserts. */
  mentionOptions?: (query: string) => Array<{ key: string; label: string; detail?: string | null; insert: string }>;
};

function clampSelection(selection: ChatComposerSelection, value: string): ChatComposerSelection {
  const start = Math.min(Math.max(0, selection.start), value.length);
  const end = Math.min(Math.max(start, selection.end), value.length);
  return { start, end };
}

export const ChatComposerEditor = React.forwardRef<
  ChatComposerEditorHandle,
  ChatComposerEditorProps
>(function ChatComposerEditor(
  {
    value,
    disabled,
    readOnly,
    autoFocus,
    focusTargetId,
    initialSelection,
    onChange,
    onSelectionChange,
    onFocus,
    onSendQueued,
    ariaLabel,
    maxHeight,
    fillHeight,
    portable,
    mentionOptions,
  },
  forwardedRef,
) {
  const mentionOptionsRef = React.useRef(mentionOptions);
  mentionOptionsRef.current = mentionOptions;
  const mentionProviderRef = React.useRef<{ dispose: () => void } | null>(null);
  React.useEffect(() => () => mentionProviderRef.current?.dispose(), []);
  const themeId = useDroneHubUiStore((state) => state.themeId);
  const monacoTheme = desktopMonacoTheme(themeId);
  const editorZoomLevel = useEditorZoomLevel();
  const editorRef = React.useRef<MonacoEditorInstance | null>(null);
  const contentSizeListenerRef = React.useRef<{ dispose: () => void } | null>(null);
  const fallbackRef = React.useRef<HTMLTextAreaElement | null>(null);
  const [editorHeight, setEditorHeight] = React.useState(0);
  const selectionRef = React.useRef(initialSelection);
  const focusWhenEditorMountsRef = React.useRef(Boolean(autoFocus));
  const onSendQueuedRef = React.useRef(onSendQueued);
  onSendQueuedRef.current = onSendQueued;
  const onFocusRef = React.useRef(onFocus);
  onFocusRef.current = onFocus;

  React.useEffect(
    () => () => {
      contentSizeListenerRef.current?.dispose();
      contentSizeListenerRef.current = null;
    },
    [],
  );

  const focusEditor = React.useCallback(() => {
    const editor = editorRef.current;
    if (editor) {
      focusWhenEditorMountsRef.current = false;
      editor.focus();
      return;
    }
    focusWhenEditorMountsRef.current = true;
    fallbackRef.current?.focus();
  }, []);

  const readSelection = React.useCallback((): ChatComposerSelection => {
    const editor = editorRef.current;
    const model = editor?.getModel();
    const selection = editor?.getSelection();
    if (model && selection) {
      const next = {
        start: model.getOffsetAt(selection.getStartPosition()),
        end: model.getOffsetAt(selection.getEndPosition()),
      };
      selectionRef.current = next;
      return next;
    }
    const textarea = fallbackRef.current;
    if (textarea) {
      const next = {
        start: textarea.selectionStart,
        end: textarea.selectionEnd,
      };
      selectionRef.current = next;
      return next;
    }
    const next = clampSelection(selectionRef.current, value);
    selectionRef.current = next;
    return next;
  }, [value]);

  const applySelection = React.useCallback(
    (next: ChatComposerSelection) => {
      const selection = clampSelection(next, value);
      selectionRef.current = selection;
      const editor = editorRef.current;
      const model = editor?.getModel();
      if (editor && model) {
        const start = model.getPositionAt(selection.start);
        const end = model.getPositionAt(selection.end);
        editor.setSelection({
          startLineNumber: start.lineNumber,
          startColumn: start.column,
          endLineNumber: end.lineNumber,
          endColumn: end.column,
        });
        editor.revealPositionInCenterIfOutsideViewport(end);
      }
      const textarea = fallbackRef.current;
      if (textarea) textarea.setSelectionRange(selection.start, selection.end);
      onSelectionChange(selection);
    },
    [onSelectionChange, value],
  );

  React.useImperativeHandle(
    forwardedRef,
    () => ({
      blur: () => {
        focusWhenEditorMountsRef.current = false;
        const editorNode = editorRef.current?.getDomNode();
        const root = editorNode?.getRootNode() as Document | ShadowRoot | undefined;
        const activeElement = root?.activeElement as HTMLElement | null;
        if (activeElement && editorNode?.contains(activeElement)) {
          activeElement.blur();
        }
        fallbackRef.current?.blur();
      },
      focus: focusEditor,
      getSelection: readSelection,
      setSelection: applySelection,
      applyCompanionEdit: (content: string) => {
        const editor = editorRef.current;
        const model = editor?.getModel();
        if (!editor || !model) return false;
        editor.pushUndoStop();
        editor.executeEdits('companion', [{ range: model.getFullModelRange(), text: content }]);
        editor.pushUndoStop();
        return true;
      },
    }),
    [applySelection, focusEditor, readSelection],
  );

  const onMount = React.useCallback<MonacoEditorMountHandler>(
    (editor, monaco) => {
      editorRef.current = editor;
      setEditorHeight(editor.getContentHeight());
      contentSizeListenerRef.current?.dispose();
      contentSizeListenerRef.current = editor.onDidContentSizeChange((event) => {
        if (event.contentHeightChanged) setEditorHeight(event.contentHeight);
      });
      const model = editor.getModel();
      model?.detectIndentation(true, 2);
      editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => {
        onSendQueuedRef.current();
      });
      editor.addCommand(monaco.KeyMod.WinCtrl | monaco.KeyCode.Enter, () => {
        onSendQueuedRef.current();
      });
      editor.onDidPaste(() => editor.getModel()?.detectIndentation(true, 2));
      // `@` offers who can be mentioned, as the text box's menu does. Providers are per language, so it answers only
      // for this editor's own text.
      mentionProviderRef.current?.dispose();
      mentionProviderRef.current = null;
      if (model && mentionOptionsRef.current) {
        mentionProviderRef.current = monaco.languages.registerCompletionItemProvider(model.getLanguageId(), {
          triggerCharacters: ['@'],
          provideCompletionItems: (asked: typeof model, position: any) => {
            const options = mentionOptionsRef.current;
            if (asked !== editor.getModel() || !options) return { suggestions: [] };
            const before = asked.getLineContent(position.lineNumber).slice(0, position.column - 1);
            const match = /(^|[\s(\[{"'])@([A-Za-z0-9_/-]*)$/.exec(before);
            if (!match) return { suggestions: [] };
            const query = match[2]!;
            const range = {
              startLineNumber: position.lineNumber,
              endLineNumber: position.lineNumber,
              startColumn: position.column - query.length - 1,
              endColumn: position.column,
            };
            return {
              // Asked again as the query grows: the options are filtered here, not by Monaco.
              incomplete: true,
              suggestions: options(query.toLowerCase()).map((option, index) => ({
                label: option.label,
                detail: option.detail ?? undefined,
                kind: monaco.languages.CompletionItemKind.User,
                insertText: `${option.insert} `,
                filterText: `@${query}`,
                sortText: String(index).padStart(3, '0'),
                range,
              })),
            };
          },
        });
      }
      editor.onDidChangeCursorSelection(() => onSelectionChange(readSelection()));
      editor.onDidFocusEditorText(() => onFocusRef.current?.());
      applySelection(selectionRef.current);
      if (focusWhenEditorMountsRef.current) editor.focus();
      focusWhenEditorMountsRef.current = false;
    },
    [applySelection, onSelectionChange, readSelection],
  );

  const options = React.useMemo<MonacoEditorProps['options']>(
    () => ({
      readOnly: disabled || readOnly,
      // Native EditContext belongs to the creating JS window; portable views
      // use Monaco's textarea input so it follows the editor's owner document.
      ...(portable ? { editContext: false } : {}),
      cursorBlinking: readOnly ? 'solid' : 'blink',
      ariaLabel,
      automaticLayout: true,
      // The @ suggestions show above the composer's frame, not cut off by a one-line editor.
      fixedOverflowWidgets: true,
      detectIndentation: true,
      insertSpaces: true,
      tabSize: 2,
      fontSize: editorZoomedPixels(12, editorZoomLevel),
      fontLigatures: true,
      lineHeight: editorZoomedPixels(20, editorZoomLevel),
      lineNumbers: 'on',
      lineNumbersMinChars: 3,
      minimap: { enabled: false },
      folding: false,
      glyphMargin: false,
      scrollBeyondLastLine: false,
      wordWrap: 'on',
      padding: { top: 10, bottom: 10 },
      overviewRulerLanes: 0,
      renderLineHighlight: 'line',
      scrollbar: DRONE_HUB_MONACO_SCROLLBAR_OPTIONS,
      suggest: { showWords: false },
      quickSuggestions: false,
      parameterHints: { enabled: false },
      contextmenu: true,
    }),
    [ariaLabel, disabled, editorZoomLevel, readOnly, portable],
  );

  const fallback = (
    <textarea
      ref={fallbackRef}
      data-chat-input-focus-id={focusTargetId || undefined}
      value={value}
      disabled={disabled}
      readOnly={readOnly}
      autoFocus={Boolean(autoFocus)}
      spellCheck={false}
      aria-label={ariaLabel}
      aria-keyshortcuts="Control+Enter Meta+Enter"
      onFocus={() => {
        focusWhenEditorMountsRef.current = true;
        onFocusRef.current?.();
      }}
      onBlur={() => {
        focusWhenEditorMountsRef.current = false;
      }}
      onChange={(event) => {
        const target = event.currentTarget;
        onChange(target.value);
        const selection = {
          start: target.selectionStart,
          end: target.selectionEnd,
        };
        selectionRef.current = selection;
        onSelectionChange(selection);
      }}
      onSelect={(event) => {
        const selection = {
          start: event.currentTarget.selectionStart,
          end: event.currentTarget.selectionEnd,
        };
        selectionRef.current = selection;
        onSelectionChange(selection);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Tab' && !event.ctrlKey && !event.metaKey && !event.altKey) {
          event.preventDefault();
          const target = event.currentTarget;
          const start = target.selectionStart;
          const end = target.selectionEnd;
          const spaces = '  ';
          const next = `${value.slice(0, start)}${spaces}${value.slice(end)}`;
          onChange(next);
          const selection = {
            start: start + spaces.length,
            end: start + spaces.length,
          };
          selectionRef.current = selection;
          onSelectionChange(selection);
          window.requestAnimationFrame(() => {
            target.setSelectionRange(selection.start, selection.end);
          });
          return;
        }
        if (isChatEditorQueueShortcut(event)) {
          event.preventDefault();
          onSendQueued();
        }
      }}
      data-editor-zoom-surface="chat-composer-editor"
      className="h-full w-full resize-none border-0 bg-[var(--chat-composer-editor-surface)] p-3 font-mono text-chat leading-5 text-[var(--chat-composer-fg)] caret-[var(--cursor)] outline-none"
      style={{
        fontSize: `${editorZoomedPixels(12, editorZoomLevel)}px`,
        lineHeight: `${editorZoomedPixels(20, editorZoomLevel)}px`,
      }}
    />
  );

  const editor = (
    <AppShortcutBoundary
      data-editor-zoom-surface="chat-composer-editor"
      data-chat-input-focus-id={focusTargetId || undefined}
      aria-keyshortcuts="Control+Enter Meta+Enter"
      tabIndex={focusTargetId ? -1 : undefined}
      onFocus={(event) => {
        if (event.target === event.currentTarget) focusEditor();
      }}
      className="relative w-full overflow-hidden bg-[var(--chat-composer-editor-surface)]"
      style={{
        height: fillHeight ? '100%' : editorHeight || CHAT_COMPOSER_EDITOR_MIN_HEIGHT,
        minHeight: CHAT_COMPOSER_EDITOR_MIN_HEIGHT,
        maxHeight: fillHeight ? 'none' : maxHeight ?? CHAT_COMPOSER_EDITOR_MAX_HEIGHT,
      }}
    >
      <MonacoEditorErrorBoundary fallback={fallback}>
        <React.Suspense fallback={fallback}>
          <MonacoEditor
            language="plaintext"
            value={value}
            loading={fallback}
            onChange={(next) => onChange(next ?? '')}
            beforeMount={defineDroneHubMonacoThemes}
            onMount={onMount}
            theme={monacoTheme.id}
            options={options}
          />
        </React.Suspense>
      </MonacoEditorErrorBoundary>
    </AppShortcutBoundary>
  );
  return portable ? <PortableEditorHost>{editor}</PortableEditorHost> : editor;
});
