/** RFC 1459 case folding, which IRC servers use for nick/channel keys. */
export function ircLower(value: string): string {
  return value.toLowerCase().replace(/[[\]\\~]/g, (char) =>
    char === "[" ? "{" : char === "]" ? "}" : char === "\\" ? "|" : "^",
  );
}

/** Characters allowed in an IRC nickname (RFC 2812 plus common extensions). */
const NICK_CHAR = /[A-Za-z0-9_\-[\]\\`^{}|]/;

function isNickChar(char: string | undefined): boolean {
  return char !== undefined && NICK_CHAR.test(char);
}

/**
 * Whether `content` mentions `nick` as a whole word: the match must not be
 * preceded or followed by another nickname character. "thanks bob." and
 * "bob's" mention bob; "kebob" and "bobby" do not. Case-insensitive using
 * IRC case folding. Shared by unread counts, notifications and highlights.
 */
export function isMentioned(content: string, nick: string): boolean {
  if (!nick || !content) return false;
  const haystack = ircLower(content);
  const needle = ircLower(nick);
  let index = haystack.indexOf(needle);
  while (index !== -1) {
    const before = haystack[index - 1];
    const after = haystack[index + needle.length];
    if (!isNickChar(before) && !isNickChar(after)) return true;
    index = haystack.indexOf(needle, index + 1);
  }
  return false;
}

export type MemberRole = "op" | "voice" | "member";

/**
 * Channel role from a member's status prefix (ISUPPORT PREFIX). Owner (~),
 * admin (&), op (@) and half-op (%) count as operators; + is voice.
 * Voice is a speaking privilege, not account authentication.
 */
export function memberRole(prefix: string): MemberRole {
  if (/[~&@%]/.test(prefix)) return "op";
  if (prefix.includes("+")) return "voice";
  return "member";
}
