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
    name: "topic",
    usage: "/topic [新主题]",
    description: "查看或修改频道主题",
    group: "频道",
  },
  {
    name: "mode",
    usage: "/mode 目标 模式",
    description: "修改频道或用户模式",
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
