export interface SlashCommand {
  name: string;
  usage: string;
  description: string;
  group: "频道" | "消息" | "用户" | "网络";
}

export const SLASH_COMMANDS: SlashCommand[] = [
  {
    name: "join",
    usage: "/join #channel",
    description: "加入一个 IRC 频道",
    group: "频道",
  },
  {
    name: "part",
    usage: "/part [#channel] [原因]",
    description: "离开当前频道",
    group: "频道",
  },
  {
    name: "me",
    usage: "/me 动作",
    description: "发送一条动作消息",
    group: "消息",
  },
  {
    name: "msg",
    usage: "/msg 昵称 消息",
    description: "向用户发送私信",
    group: "消息",
  },
  {
    name: "query",
    usage: "/query 昵称 [消息]",
    description: "打开与用户的私信",
    group: "消息",
  },
  {
    name: "notice",
    usage: "/notice 目标 消息",
    description: "发送 NOTICE 消息",
    group: "消息",
  },
  {
    name: "nick",
    usage: "/nick 新昵称",
    description: "修改当前昵称",
    group: "用户",
  },
  {
    name: "whois",
    usage: "/whois 昵称",
    description: "查看用户信息",
    group: "用户",
  },
  {
    name: "away",
    usage: "/away [原因]",
    description: "设置或取消离开状态",
    group: "用户",
  },
  {
    name: "topic",
    usage: "/topic [新主题]",
    description: "查看或修改频道主题",
    group: "频道",
  },
  {
    name: "mode",
    usage: "/mode [目标] 模式",
    description: "修改频道或用户模式",
    group: "频道",
  },
  {
    name: "kick",
    usage: "/kick 昵称 [原因]",
    description: "将用户踢出当前频道",
    group: "频道",
  },
  {
    name: "invite",
    usage: "/invite 昵称 [#channel]",
    description: "邀请用户加入频道",
    group: "频道",
  },
  {
    name: "raw",
    usage: "/raw 命令",
    description: "发送原始 IRC 命令",
    group: "网络",
  },
  {
    name: "quit",
    usage: "/quit [原因]",
    description: "断开当前网络",
    group: "网络",
  },
];

export type CommandAction =
  /** Send a raw IRC line as-is. */
  | { type: "raw"; line: string }
  | { type: "join"; channel: string }
  | { type: "action"; target: string; text: string }
  | { type: "message"; target: string; text: string }
  | { type: "query"; nick: string; text: string | null }
  | { type: "error"; message: string };

export interface CommandContext {
  /** Name of the active conversation (channel or DM peer). */
  target: string;
  kind: "channel" | "dm" | string;
}

