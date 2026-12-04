function uniqueCaseInsensitive(values: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (!trimmed) continue;
    const key = trimmed.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

export function hasWhitespace(value: string): boolean {
  return /\s/.test(value);
}

const ENCODING_LABELS = [
  "UTF-8",
  "ISO-8859-1",
  "Windows-1252",
  "GBK",
  "Shift_JIS",
  "EUC-KR",
  "Big5",
] as const;

export function normalizeEncoding(value: string): string {
  const key = value.trim().toLocaleLowerCase().replaceAll("_", "-");
  return (
    ENCODING_LABELS.find(
      (label) => label.toLocaleLowerCase().replaceAll("_", "-") === key,
    ) ?? "UTF-8"
  );
}

export function normalizeAutoJoinChannels(input: string): string[] {
  const channels = input
    .split(/[,\s]+/)
    .map((channel) => channel.trim())
    .filter(Boolean)
    .map((channel) => (/^[#&+!]/.test(channel) ? channel : `#${channel}`))
    .filter((channel) => channel.length > 1);
  return uniqueCaseInsensitive(channels);
}

export function alternateNicksFor(input: string, nick: string): string[] {
  const trimmedNick = nick.trim();
  const parsed = uniqueCaseInsensitive(input.split(/[,\s]+/)).filter(
    (value) => value.toLocaleLowerCase() !== trimmedNick.toLocaleLowerCase(),
  );
  if (parsed.length > 0) return parsed;
  if (!trimmedNick) return [];
  return [`${trimmedNick}_`, `${trimmedNick}__`];
}
