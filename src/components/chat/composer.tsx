import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
} from "react";
import {
  AlertCircle,
  CornerDownLeft,
  Languages,
  Loader2,
  RefreshCw,
  Send,
  Sparkles,
  X,
} from "lucide-react";
import { SEND_LANGUAGES, filterSlashCommands, type SendLanguage } from "@/lib/commands";
import {
  completeChannel,
  completeNickname,
  getNextHistoryEntry,
  getPreviousHistoryEntry,
  getSlashCommandQuery,
  isImeComposing,
  needsDraftTranslation,
  shouldSendOnEnter,
} from "@/lib/composer";
import { errorMessage } from "@/lib/errors";
import { languageLabel } from "@/lib/provider";
import * as api from "@/services/api";
import { useAppStore } from "@/stores/app-store";
import { useChatStore } from "@/stores/chat-store";
import { useComposerStore } from "@/stores/composer-store";
import type { Conversation, TranslationResult } from "@/types/ipc";

const EMPTY_MEMBERS: never[] = [];
const EMPTY_HISTORY: string[] = [];

interface ComposerProps {
  conversation: Conversation;
}

function detectSendLanguage(conversation: Conversation): SendLanguage {
  if (conversation.targetLang === "zh-CN") return "en";
  if (conversation.targetLang === "en") return "zh-CN";
  return "en";
}