const CHANNEL_PREFIX = /^[#&+!]/;

export function isChannelName(value: string): boolean {
  return CHANNEL_PREFIX.test(value);
}

function splitFirst(value: string): [string, string] {
  const trimmed = value.trim();
  const match = /^(\S+)\s*([\s\S]*)$/.exec(trimmed);
  return match ? [match[1], match[2]] : ["", ""];
}

/** Append a trailing parameter, prefixing ":" so spaces survive. */
function withTrailing(line: string, trailing: string): string {
  return trailing ? `${line} :${trailing}` : line;
}

function usageError(name: string): CommandAction {
  const command = SLASH_COMMANDS.find((entry) => entry.name === name);
  return {
    type: "error",
    message: command ? `用法：${command.usage}` : `/${name} 缺少参数`,
  };
}

/**
 * Translate a slash command typed in the composer into what should be sent.
 * Aliases like /msg and /raw never reach the server verbatim, and channel
 * commands default to the active channel when no channel is given.
 * Returns null when the text is not a slash command (or is an escaped "//").
 */
export function parseSlashCommand(
  input: string,
  context: CommandContext,
): CommandAction | null {
  const text = input.replace(/^\s+/, "");
  if (!text.startsWith("/") || text.startsWith("//")) return null;

  const [rawName, rest] = splitFirst(text.slice(1));
  const name = rawName.toLowerCase();
  const args = rest.trim();
  const inChannel = context.kind === "channel" && isChannelName(context.target);
  const currentChannel = inChannel ? context.target : null;

  switch (name) {
    case "":
      return { type: "error", message: "请输入命令名" };
    case "join":
    case "j": {
      if (!args) return usageError("join");
      const [channels, key] = splitFirst(args);
      if (key) return { type: "raw", line: `JOIN ${channels} ${key}` };
      return { type: "join", channel: channels };
    }
    case "part":
    case "leave": {
      const [first, remainder] = splitFirst(args);
      if (first && isChannelName(first)) {
        return { type: "raw", line: withTrailing(`PART ${first}`, remainder) };
      }
      if (!currentChannel) return { type: "error", message: "当前不在频道中，请指定 #频道" };
      return { type: "raw", line: withTrailing(`PART ${currentChannel}`, args) };
    }
    case "me":
      if (!args) return usageError("me");
      return { type: "action", target: context.target, text: args };
    case "msg":
    case "privmsg": {
      const [target, message] = splitFirst(args);
      if (!target || !message) return usageError("msg");
      return { type: "message", target, text: message };
    }
    case "query":
    case "q": {
      const [nick, message] = splitFirst(args);
      if (!nick) return usageError("query");
      if (isChannelName(nick)) return { type: "error", message: "/query 只能用于昵称" };
      return { type: "query", nick, text: message || null };
    }
    case "notice": {
      const [target, message] = splitFirst(args);
      if (!target || !message) return usageError("notice");
      return { type: "raw", line: `NOTICE ${target} :${message}` };
    }
    case "nick": {
      const [nick] = splitFirst(args);
      if (!nick) return usageError("nick");
      return { type: "raw", line: `NICK ${nick}` };
    }
    case "whois": {
      if (!args) {
        if (context.kind === "dm") return { type: "raw", line: `WHOIS ${context.target}` };
        return usageError("whois");
      }
      return { type: "raw", line: `WHOIS ${args}` };
    }
    case "topic": {
      const [first, remainder] = splitFirst(args);
      if (first && isChannelName(first)) {
        return { type: "raw", line: withTrailing(`TOPIC ${first}`, remainder) };
      }
      if (!currentChannel) return { type: "error", message: "当前不在频道中，请指定 #频道" };
      return { type: "raw", line: withTrailing(`TOPIC ${currentChannel}`, args) };
    }
    case "mode": {
      const [first] = splitFirst(args);
      // "/mode +o bob" or bare "/mode" applies to the active channel.
      if (!first || /^[+-]/.test(first)) {
        if (!currentChannel) return usageError("mode");
        return { type: "raw", line: `MODE ${currentChannel}${args ? ` ${args}` : ""}` };
      }
      return { type: "raw", line: `MODE ${args}` };
    }
    case "kick": {
      let [first, remainder] = splitFirst(args);
      let channel = currentChannel;
      if (first && isChannelName(first)) {
        channel = first;
        [first, remainder] = splitFirst(remainder);
      }
      if (!first) return usageError("kick");
      if (!channel) return { type: "error", message: "当前不在频道中，请指定 #频道" };
      return { type: "raw", line: withTrailing(`KICK ${channel} ${first}`, remainder) };
    }
    case "invite": {
      const [nick, remainder] = splitFirst(args);
      if (!nick) return usageError("invite");
      const [channelArg] = splitFirst(remainder);
      const channel = channelArg || currentChannel;
      if (!channel) return { type: "error", message: "当前不在频道中，请指定 #频道" };
      return { type: "raw", line: `INVITE ${nick} ${channel}` };
    }
    case "away":
      return { type: "raw", line: args ? `AWAY :${args}` : "AWAY" };
    case "back":
      return { type: "raw", line: "AWAY" };
    case "quit":
    case "disconnect":
      return { type: "raw", line: withTrailing("QUIT", args) };
    case "raw":
    case "quote":
      if (!args) return usageError("raw");
      return { type: "raw", line: args };
    default:
      // Unknown commands pass through as a raw line (e.g. /motd, /list).
      return { type: "raw", line: `${name.toUpperCase()}${args ? ` ${args}` : ""}` };
  }
}

export function filterSlashCommands(query: string): SlashCommand[] {
  const normalized = query.toLocaleLowerCase();
  if (!normalized) return SLASH_COMMANDS;
  return SLASH_COMMANDS.filter(
    (command) =>
      command.name.includes(normalized) ||
      command.usage.toLocaleLowerCase().includes(normalized) ||
      command.description.toLocaleLowerCase().includes(normalized),
  );
}

export const SEND_LANGUAGES = [
  { code: "en", label: "English" },
  { code: "zh-CN", label: "简体中文" },
  { code: "ja", label: "日本語" },
  { code: "ko", label: "한국어" },
  { code: "fr", label: "Français" },
  { code: "de", label: "Deutsch" },
] as const;

export type SendLanguage = (typeof SEND_LANGUAGES)[number]["code"];
