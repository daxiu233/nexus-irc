import type { Member } from "@/types/ipc";

export interface ImeKeyEvent {
  isComposing?: boolean;
  keyCode?: number;
  nativeEvent?: { isComposing?: boolean };
}

/**
 * True while an input method (e.g. Chinese/Japanese IME) is composing text.
 * Enter/Esc/Tab/arrow keys then belong to the IME (committing, cancelling or
 * picking a candidate) and must not trigger app behaviour. Safari/WebKit
 * reports the commit keydown with keyCode 229 after compositionend fires.
 */
export function isImeComposing(event: ImeKeyEvent, composingFlag = false): boolean {
  return (
    composingFlag ||
    event.isComposing === true ||
    event.nativeEvent?.isComposing === true ||
    event.keyCode === 229
  );
}

export function shouldSendOnEnter(options: {
  key: string;
  shiftKey: boolean;
  isComposing: boolean;
  nativeIsComposing?: boolean;
  keyCode?: number;
  sendOnEnter?: boolean;
}): boolean {
  if (options.key !== "Enter" || options.shiftKey || !(options.sendOnEnter ?? true)) {
    return false;
  }
  if (options.isComposing || options.nativeIsComposing || options.keyCode === 229) {
    return false;
  }
  return true;
}

export interface CompletionResult {
  text: string;
  caret: number;
  completed: boolean;
}

export function completeNickname(
  text: string,
  caret: number,
  members: Pick<Member, "nick">[],
): CompletionResult {
  const beforeCaret = text.slice(0, caret);
  const match = /(^|\s)(@?)([\w[\]\\`^{}|-]*)$/.exec(beforeCaret);
  const partial = match?.[3] ?? "";
  if (!match || !partial) {
    return { text, caret, completed: false };
  }

  const lowerPartial = partial.toLocaleLowerCase();
  const candidates = members
    .map((member) => member.nick)
    .filter((nick) => nick.toLocaleLowerCase().startsWith(lowerPartial))
    .sort((first, second) => first.localeCompare(second, "en", { sensitivity: "base" }));

  if (candidates.length === 0) {
    return { text, caret, completed: false };
  }

  const prefix = match[2];
  const replacement = `${prefix}${candidates[0]}`;
  const start = caret - partial.length - prefix.length;
  const nextText = `${text.slice(0, start)}${replacement}${text.slice(caret)}`;
  const nextCaret = start + replacement.length;
  return { text: nextText, caret: nextCaret, completed: true };
}

export function getPreviousHistoryEntry(
  history: string[],
  currentIndex: number,
  draft: string,
): { value: string; index: number; draft: string } | null {
  if (history.length === 0) return null;
  const nextIndex = Math.min(history.length - 1, currentIndex < 0 ? 0 : currentIndex + 1);
  return {
    value: history[history.length - 1 - nextIndex] ?? "",
    index: nextIndex,
    draft: currentIndex < 0 ? draft : draft,
  };
}

export function getNextHistoryEntry(
  history: string[],
  currentIndex: number,
  draft: string,
): { value: string; index: number } | null {
  if (history.length === 0 || currentIndex < 0) return null;
  const nextIndex = currentIndex - 1;
  return {
    value: nextIndex < 0 ? draft : (history[history.length - 1 - nextIndex] ?? ""),
    index: nextIndex,
  };
}

export function getSlashCommandQuery(text: string, caret: number): string | null {
  if (caret !== text.length) return null;
  if (!text.startsWith("/") || text.includes("\n")) return null;
  if (/\s/.test(text)) return null;
  return text.slice(1);
}

export function completeChannel(
  text: string,
  caret: number,
  channels: Pick<{ name: string }, "name">[],
): CompletionResult {
  const beforeCaret = text.slice(0, caret);
  const match = /(^|\s)(#[\w[\]\\`^{}|.-]*)$/.exec(beforeCaret);
  const partial = match?.[2] ?? "";
  if (!match || partial.length < 1) {
    return { text, caret, completed: false };
  }

  const lowerPartial = partial.toLocaleLowerCase();
  const candidates = channels
    .map((channel) => channel.name)
    .filter((name) => name.toLocaleLowerCase().startsWith(lowerPartial))
    .sort((first, second) => first.localeCompare(second, "en", { sensitivity: "base" }));

  if (candidates.length === 0) {
    return { text, caret, completed: false };
  }

  const start = caret - partial.length;
  const nextText = `${text.slice(0, start)}${candidates[0]}${text.slice(caret)}`;
  return {
    text: nextText,
    caret: start + candidates[0].length,
    completed: true,
  };
}

export function needsDraftTranslation(text: string, targetLang: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.startsWith("/")) return false;

  const hasCjk = /[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(trimmed);
  const hasLatin = /[a-z]/i.test(trimmed);

  if (targetLang === "en") return hasCjk;
  if (targetLang === "zh-CN") return !hasCjk && hasLatin;
  if (targetLang === "ja") return !/[\u3040-\u30ff]/.test(trimmed) && hasLatin;
  if (targetLang === "ko") return !/[\uac00-\ud7af]/.test(trimmed) && hasLatin;
  return false;
}
