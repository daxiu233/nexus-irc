/** Raw mIRC palette 0-15 (used for backgrounds and explicit fg/bg pairs). */
const BASE_PALETTE = [
  "#ffffff", "#000000", "#00007f", "#009300", "#ff0000", "#7f0000", "#9c009c", "#fc7f00",
  "#ffff00", "#00fc00", "#009393", "#00ffff", "#0000fc", "#ff00ff", "#7f7f7f", "#d2d2d2",
];

/** Extended mIRC palette 16-98 (https://modern.ircdocs.horse/formatting.html). */
const EXTENDED_PALETTE = [
  "470000", "472100", "474700", "324700", "004700", "00472c", "004747", "002747", "000047", "2e0047", "470047", "47002a",
  "740000", "743a00", "747400", "517400", "007400", "007449", "007474", "004074", "000074", "4b0074", "740074", "740045",
  "b50000", "b56300", "b5b500", "7db500", "00b500", "00b571", "00b5b5", "0063b5", "0000b5", "7500b5", "b500b5", "b5006b",
  "ff0000", "ff8c00", "ffff00", "b2ff00", "00ff00", "00ffa0", "00ffff", "008cff", "0000ff", "a500ff", "ff00ff", "ff0098",
  "ff5959", "ffb459", "ffff71", "cfff60", "6fff6f", "65ffc9", "6dffff", "59b4ff", "5959ff", "c459ff", "ff66ff", "ff59bc",
  "ff9c9c", "ffd39c", "ffff9c", "e2ff9c", "9cff9c", "9cffdb", "9cffff", "9cd3ff", "9c9cff", "dc9cff", "ff9cff", "ff94d3",
  "000000", "131313", "282828", "363636", "4d4d4d", "656565", "818181", "9f9f9f", "bcbcbc", "e2e2e2", "ffffff",
].map((hex) => `#${hex}`);

/**
 * CSS colour for mIRC colour code `code`. Codes 0-15 used as a foreground
 * on the theme background resolve to theme variables tuned for contrast
 * (`--irc-cN`); with an explicit background the raw palette keeps the pair
 * the sender chose. 99 (and anything unknown) means "default".
 */
export function ircColor(code: number, themed: boolean): string | null {
  if (!Number.isInteger(code) || code < 0 || code > 98) return null;
  if (code < 16) return themed ? `var(--irc-c${code})` : BASE_PALETTE[code]!;
  return EXTENDED_PALETTE[code - 16] ?? null;
}
