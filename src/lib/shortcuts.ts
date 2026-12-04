export type ShortcutAction =
  | "commandPalette"
  | "searchConversation"
  | "globalSearch"
  | "settings"
  | "newServer"
  | "toggleSidebar"
  | "toggleMembers";

export interface ShortcutEvent {
  key: string;
  /** Physical key (e.g. "KeyF"); used when Option/Alt alters `key` on macOS. */
  code?: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

export interface ShortcutDefinition {
  id: ShortcutAction;
  label: string;
  description: string;
  defaultBinding: string;
}

export const SHORTCUT_DEFINITIONS: ShortcutDefinition[] = [
  {
    id: "commandPalette",
    label: "命令面板",
    description: "搜索频道、私信、消息或执行命令",
    defaultBinding: "Mod+K",
  },
  {
    id: "searchConversation",
    label: "搜索当前频道",
    description: "只搜索当前会话的消息",
    defaultBinding: "Mod+F",
  },
  {
    id: "globalSearch",
    label: "全局消息搜索",
    description: "跨服务器、跨频道搜索历史消息",
    defaultBinding: "Mod+Shift+F",
  },
  {
    id: "settings",
    label: "打开设置",
    description: "显示或关闭设置面板",
    defaultBinding: "Mod+,",
  },
  {
    id: "newServer",
    label: "新建 IRC 网络",
    description: "打开添加网络引导",
    defaultBinding: "Mod+N",
  },
  {
    id: "toggleSidebar",
    label: "展开 / 缩略侧边栏",
    description: "在完整分组列表与单列图标条之间切换",
    defaultBinding: "Mod+B",
  },
  {
    id: "toggleMembers",
    label: "显示/隐藏成员面板",
    description: "切换右侧成员列表",
    defaultBinding: "Mod+Shift+M",
  },
];

export const DEFAULT_SHORTCUTS: Record<ShortcutAction, string> =
  Object.fromEntries(
    SHORTCUT_DEFINITIONS.map((definition) => [
      definition.id,
      definition.defaultBinding,
    ]),
  ) as Record<ShortcutAction, string>;

const MODIFIER_KEYS = new Set([
  "Meta",
  "Control",
  "Shift",
  "Alt",
  "CapsLock",
]);

export type ShortcutPlatform = "mac" | "other";

export function detectPlatform(): ShortcutPlatform {
  if (typeof navigator === "undefined") return "other";
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const platform = nav.userAgentData?.platform || nav.platform || nav.userAgent || "";
  return /mac|iphone|ipad|ipod/i.test(platform) ? "mac" : "other";
}

/**
 * The primary modifier ("Mod"): ⌘ on macOS, Ctrl elsewhere. On macOS Ctrl is
 * left alone because Ctrl+B/F/K etc. are Emacs-style text editing keys.
 */
export function hasModKey(
  event: Pick<ShortcutEvent, "metaKey" | "ctrlKey">,
  platform: ShortcutPlatform = detectPlatform(),
): boolean {
  return platform === "mac" ? event.metaKey && !event.ctrlKey : event.ctrlKey;
}

/**
 * The logical key for matching. With Alt/Option held macOS rewrites
 * `event.key` (Option+F → "ƒ"), so fall back to the physical `code`.
 */
function eventKey(event: ShortcutEvent): string {
  if (event.altKey && event.code) {
    const letter = /^Key([A-Z])$/.exec(event.code);
    if (letter) return letter[1];
    const digit = /^Digit([0-9])$/.exec(event.code);
    if (digit) return digit[1];
  }
  return normalizeKey(event.key);
}

function normalizeKey(key: string): string {
  if (key === " ") return "Space";
  if (key.length === 1) return key.toLocaleUpperCase();
  return key;
}

export function normalizeShortcut(
  event: ShortcutEvent,
  platform: ShortcutPlatform = detectPlatform(),
): string | null {
  if (MODIFIER_KEYS.has(event.key)) return null;
  const modifiers: string[] = [];
  if (hasModKey(event, platform)) modifiers.push("Mod");
  if (event.shiftKey) modifiers.push("Shift");
  if (event.altKey) modifiers.push("Alt");
  modifiers.push(eventKey(event));
  return modifiers.join("+");
}

export function formatShortcut(binding: string): string[] {
  return binding.split("+").map((part) => {
    switch (part) {
      case "Mod":
        return "⌘";
      case "Shift":
        return "⇧";
      case "Alt":
        return "⌥";
      case "Space":
        return "空格";
      case "Escape":
        return "Esc";
      case "ArrowUp":
        return "↑";
      case "ArrowDown":
        return "↓";
      case "ArrowLeft":
        return "←";
      case "ArrowRight":
        return "→";
      default:
        return part;
    }
  });
}

export function matchesShortcut(
  event: ShortcutEvent,
  binding: string,
  platform: ShortcutPlatform = detectPlatform(),
): boolean {
  const parts = binding.split("+");
  const key = parts.at(-1);
  if (!key) return false;
  const wantsMod = parts.includes("Mod");
  const wantsShift = parts.includes("Shift");
  const wantsAlt = parts.includes("Alt");
  const hasMod = hasModKey(event, platform);
  // On macOS a Ctrl-chord is never an app shortcut (it is text editing).
  if (platform === "mac" && event.ctrlKey) return false;

  return (
    hasMod === wantsMod &&
    event.shiftKey === wantsShift &&
    event.altKey === wantsAlt &&
    eventKey(event) === key
  );
}

export function hasPrimaryModifier(binding: string): boolean {
  return binding.split("+").includes("Mod");
}