export function Composer({ conversation }: ComposerProps) {
  const sendMessage = useChatStore((state) => state.sendMessage);
  const members = useChatStore(
    (state) => state.membersByConversation[conversation.id] ?? EMPTY_MEMBERS,
  );
  const conversations = useChatStore((state) => state.conversations);
  const providers = useChatStore((state) => state.providers);
  const pushToast = useAppStore((state) => state.pushToast);
  const sendOnEnter = useAppStore((state) => state.sendOnEnter);
  const insertion = useAppStore((state) => state.composerInsertion);
  const clearComposerInsertion = useAppStore((state) => state.clearComposerInsertion);

  const [text, setText] = useState(
    () => useComposerStore.getState().drafts[conversation.id] ?? "",
  );
  const [caret, setCaret] = useState(0);
  const history = useComposerStore(
    (state) => state.history[conversation.id] ?? EMPTY_HISTORY,
  );
  const pushHistory = useComposerStore((state) => state.pushHistory);
  const setDraft = useComposerStore((state) => state.setDraft);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [historyDraft, setHistoryDraft] = useState("");
  const [commandIndex, setCommandIndex] = useState(0);
  const [targetLang, setTargetLang] = useState<SendLanguage>(() =>
    detectSendLanguage(conversation),
  );
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [preview, setPreview] = useState<TranslationResult | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [translatedText, setTranslatedText] = useState("");
  const [previewSource, setPreviewSource] = useState("");
  const [sending, setSending] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const composingRef = useRef(false);
  const pendingCaretRef = useRef<number | null>(null);
  const insertionIdRef = useRef<number | null>(null);
  // Monotonic id of the latest translation preview request. Results from an
  // older request (re-translate clicked twice, language switched, preview
  // closed, composer unmounted) are dropped instead of overwriting state.
  const previewRequestRef = useRef(0);

  useEffect(
    () => () => {
      previewRequestRef.current += 1;
    },
    [],
  );

  const slashQuery = getSlashCommandQuery(text, caret);
  const commandMatches = useMemo(
    () => (slashQuery === null ? [] : filterSlashCommands(slashQuery)),
    [slashQuery],
  );
  const showCommands = slashQuery !== null && commandMatches.length > 0 && !previewOpen;
  const defaultProvider = providers.find((provider) => provider.isDefault && provider.enabled);
  const channelCandidates = conversations.filter(
    (entry) => entry.serverId === conversation.serverId && entry.kind === "channel",
  );

  const resizeTextarea = useCallback(() => {
    const element = textareaRef.current;
    if (!element) return;
    element.style.height = "0px";
    const next = Math.min(178, Math.max(36, element.scrollHeight));
    element.style.height = `${next}px`;
  }, []);

  useEffect(() => {
    resizeTextarea();
  }, [resizeTextarea, text]);

  // Persist the draft per conversation so switching channels never loses it.
  const storedDraft = useComposerStore((state) => state.drafts[conversation.id] ?? "");
  const syncedDraftRef = useRef(text);
  useEffect(() => {
    syncedDraftRef.current = text;
    setDraft(conversation.id, text);
  }, [conversation.id, setDraft, text]);

  // Follow drafts changed outside this composer, e.g. a send that started in
  // a temporary DM clearing the draft after the real DM replaced it.
  useEffect(() => {
    if (storedDraft === syncedDraftRef.current) return;
    // This conversation was replaced (its draft moved to the real DM); this
    // composer is about to unmount, so do not mirror the now-empty slot.
    if (useComposerStore.getState().aliases[conversation.id]) return;
    syncedDraftRef.current = storedDraft;
    setText(storedDraft);
  }, [conversation.id, storedDraft]);

  useEffect(() => {
    if (pendingCaretRef.current === null) return;
    const nextCaret = pendingCaretRef.current;
    pendingCaretRef.current = null;
    const element = textareaRef.current;
    if (!element) return;
    element.focus();
    element.setSelectionRange(nextCaret, nextCaret);
    setCaret(nextCaret);
  }, [text]);

  useEffect(() => {
    setCommandIndex(0);
  }, [slashQuery]);

  useEffect(() => {
    if (!insertion || insertion.id === insertionIdRef.current) return;
    // Only consume quotes addressed to this conversation, and consume them
    // exactly once so a remounted composer never re-inserts a stale quote.
    if (insertion.conversationId !== conversation.id) return;
    insertionIdRef.current = insertion.id;
    clearComposerInsertion(insertion.id);
    setText((current) => {
      const base = current.trimEnd();
      const quote = `> ${insertion.text}\n`;
      return base ? `${base}\n${quote}` : quote;
    });
    // Not cancelled on cleanup: clearing the insertion re-runs this effect.
    window.requestAnimationFrame(() => {
      const element = textareaRef.current;
      if (!element) return;
      element.focus();
      element.setSelectionRange(element.value.length, element.value.length);
    });
  }, [clearComposerInsertion, conversation.id, insertion]);

  const closePreview = useCallback(() => {
    previewRequestRef.current += 1;
    setPreviewOpen(false);
    setPreview(null);
    setPreviewError(null);
    setPreviewLoading(false);
  }, []);

  const requestPreview = useCallback(async () => {
    const source = text.trim();
    if (!source) return;
    if (source.startsWith("/")) {
      pushToast("斜杠命令不需要翻译预览", "default");
      return;
    }

    const requestId = ++previewRequestRef.current;
    setPreviewSource(source);
    setPreviewOpen(true);
    setPreviewLoading(true);
    setPreviewError(null);
    setPreview(null);
    setTranslatedText("");

    try {
      const result = await api.translateDraft({
        text: source,
        sourceLang: null,
        targetLang,
        providerId: defaultProvider?.id ?? null,
      });
      if (requestId !== previewRequestRef.current) return;
      setPreview(result);
      setTranslatedText(result.text);
    } catch (error) {
      if (requestId !== previewRequestRef.current) return;
      setPreviewError(errorMessage(error));
    } finally {
      if (requestId === previewRequestRef.current) setPreviewLoading(false);
    }
  }, [defaultProvider?.id, pushToast, targetLang, text]);

  const rememberSent = useCallback(
    (value: string) => {
      pushHistory(conversation.id, value);
      setHistoryIndex(-1);
      setHistoryDraft("");
    },
    [conversation.id, pushHistory],
  );

  const finishSend = useCallback(
    (value: string) => {
      rememberSent(value);
      // Clear the stored draft directly: a command like /query may already
      // have switched conversations and unmounted this composer.
      setDraft(conversation.id, "");
      setText("");
      setCaret(0);
      closePreview();
      window.requestAnimationFrame(() => textareaRef.current?.focus());
    },
    [closePreview, conversation.id, rememberSent, setDraft],
  );

  const sendValue = useCallback(
    async (value: string) => {
      const trimmed = value.trim();
      if (!trimmed || sending) return false;
      setSending(true);
      try {
        const sent = await sendMessage(trimmed);
        if (sent) finishSend(trimmed);
        return sent;
      } finally {
        setSending(false);
      }
    },
    [finishSend, sendMessage, sending],
  );

  const submit = useCallback(async () => {
    const trimmed = text.trim();
    if (!trimmed || sending) return;

    if (needsDraftTranslation(trimmed, targetLang) && !previewOpen) {
      await requestPreview();
      return;
    }

    await sendValue(trimmed);
  }, [previewOpen, requestPreview, sendValue, sending, targetLang, text]);

  const sendTranslated = useCallback(async () => {
    const value = translatedText.trim();
    if (!value) return;
    await sendValue(value);
  }, [sendValue, translatedText]);

  const sendOriginal = useCallback(async () => {
    await sendValue(previewSource || text);
  }, [previewSource, sendValue, text]);

  const applyCommand = useCallback(
    (index: number) => {
      const command = commandMatches[index] ?? commandMatches[0];
      if (!command) return;
      const next = `/${command.name} `;
      setText(next);
      pendingCaretRef.current = next.length;
      setCaret(next.length);
      setCommandIndex(0);
    },
    [commandMatches],
  );

  /** Completes the nick/channel before the caret; false when nothing to complete. */
  const completeToken = useCallback((): boolean => {
    const element = textareaRef.current;
    if (!element) return false;
    // Only complete a collapsed caret sitting right after a word.
    if ((element.selectionEnd ?? 0) !== (element.selectionStart ?? 0)) return false;
    const position = element.selectionStart ?? text.length;
    const before = text.slice(0, position);
    const channelToken = /(^|\s)(#[\w[\]\\`^{}|.-]*)$/.exec(before);

    const result = channelToken
      ? completeChannel(text, position, channelCandidates)
      : completeNickname(text, position, members);

    if (!result.completed) return false;
    setText(result.text);
    pendingCaretRef.current = result.caret;
    setCaret(result.caret);
    return true;
  }, [channelCandidates, members, text]);

  const recallHistory = useCallback(
    (direction: "up" | "down") => {
      if (direction === "up") {
        if (history.length === 0) return;
        const entry = getPreviousHistoryEntry(history, historyIndex, text);
        if (!entry) return;
        if (historyIndex < 0) setHistoryDraft(text);
        setText(entry.value);
        setHistoryIndex(entry.index);
        const length = entry.value.length;
        pendingCaretRef.current = length;
        setCaret(length);
        return;
      }

      if (historyIndex < 0) return;
      const entry = getNextHistoryEntry(history, historyIndex, historyDraft);
      if (!entry) return;
      setText(entry.value);
      setHistoryIndex(entry.index);
      const length = entry.value.length;
      pendingCaretRef.current = length;
      setCaret(length);
    },
    [history, historyDraft, historyIndex, text],
  );

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // While an IME is composing, Enter/Esc/Tab/arrows belong to the IME.
    if (isImeComposing(event, composingRef.current)) return;

    if (event.key === "Escape") {
      if (previewOpen) {
        event.stopPropagation();
        closePreview();
        return;
      }
      if (showCommands) {
        event.stopPropagation();
        setText("");
        return;
      }
    }

    // Tab completes a slash command or a nick/channel only when there is
    // something to complete; otherwise (and always for Shift+Tab or with
    // modifiers) it moves focus like any other field, so keyboard users can
    // leave the composer.
    if (
      event.key === "Tab" &&
      !event.shiftKey &&
      !event.altKey &&
      !event.metaKey &&
      !event.ctrlKey
    ) {
      if (showCommands) {
        event.preventDefault();
        applyCommand(commandIndex);
        return;
      }
      if (completeToken()) event.preventDefault();
      return;
    }

    if (showCommands && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      const direction = event.key === "ArrowDown" ? 1 : -1;
      setCommandIndex((current) => {
        const count = commandMatches.length;
        if (count === 0) return 0;
        return (current + direction + count) % count;
      });
      return;
    }

    if (!showCommands && !previewOpen && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      const atBoundary =
        event.key === "ArrowUp"
          ? text === "" || historyIndex >= 0
          : historyIndex >= 0;
      if (atBoundary) {
        event.preventDefault();
        recallHistory(event.key === "ArrowUp" ? "up" : "down");
        return;
      }
    }

    const commandEnter =
      event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.shiftKey;
    const sendEnter = shouldSendOnEnter({
      key: event.key,
      shiftKey: event.shiftKey,
      isComposing: composingRef.current,
      nativeIsComposing: event.nativeEvent.isComposing,
      keyCode: event.keyCode,
      sendOnEnter,
    });

    if (event.key === "Enter" && !event.shiftKey && !event.metaKey && !event.ctrlKey) {
      if (showCommands) {
        event.preventDefault();
        applyCommand(commandIndex);
        return;
      }
      // Plain Enter sends the translation only when "Enter sends" is on;
      // otherwise ⌘/Ctrl+Enter (handled below) is the only send chord.
      if (previewOpen && sendOnEnter) {
        event.preventDefault();
        void sendTranslated();
        return;
      }
    }

    if (commandEnter || sendEnter) {
      event.preventDefault();
      if (previewOpen) void sendTranslated();
      else void submit();
    }
  };

  const handleChange = (value: string) => {
    setText(value);
    setCaret(textareaRef.current?.selectionStart ?? value.length);
    if (previewOpen) closePreview();
  };

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const hasImage = Array.from(event.clipboardData.items).some((item) =>
      item.type.startsWith("image/"),
    );
    if (hasImage) {
      event.preventDefault();
      pushToast("IRC 不支持直接粘贴图片；可以改为发送图片链接");
    }
  };

  const byteLength = new TextEncoder().encode(text).length;
  const sourceLanguage =
    preview?.detectedSourceLang ?? (/[\u3400-\u9fff]/.test(previewSource) ? "zh" : "en");

  return (
    <div className="composer-shell relative">
      {showCommands ? (
        <div
          className="composer-hints"
          role="listbox"
          aria-label="IRC 命令提示"
        >
          <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-3 py-1.5">
            <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--text-tertiary)]">
              IRC 命令
            </span>
            <span className="text-[11px] text-[var(--text-quaternary)]">
              ↑↓ 选择 · Tab 补全
            </span>
          </div>
          <div className="scroll-thin max-h-[236px] overflow-y-auto p-1">
            {commandMatches.map((command, index) => (
              <button
                type="button"
                key={command.name}
                role="option"
                aria-selected={index === commandIndex}
                className="flex w-full items-center gap-3 rounded-md px-2.5 py-1.5 text-left"
                data-active={index === commandIndex}
                onMouseDown={(event) => {
                  event.preventDefault();
                  applyCommand(index);
                }}
                onMouseEnter={() => setCommandIndex(index)}
              >
                <span className="w-[150px] shrink-0 truncate font-mono text-[12.5px] text-[var(--text-primary)]">
                  {command.usage}
                </span>
                <span className="min-w-0 flex-1 truncate text-[12px] text-[var(--text-tertiary)]">
                  {command.description}
                </span>
                <span className="shrink-0 text-[10.5px] text-[var(--text-quaternary)]">
                  {command.group}
                </span>
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {previewOpen ? (
        <div className="composer-preview">
          <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] px-3 py-2">
            <span className="grid h-5 w-5 place-items-center rounded bg-[var(--accent-soft)] text-[var(--accent)]">
              <Languages className="h-3 w-3" />
            </span>
            <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
              发送前翻译
            </span>
            <span className="text-[11px] text-[var(--text-tertiary)]">
              {languageLabel(sourceLanguage)} → {languageLabel(targetLang)}
            </span>
            {preview?.providerName ? (
              <span className="rounded bg-[var(--bg-hover)] px-1.5 py-0.5 text-[10.5px] text-[var(--text-tertiary)]">
                {preview.providerName}
              </span>
            ) : null}
            {preview?.latencyMs != null ? (
              <span className="text-[10.5px] tabular-nums text-[var(--text-quaternary)]">
                {preview.latencyMs} ms
              </span>
            ) : null}
            <button
              type="button"
              className="ui-icon-button ml-auto h-6 w-6"
              aria-label="关闭翻译预览"
              onClick={closePreview}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="px-3 pb-2 pt-2.5">
            <div className="mb-1 text-[10.5px] font-semibold uppercase tracking-[0.06em] text-[var(--text-tertiary)]">
              原文
            </div>
            <div className="max-h-28 overflow-y-auto whitespace-pre-wrap rounded-md bg-[var(--bg-hover)] px-2.5 py-1.5 text-[13px] leading-[1.55] text-[var(--text-secondary)]">
              {previewSource}
            </div>

            <div className="mb-1 mt-2.5 flex items-center gap-2">
              <span className="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-[var(--text-tertiary)]">
                {languageLabel(targetLang)}
              </span>
              <span className="text-[10.5px] text-[var(--text-quaternary)]">可编辑后发送</span>
            </div>

            {previewLoading ? (
              <div className="flex h-[72px] items-center gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 text-[13px] text-[var(--text-tertiary)]">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                正在生成翻译预览…
              </div>
            ) : previewError ? (
              <div className="flex min-h-[72px] items-start gap-2 rounded-md border border-[var(--red)]/25 bg-[var(--bg-message-mention)] px-3 py-2 text-[12.5px] text-[var(--red)]">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="font-medium">无法生成翻译预览</div>
                  <div className="mt-0.5 break-words text-[12px] opacity-80">
                    {previewError}
                  </div>
                </div>
              </div>
            ) : (
              <textarea
                value={translatedText}
                onChange={(event) => setTranslatedText(event.target.value)}
                className="min-h-[72px] w-full resize-none rounded-md border border-[var(--border)] bg-[var(--bg-input)] px-3 py-2.5 text-[15px] leading-[1.55] text-[var(--text-primary)] focus:border-[var(--accent-border)] focus:shadow-[var(--focus-ring)]"
                aria-label="可编辑的译文"
                rows={2}
                onKeyDown={(event) => {
                  if (isImeComposing(event)) return;
                  const modEnter =
                    event.key === "Enter" &&
                    (event.metaKey || event.ctrlKey) &&
                    !event.shiftKey;
                  const enter = shouldSendOnEnter({
                    key: event.key,
                    shiftKey: event.shiftKey,
                    isComposing: false,
                    nativeIsComposing: event.nativeEvent.isComposing,
                    keyCode: event.keyCode,
                    sendOnEnter,
                  });
                  if (modEnter || enter) {
                    event.preventDefault();
                    void sendTranslated();
                  }
                }}
              />
            )}
          </div>

          <div className="flex items-center gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-hover)] px-3 py-2">
            <button
              type="button"
              className="ui-text-button h-7 px-2.5 text-[12px]"
              onClick={() => void sendOriginal()}
              disabled={sending}
            >
              发送原文
            </button>
            <button
              type="button"
              className="ui-text-button h-7 px-2.5 text-[12px]"
              onClick={() => void requestPreview()}
              disabled={previewLoading || sending}
            >
              <RefreshCw className="h-3 w-3" />
              重新翻译
            </button>
            <span className="ml-auto text-[10.5px] text-[var(--text-quaternary)]">
              {sendOnEnter ? "Enter" : "⌘Enter"} 发送译文 · Shift+Enter 换行
            </span>
            <button
              type="button"
              className="ui-text-button h-7 px-2.5 text-[12px]"
              data-variant="primary"
              onClick={() => void sendTranslated()}
              disabled={previewLoading || sending || !translatedText.trim()}
            >
              {sending ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Send className="h-3 w-3" />
              )}
              发送译文
            </button>
          </div>
        </div>
      ) : null}

      <div className="composer-box">
        <textarea
          ref={textareaRef}
          className="composer-textarea"
          value={text}
          rows={1}
          placeholder={`发送消息到 ${conversation.name}…`}
          aria-label={`发送消息到 ${conversation.name}`}
          spellCheck={false}
          onChange={(event) => handleChange(event.target.value)}
          onSelect={(event) =>
            setCaret((event.target as HTMLTextAreaElement).selectionStart ?? 0)
          }
          onClick={(event) =>
            setCaret((event.target as HTMLTextAreaElement).selectionStart ?? 0)
          }
          onKeyDown={handleKeyDown}
          onCompositionStart={() => {
            composingRef.current = true;
          }}
          onCompositionEnd={() => {
            composingRef.current = false;
          }}
          onPaste={handlePaste}
        />

        <div className="composer-toolbar">
          <label className="composer-lang-select" title="发送语言">
            <Languages className="h-3 w-3 shrink-0" />
            <select
              value={targetLang}
              onChange={(event) => {
                setTargetLang(event.target.value as SendLanguage);
                if (previewOpen) closePreview();
              }}
              aria-label="发送语言"
            >
              {SEND_LANGUAGES.map((language) => (
                <option key={language.code} value={language.code}>
                  {language.label}
                </option>
              ))}
            </select>
          </label>

          <button
            type="button"
            className="composer-tool"
            data-active={previewOpen}
            onClick={() => (previewOpen ? closePreview() : void requestPreview())}
            disabled={!text.trim() || sending}
            title="生成发送前翻译预览"
          >
            <Sparkles className="h-3 w-3" />
            翻译预览
          </button>

          <button
            type="button"
            className="composer-tool font-mono"
            onClick={() => {
              const element = textareaRef.current;
              const position = element?.selectionStart ?? text.length;
              if (text.startsWith("/")) {
                element?.focus();
                return;
              }
              const next = `${text.slice(0, position)}/${text.slice(position)}`;
              setText(next);
              const nextCaret = position + 1;
              setCaret(nextCaret);
              pendingCaretRef.current = nextCaret;
            }}
            title="输入 IRC 命令"
          >
            /
          </button>

          {byteLength > 380 ? (
            <span
              className={
                byteLength > 480
                  ? "text-[10.5px] tabular-nums text-[var(--red)]"
                  : "text-[10.5px] tabular-nums text-[var(--text-tertiary)]"
              }
              title="IRC 单条消息通常限制为 512 字节"
            >
              {byteLength}/512
            </span>
          ) : null}

          <div className="ml-auto flex items-center gap-2">
            <span className="hidden items-center gap-1 text-[10.5px] text-[var(--text-quaternary)] sm:flex">
              <CornerDownLeft className="h-2.5 w-2.5" />
              {sendOnEnter ? "Enter 发送" : "⌘Enter 发送"} · Shift+Enter 换行
            </span>
            <button
              type="button"
              className="composer-send"
              aria-label={previewOpen ? "发送译文" : "发送消息"}
              onClick={() => (previewOpen ? void sendTranslated() : void submit())}
              disabled={!text.trim() || sending}
            >
              {sending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Send className="h-3.5 w-3.5" />
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
