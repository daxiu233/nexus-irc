import type { CSSProperties } from "react";
import { ircLower } from "@/lib/irc";

/**
 * Nick colour palette as [light theme, dark theme] pairs. Every colour was
 * chosen to reach >= 4.6:1 contrast on the app's message and sidebar
 * surfaces in its theme, so coloured nicks stay readable.
 */
export const NICK_PALETTE: ReadonlyArray<readonly [string, string]> = [
  ["#c23d29", "#e3705f"],
  ["#9c5e21", "#dd8c3c"],
  ["#766b19", "#ddca3c"],
  ["#5d7619", "#b2dd3c"],
  ["#3d7a1a", "#77dd3c"],
  ["#1b7e1b", "#3cdd3c"],
  ["#1a7a3f", "#3cdd7a"],
  ["#1a7a64", "#3cddb7"],
  ["#1c7582", "#3cc7dd"],
  ["#266eb5", "#4d96e0"],
  ["#2d40d2", "#818de9"],
  ["#592dd2", "#9d81e9"],
  ["#962dd2", "#bd74e7"],
  ["#b927b9", "#e25ae2"],
  ["#c22987", "#e363b2"],
  ["#ca2b50", "#e56c88"],
];

/** Strip channel status prefixes so "@bob" and "bob" share a colour. */
function normalizeNick(nick: string): string {
  return ircLower(nick.replace(/^[~&@%+]+/, ""));
}

/** FNV-1a: stable across sessions, platforms and JS engines. */
function fnv1a(value: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

export function nickColorIndex(nick: string): number {
  return fnv1a(normalizeNick(nick)) % NICK_PALETTE.length;
}

export function nickColors(nick: string): { light: string; dark: string } {
  const [light, dark] = NICK_PALETTE[nickColorIndex(nick)];
  return { light, dark };
}

/** Inline style exposing the nick colour pair to the `.nick-color` CSS class. */
export function nickColorStyle(nick: string): CSSProperties {
  const { light, dark } = nickColors(nick);
  return { "--nick-light": light, "--nick-dark": dark } as CSSProperties;
}

/** Up to two initials, skipping status prefixes and leading symbols like _ ^ -. */
export function nickInitials(nick: string): string {
  const cleaned = nick.replace(/^[^\p{L}\p{N}]+/u, "");
  return (cleaned || nick).slice(0, 2).toLocaleUpperCase();
}
