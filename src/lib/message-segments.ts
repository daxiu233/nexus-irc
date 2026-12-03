import type { Message, TranslationView } from "@/types/ipc";

interface SegmentInfo {
  id: string;
  index: number;
  count: number;
}

export function parseSegmentMsgid(value: string | null | undefined): SegmentInfo | null {
  const match = /^nexus-seg:([^:]+):(\d+):(\d+)$/.exec(value ?? "");
  if (!match) return null;
  const index = Number(match[2]);
  const count = Number(match[3]);
  if (!Number.isInteger(index) || !Number.isInteger(count) || count < 1) {
    return null;
  }
  return { id: match[1]!, index, count };
}

function mergeTranslation(run: Message[]): TranslationView | null {
  const translations = run.map((message) => message.translation);
  if (
    translations.length === run.length &&
    translations.every(
      (translation) =>
        translation?.status === "success" && Boolean(translation.content),
    )
  ) {
    const first = translations[0]!;
    return {
      ...first,
      content: translations.map((translation) => translation!.content ?? "").join(""),
    };
  }
  return translations.find(Boolean) ?? null;
}

export function mergeMessageSegments(messages: Message[]): Message[] {
  const merged: Message[] = [];
  let index = 0;

  while (index < messages.length) {
    const message = messages[index]!;
    const segment = parseSegmentMsgid(message.serverMsgid);
    if (!segment) {
      merged.push(message);
      index += 1;
      continue;
    }

    const run: Message[] = [message];
    let next = index + 1;
    while (next < messages.length) {
      const candidate = messages[next]!;
      const candidateSegment = parseSegmentMsgid(candidate.serverMsgid);
      if (!candidateSegment || candidateSegment.id !== segment.id) break;
      run.push(candidate);
      next += 1;
    }

    if (run.length === 1) {
      merged.push(message);
      index = next;
      continue;
    }

    run.sort(
      (first, second) =>
        (parseSegmentMsgid(first.serverMsgid)?.index ?? 0) -
        (parseSegmentMsgid(second.serverMsgid)?.index ?? 0),
    );
    merged.push({
      ...run[0]!,
      content: run.map((entry) => entry.content).join(""),
      translation: mergeTranslation(run),
    });
    index = next;
  }

  return merged;
}
