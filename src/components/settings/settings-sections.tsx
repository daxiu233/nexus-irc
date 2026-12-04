import { save } from "@tauri-apps/plugin-dialog";
import { requestWorkspaceReload } from "@/services/settings-sync";
import { useMemo, useRef, useState } from "react";
import {
  BookOpen,
  Database,
  Download,
  HardDrive,
  Plus,
  RefreshCw,
  RotateCcw,
  Shield,
  Trash2,
  Upload,
  Wifi,
  WifiOff,
} from "lucide-react";
import {
  SettingsGroup,
  SettingsHint,
  SettingsPageHeader,
  SettingsRow,
  SettingsSegmented,
  SettingsSelect,
} from "@/components/settings/settings-controls";
import { Switch } from "@/components/ui/switch";
import { ProxySettings } from "@/components/settings/proxy-settings";
import { SendRateSettings } from "@/components/settings/send-rate-settings";
import { ShortcutSettings } from "@/components/settings/shortcut-settings";
import {
  exportWorkspaceFile,
  importWorkspace,
  isDesktopRuntime,
} from "@/services/api";
import { displayModeLabel, languageLabel } from "@/lib/provider";
import { useAppStore } from "@/stores/app-store";
import { useChatStore, serverInitials } from "@/stores/chat-store";
import type {
  ConnectionState,
  DisplayMode,
  ServerConfig,
  Theme,
} from "@/types/ipc";

const DISPLAY_MODE_OPTIONS: { value: DisplayMode; label: string }[] = [
  { value: "original", label: "原文" },
  { value: "bilingual", label: "双语" },
  { value: "translated", label: "译文" },
  { value: "hover", label: "悬停" },
];

const TARGET_LANGUAGES = [
  { value: "zh-CN", label: "简体中文" },
  { value: "zh-TW", label: "繁體中文" },
  { value: "en", label: "English" },
  { value: "ja", label: "日本語" },
  { value: "ko", label: "한국어" },
  { value: "fr", label: "Français" },
  { value: "de", label: "Deutsch" },
];

function authLabel(method: ServerConfig["authMethod"]): string {
  switch (method) {
    case "sasl_plain":
      return "SASL PLAIN";
    case "sasl_external":
      return "SASL EXTERNAL";
    case "nick_serv":
      return "NickServ";
    case "server_pass":
      return "服务器密码";
    default:
      return "无认证";
  }
}

function connectionLabel(state: ConnectionState): string {
  switch (state) {
    case "connected":
      return "已连接";
    case "connecting":
      return "正在连接";
    case "authenticating":
      return "正在认证";
    case "reconnecting":
      return "正在重连";
    case "error":
      return "连接错误";
    default:
      return "已断开";
  }
}

export function GeneralSettings() {
  const sendOnEnter = useAppStore((state) => state.sendOnEnter);
  const setSendOnEnter = useAppStore((state) => state.setSendOnEnter);
  const showSystemMessages = useAppStore((state) => state.showSystemMessages);
  const setShowSystemMessages = useAppStore((state) => state.setShowSystemMessages);
  const defaultDisplayMode = useAppStore((state) => state.defaultDisplayMode);
  const setDefaultDisplayMode = useAppStore((state) => state.setDefaultDisplayMode);
  const openOnboarding = useAppStore((state) => state.openOnboarding);

  return (
    <div>
      <SettingsPageHeader
        title="通用"
        description="控制消息发送、系统事件显示与新频道默认行为。"
      />

      <SettingsGroup title="界面">
        <SettingsRow
          label="界面语言"
          description="当前版本仅提供简体中文，更多语言将在后续版本加入。"
          control={
            <span className="text-[11px] text-[var(--text-secondary)]">简体中文</span>
          }
        />
        <SettingsRow
          label="按 Enter 发送消息"
          description="关闭后使用 ⌘Enter 发送，Enter 仅换行。"
          control={
            <Switch
              checked={sendOnEnter}
              onCheckedChange={setSendOnEnter}
              label="按 Enter 发送消息"
            />
          }
        />
        <SettingsRow
          label="显示系统消息"
          description="JOIN、PART、QUIT、MODE 等事件默认折叠为一行，关闭后完全隐藏。"
          control={
            <Switch
              checked={showSystemMessages}
              onCheckedChange={setShowSystemMessages}
              label="显示系统消息"
            />
          }
        />
      </SettingsGroup>

      <SettingsGroup title="新频道默认值">
        <SettingsRow
          label="消息显示模式"
          description="新加入频道时使用的初始显示模式；每个频道之后可以单独修改。"
          control={
            <SettingsSelect
              value={defaultDisplayMode}
              onChange={setDefaultDisplayMode}
              options={DISPLAY_MODE_OPTIONS}
              label="默认消息显示模式"
            />
          }
        />
        <SettingsRow
          label="首次启动引导"
          description="重新查看网络、昵称、认证和翻译设置流程。"
          control={
            <button
              type="button"
              className="ui-text-button h-6 px-2 text-[10.5px]"
              onClick={() => openOnboarding(0)}
            >
              打开引导
            </button>
          }
        />
      </SettingsGroup>

      <SettingsHint>
        所有偏好会立即保存。布局宽度、折叠状态和主题同时保存在本机，重启后保留。
      </SettingsHint>
    </div>
  );
}

export function AppearanceSettings() {
  const theme = useAppStore((state) => state.theme);
  const setTheme = useAppStore((state) => state.setTheme);
  const density = useAppStore((state) => state.density);
  const setDensity = useAppStore((state) => state.setDensity);
  const memberPanelVisible = useAppStore((state) => state.memberPanelVisible);
  const setMemberPanelVisible = useAppStore((state) => state.setMemberPanelVisible);
  const channelSidebarVisible = useAppStore((state) => state.channelSidebarVisible);
  const setChannelSidebarVisible = useAppStore((state) => state.setChannelSidebarVisible);
  const setChannelWidth = useAppStore((state) => state.setChannelWidth);
  const setMemberWidth = useAppStore((state) => state.setMemberWidth);
  const pushToast = useAppStore((state) => state.pushToast);

  const resetLayout = () => {
    setChannelWidth(252);
    setMemberWidth(220);
    setChannelSidebarVisible(true);
    setMemberPanelVisible(true);
    pushToast("布局已恢复默认", "success");
  };

  return (
    <div>
      <SettingsPageHeader
        title="外观"
        description="主题、密度与面板布局。跟随系统时会使用 macOS 的浅色/深色外观。"
      />

      <SettingsGroup title="主题">
        <SettingsRow
          label="外观模式"
          description="跟随系统外观；切换后立即应用到整个窗口。"
          control={
            <SettingsSegmented<Theme>
              value={theme}
              onChange={setTheme}
              options={[
                { value: "light", label: "浅色" },
                { value: "dark", label: "深色" },
                { value: "system", label: "系统" },
              ]}
              label="外观模式"
            />
          }
        />
        <SettingsRow
          label="消息密度"
          description="紧凑模式减少消息间距，适合高分辨率屏幕和长时间阅读。"
          control={
            <SettingsSegmented
              value={density}
              onChange={setDensity}
              options={[
                { value: "compact", label: "紧凑" },
                { value: "comfortable", label: "舒适" },
              ]}
              label="消息密度"
            />
          }
        />
      </SettingsGroup>

      <SettingsGroup title="布局">
        <SettingsRow
          label="展开侧边栏"
          description="关闭后缩略为 Chrome 风格单列图标条，也可点击左上角按钮或按 ⌘B / ⌘\ 切换。"
          control={
            <Switch
              checked={channelSidebarVisible}
              onCheckedChange={setChannelSidebarVisible}
              label="展开侧边栏"
            />
          }
        />
        <SettingsRow
          label="显示成员面板"
          description="成员面板按权限分组，也可以拖动边缘调整宽度。"
          control={
            <Switch
              checked={memberPanelVisible}
              onCheckedChange={setMemberPanelVisible}
              label="显示成员面板"
            />
          }
        />
        <SettingsRow
          label="恢复默认布局"
          description="频道栏 252px、成员栏 220px，两个面板均显示。"
          control={
            <button
              type="button"
              className="ui-text-button h-6 px-2 text-[10.5px]"
              onClick={resetLayout}
            >
              <RotateCcw className="h-3 w-3" />
              恢复默认
            </button>
          }
        />
      </SettingsGroup>
    </div>
  );
}

export function NetworksSettings() {
  const servers = useChatStore((state) => state.servers);
  const activeServerId = useChatStore((state) => state.activeServerId);
  const selectServer = useChatStore((state) => state.selectServer);
  const connectServer = useChatStore((state) => state.connectServer);
  const disconnectServer = useChatStore((state) => state.disconnectServer);
  const deleteServer = useChatStore((state) => state.deleteServer);
  const openOnboarding = useAppStore((state) => state.openOnboarding);

  return (
    <div>
      <div className="mb-5 flex items-start justify-between gap-6">
        <SettingsPageHeader
          title="IRC 网络"
          description="管理服务器连接、TLS、昵称与认证方式。凭据保存在系统钥匙串。"
        />
        <button
          type="button"
          className="ui-text-button mt-1"
          data-variant="primary"
          onClick={() => openOnboarding(0)}
        >
          <Plus className="h-3.5 w-3.5" />
          添加网络
        </button>
      </div>

      <SettingsGroup title="已配置网络">
        {servers.length === 0 ? (
          <div className="px-4 py-10 text-center text-[11.5px] text-[var(--text-tertiary)]">
            尚未配置 IRC 网络。
          </div>
        ) : (
          servers.map((server) => {
            const connected = server.status.state === "connected";
            return (
              <div key={server.config.id} className="settings-row items-start">
                <span
                  className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-hover)] text-[10px] font-bold text-[var(--text-secondary)]"
                  aria-hidden="true"
                >
                  {serverInitials(server.config.name).toLocaleUpperCase()}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      className="text-[12px] font-semibold text-[var(--text-primary)] hover:underline"
                      onClick={() => void selectServer(server.config.id)}
                    >
                      {server.config.name}
                    </button>
                    {server.config.id === activeServerId ? (
                      <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[8.5px] font-semibold text-[var(--accent)]">
                        当前
                      </span>
                    ) : null}
                    <span className="inline-flex items-center gap-1 text-[9.5px] text-[var(--text-tertiary)]">
                      <span
                        className="h-1.5 w-1.5 rounded-full"
                        style={{
                          background: connected
                            ? "var(--green-bright)"
                            : server.status.state === "error"
                              ? "var(--red-bright)"
                              : "var(--orange-bright)",
                        }}
                      />
                      {connectionLabel(server.status.state)}
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[9.5px] text-[var(--text-tertiary)]">
                    <span className="font-mono">
                      {server.config.host}:{server.config.port}
                    </span>
                    <span>{server.config.tls ? "TLS" : "明文"}</span>
                    <span>昵称 {server.config.nick}</span>
                    <span>{authLabel(server.config.authMethod)}</span>
                    <span>编码 {server.config.encoding}</span>
                    {server.config.autoJoinChannels.length > 0 ? (
                      <span>
                        {server.config.autoJoinChannels.length} 个自动加入频道
                      </span>
                    ) : null}
                    {server.config.autoConnect ? <span>自动连接</span> : null}
                  </div>
                  {server.status.message ? (
                    <div className="mt-1 break-words text-[9.5px] text-[var(--orange)]">
                      {server.status.message}
                    </div>
                  ) : null}
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    className="ui-text-button h-6 px-2 text-[10px]"
                    onClick={() => {
                      if (connected) void disconnectServer(server.config.id);
                      else void connectServer(server.config.id);
                    }}
                  >
                    {connected ? (
                      <WifiOff className="h-3 w-3" />
                    ) : (
                      <Wifi className="h-3 w-3" />
                    )}
                    {connected ? "断开" : "连接"}
                  </button>
                  <button
                    type="button"
                    className="ui-text-button h-6 px-2 text-[10px] text-[var(--red)]"
                    aria-label={`删除 ${server.config.name}`}
                    onClick={() => void deleteServer(server.config.id)}
                  >
                    <Trash2 className="h-3 w-3" />
                    删除
                  </button>
                </div>
              </div>
            );
          })
        )}
      </SettingsGroup>

      <SettingsGroup title="连接诊断">
        <SettingsRow
          label="TLS 与认证"
          description="连接状态、证书校验结果和 SASL 能力由后端上报；错误信息会显示在频道标题栏。"
          control={<span className="text-[10px] text-[var(--text-tertiary)]">IRCv3</span>}
        />
        <SettingsRow
          label="自动重连"
          description="网络抖动时按指数退避重连；重连期间发送消息可能失败。"
          control={<span className="text-[10px] text-[var(--text-tertiary)]">已启用</span>}
        />
      </SettingsGroup>

      <SendRateSettings />

      <ProxySettings />
    </div>
  );
}

export function TranslationSettings() {
  const conversations = useChatStore((state) => state.conversations);
  const activeConversationId = useChatStore((state) => state.activeConversationId);
  const providers = useChatStore((state) => state.providers);
  const updateConversationSettings = useChatStore(
    (state) => state.updateConversationSettings,
  );
  const selectConversation = useChatStore((state) => state.selectConversation);
  const activeConversation = conversations.find(
    (conversation) => conversation.id === activeConversationId,
  );
  const channels = conversations.filter((conversation) => conversation.kind === "channel");

  const providerOptions = [
    { value: "", label: "跟随默认服务" },
    ...providers.map((provider) => ({ value: provider.id, label: provider.name })),
  ];

  return (
    <div>
      <SettingsPageHeader
        title="翻译"
        description="每个频道可以独立设置目标语言、显示模式和服务商。原文始终保留，翻译失败不会影响 IRC 收发。"
      />

      {activeConversation ? (
        <SettingsGroup title={`当前频道 · ${activeConversation.name}`}>
          <SettingsRow
            label="自动翻译"
            description="对收到的外语消息异步翻译；关闭后仍可手动翻译单条消息。"
            control={
              <Switch
                checked={activeConversation.translationEnabled}
                onCheckedChange={(enabled) =>
                  updateConversationSettings(activeConversation.id, {
                    translationEnabled: enabled,
                  })
                }
                label="自动翻译"
              />
            }
          />
          <SettingsRow
            label="目标语言"
            description="收到的消息会翻译为这个语言。"
            control={
              <SettingsSelect
                value={activeConversation.targetLang ?? "zh-CN"}
                onChange={(targetLang) =>
                  updateConversationSettings(activeConversation.id, { targetLang })
                }
                options={TARGET_LANGUAGES}
                label="翻译目标语言"
              />
            }
          />
          <SettingsRow
            label="显示模式"
            description={`当前：${displayModeLabel(activeConversation.displayMode)}`}
            control={
              <SettingsSelect
                value={activeConversation.displayMode}
                onChange={(displayMode) =>
                  updateConversationSettings(activeConversation.id, { displayMode })
                }
                options={DISPLAY_MODE_OPTIONS}
                label="消息显示模式"
              />
            }
          />
          <SettingsRow
            label="翻译服务"
            description="频道级服务商覆盖默认服务。"
            control={
              <SettingsSelect
                value={activeConversation.providerId ?? ""}
                onChange={(providerId) =>
                  updateConversationSettings(activeConversation.id, {
                    providerId: providerId || null,
                  })
                }
                options={providerOptions}
                label="频道翻译服务"
              />
            }
          />
          <SettingsRow
            label="上下文翻译"
            description="把相邻消息作为上下文发送给支持该能力的服务商。"
            control={
              <Switch
                checked={activeConversation.contextEnabled}
                onCheckedChange={(contextEnabled) =>
                  updateConversationSettings(activeConversation.id, { contextEnabled })
                }
                label="上下文翻译"
              />
            }
          />
        </SettingsGroup>
      ) : (
        <SettingsGroup>
          <div className="px-4 py-10 text-center text-[11.5px] text-[var(--text-tertiary)]">
            选择一个频道后可配置翻译。
          </div>
        </SettingsGroup>
      )}

      <SettingsGroup
        title="频道覆盖"
        description="快速查看和切换每个频道的自动翻译状态。"
      >
        {channels.length === 0 ? (
          <div className="px-4 py-8 text-center text-[11px] text-[var(--text-tertiary)]">
            尚无频道
          </div>
        ) : (
          channels.map((conversation) => (
            <div key={conversation.id} className="settings-row">
              <button
                type="button"
                className="min-w-0 flex-1 text-left"
                onClick={() => void selectConversation(conversation.id)}
              >
                <div className="truncate text-[11.5px] font-medium text-[var(--text-primary)]">
                  {conversation.name}
                </div>
                <div className="mt-0.5 text-[9.5px] text-[var(--text-tertiary)]">
                  {languageLabel(conversation.targetLang)} ·{" "}
                  {displayModeLabel(conversation.displayMode)}
                </div>
              </button>
              <Switch
                checked={conversation.translationEnabled}
                onCheckedChange={(enabled) =>
                  updateConversationSettings(conversation.id, {
                    translationEnabled: enabled,
                  })
                }
                label={`${conversation.name} 自动翻译`}
              />
            </div>
          ))
        )}
      </SettingsGroup>
    </div>
  );
}

export function NotificationsSettings() {
  const notificationsEnabled = useAppStore((state) => state.notificationsEnabled);
  const setNotificationsEnabled = useAppStore((state) => state.setNotificationsEnabled);
  const notifyMentions = useAppStore((state) => state.notifyMentions);
  const setNotifyMentions = useAppStore((state) => state.setNotifyMentions);
  const notifyDirectMessages = useAppStore((state) => state.notifyDirectMessages);
  const setNotifyDirectMessages = useAppStore(
    (state) => state.setNotifyDirectMessages,
  );
  const notifyKeywords = useAppStore((state) => state.notifyKeywords);
  const setNotifyKeywords = useAppStore((state) => state.setNotifyKeywords);

  return (
    <div>
      <SettingsPageHeader
        title="通知"
        description="决定哪些消息会触发系统通知。应用内提示不受此设置影响。"
      />

      <SettingsGroup title="系统通知">
        <SettingsRow
          label="启用系统通知"
          description="Nexus 窗口不在前台时，通过 macOS 通知中心提醒。"
          control={
            <Switch
              checked={notificationsEnabled}
              onCheckedChange={setNotificationsEnabled}
              label="启用系统通知"
            />
          }
        />
        <SettingsRow
          label="提及我的消息"
          description="消息中包含 @昵称 或当前昵称时提醒。"
          control={
            <Switch
              checked={notifyMentions}
              onCheckedChange={setNotifyMentions}
              label="提及通知"
              disabled={!notificationsEnabled}
            />
          }
        />
        <SettingsRow
          label="私信"
          description="收到新的私信时提醒。"
          control={
            <Switch
              checked={notifyDirectMessages}
              onCheckedChange={setNotifyDirectMessages}
              label="私信通知"
              disabled={!notificationsEnabled}
            />
          }
        />
        <SettingsRow
          label="关键词"
          description="命中自定义关键词时提醒；关键词管理将在后续版本加入。"
          control={
            <Switch
              checked={notifyKeywords}
              onCheckedChange={setNotifyKeywords}
              label="关键词通知"
              disabled={!notificationsEnabled}
            />
          }
        />
      </SettingsGroup>

      <SettingsHint>
        系统通知权限由 macOS 控制。首次触发通知时，系统会请求授权；拒绝后需要在系统设置中手动开启。
      </SettingsHint>
    </div>
  );
}

export function PrivacySettings() {
  const allowCloudTranslation = useAppStore((state) => state.allowCloudTranslation);
  const setAllowCloudTranslation = useAppStore(
    (state) => state.setAllowCloudTranslation,
  );
  const diagnosticLogs = useAppStore((state) => state.diagnosticLogs);
  const setDiagnosticLogs = useAppStore((state) => state.setDiagnosticLogs);
  const redactSecrets = useAppStore((state) => state.redactSecrets);
  const setRedactSecrets = useAppStore((state) => state.setRedactSecrets);

  return (
    <div>
      <SettingsPageHeader
        title="隐私"
        description="控制翻译数据流向、诊断日志与敏感信息处理。Nexus 不需要账号，也不会上传完整消息历史。"
      />

      <SettingsGroup title="数据与翻译">
        <SettingsRow
          label="允许云端翻译"
          description="关闭后仅允许本地服务商（如 Ollama）；云端服务商会被禁用。"
          control={
            <Switch
              checked={allowCloudTranslation}
              onCheckedChange={setAllowCloudTranslation}
              label="允许云端翻译"
            />
          }
        />
        <SettingsRow
          label="诊断日志"
          description="记录连接、重连和翻译队列诊断信息，便于排查问题。"
          control={
            <Switch
              checked={diagnosticLogs}
              onCheckedChange={setDiagnosticLogs}
              label="诊断日志"
            />
          }
        />
        <SettingsRow
          label="日志脱敏"
          description="自动隐藏密码、接口密钥、认证请求头和 SASL 负载。建议保持开启。"
          control={
            <Switch
              checked={redactSecrets}
              onCheckedChange={setRedactSecrets}
              label="日志脱敏"
            />
          }
        />
      </SettingsGroup>

      <SettingsGroup title="数据保留">
        <SettingsRow
          label="消息历史"
          description="保存在本地 SQLite；默认不自动删除。后续版本将提供按网络或频道清理。"
          control={<span className="text-[10px] text-[var(--text-tertiary)]">本地</span>}
        />
        <SettingsRow
          label="云端请求内容"
          description="翻译只发送需要翻译的文本及必要上下文，不发送昵称、主机名或凭据。"
          control={<Shield className="h-3.5 w-3.5 text-[var(--green)]" />}
        />
      </SettingsGroup>
    </div>
  );
}

export function DataSettings() {
  const pushToast = useAppStore((state) => state.pushToast);
  const setChannelWidth = useAppStore((state) => state.setChannelWidth);
  const setMemberWidth = useAppStore((state) => state.setMemberWidth);
  const setChannelSidebarVisible = useAppStore((state) => state.setChannelSidebarVisible);
  const setMemberPanelVisible = useAppStore((state) => state.setMemberPanelVisible);
  const messagesByConversation = useChatStore((state) => state.messagesByConversation);
  const conversations = useChatStore((state) => state.conversations);
  const servers = useChatStore((state) => state.servers);
  const importRef = useRef<HTMLInputElement>(null);
  const [importing, setImporting] = useState(false);

  const storageSize = useMemo(() => {
    const messageCount = Object.values(messagesByConversation).reduce(
      (sum, messages) => sum + messages.length,
      0,
    );
    const bytes = new Blob([JSON.stringify(messagesByConversation)]).size;
    return { messageCount, bytes };
  }, [messagesByConversation]);

  const exportWorkspace = async () => {
    const app = useAppStore.getState();
    const data = {
      format: "nexus-irc-workspace",
      version: 1,
      exportedAt: new Date().toISOString(),
      servers: servers.map((server) => server.config),
      conversations,
      preferences: {
        theme: app.theme,
        density: app.density,
        defaultDisplayMode: app.defaultDisplayMode,
        sendOnEnter: app.sendOnEnter,
        showSystemMessages: app.showSystemMessages,
        memberPanelVisible: app.memberPanelVisible,
        channelSidebarVisible: app.channelSidebarVisible,
      },
    };
    const json = JSON.stringify(data, null, 2);
    const filename = `nexus-irc-workspace-${new Date().toISOString().slice(0, 10)}.json`;

    if (isDesktopRuntime()) {
      try {
        const selected = await save({
          title: "导出工作区配置",
          defaultPath: filename,
          filters: [{ name: "JSON", extensions: ["json"] }],
        });
        if (!selected) return;
        await exportWorkspaceFile(selected, json);
        pushToast("工作区配置已导出", "success");
      } catch (error) {
        pushToast(error instanceof Error ? error.message : String(error), "error");
      }
      return;
    }

    const blob = new Blob([json], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    pushToast("工作区配置已导出", "success");
  };

  const clearLayoutCache = () => {
    try {
      window.localStorage.removeItem(["nexus", "layout", "v1"].join("."));
    } catch {
      // Ignore private mode failures.
    }
    setChannelWidth(252);
    setMemberWidth(220);
    setChannelSidebarVisible(true);
    setMemberPanelVisible(true);
    pushToast("本地布局缓存已清理", "success");
  };

  const importWorkspaceFile = async (file: File) => {
    setImporting(true);
    try {
      const payload = await file.text();
      const summary = await importWorkspace(payload);
      pushToast(
        `已导入 ${summary.servers} 个网络、${summary.conversations} 个会话`,
        "success",
      );
      await useChatStore.getState().reload();
      requestWorkspaceReload();
    } catch (error) {
      pushToast(
        error instanceof Error ? error.message : String(error),
        "error",
      );
    } finally {
      setImporting(false);
      if (importRef.current) importRef.current.value = "";
    }
  };

  return (
    <div>
      <SettingsPageHeader
        title="数据"
        description="本地历史、工作区导出与缓存管理。真实数据库操作由 Tauri 后端负责。"
      />

      <SettingsGroup title="本地存储">
        <SettingsRow
          label="消息数据库"
          description="SQLite 本地数据库，只保存当前设备上的 IRC 历史。"
          control={
            <span className="inline-flex items-center gap-1 text-[10px] text-[var(--text-tertiary)]">
              <Database className="h-3 w-3" />
              本地
            </span>
          }
        />
        <SettingsRow
          label="当前工作区"
          description={`${servers.length} 个网络 · ${conversations.length} 个会话 · ${storageSize.messageCount} 条消息`}
          control={
            <span className="font-mono text-[10px] text-[var(--text-tertiary)]">
              {(storageSize.bytes / 1024).toFixed(1)} KB
            </span>
          }
        />
        <SettingsRow
          label="导出工作区"
          description="导出网络配置、频道设置和界面偏好为 JSON，不包含消息历史或凭据。"
          control={
            <button
              type="button"
              className="ui-text-button h-6 px-2 text-[10.5px]"
              onClick={exportWorkspace}
            >
              <Download className="h-3 w-3" />
              导出
            </button>
          }
        />
        <SettingsRow
          label="导入工作区"
          description="导入网络和频道配置，不包含凭据或消息；界面偏好保留本机。"
          control={
            <>
              <input
                ref={importRef}
                type="file"
                accept="application/json,.json"
                className="hidden"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) void importWorkspaceFile(file);
                }}
              />
              <button
                type="button"
                className="ui-text-button h-6 px-2 text-[10.5px]"
                disabled={importing}
                onClick={() => importRef.current?.click()}
              >
                <Upload className="h-3 w-3" />
                {importing ? "导入中…" : "导入"}
              </button>
            </>
          }
        />
      </SettingsGroup>

      <SettingsGroup title="缓存">
        <SettingsRow
          label="本地布局缓存"
          description="侧边栏宽度、折叠状态与部分界面偏好保存在 localStorage。"
          control={
            <button
              type="button"
              className="ui-text-button h-6 px-2 text-[10.5px]"
              onClick={clearLayoutCache}
            >
              <Trash2 className="h-3 w-3" />
              清理
            </button>
          }
        />
        <SettingsRow
          label="数据目录"
          description="应用数据目录由 Tauri 管理；凭据存储在 macOS 系统钥匙串。"
          control={
            <span className="inline-flex items-center gap-1 text-[10px] text-[var(--text-tertiary)]">
              <HardDrive className="h-3 w-3" />
              App Support
            </span>
          }
        />
      </SettingsGroup>
    </div>
  );
}

export function ShortcutsSettings() {
  return <ShortcutSettings />;
}

export function AboutSettings() {
  const pushToast = useAppStore((state) => state.pushToast);

  return (
    <div>
      <SettingsPageHeader title="关于" description="Nexus IRC · 现代 IRC 客户端" />

      <div className="mb-5 flex items-center gap-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-5 py-5">
        <span className="grid h-14 w-14 place-items-center rounded-[16px] border border-[var(--border)] bg-[var(--bg-hover)] text-[15px] font-bold tracking-[-0.04em] text-[var(--accent)]">
          N
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-[16px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
            Nexus IRC
          </div>
          <div className="mt-0.5 text-[10.5px] text-[var(--text-tertiary)]">
            版本 0.1.0 · 开发预览
          </div>
          <div className="mt-1 text-[10.5px] leading-4 text-[var(--text-secondary)]">
            现代 IRC，智能翻译，开放设计。macOS 优先，免费开源。
          </div>
        </div>
        <button
          type="button"
          className="ui-text-button h-6 px-2 text-[10.5px]"
          onClick={() => pushToast("当前已是开发预览版本")}
        >
          <RefreshCw className="h-3 w-3" />
          检查更新
        </button>
      </div>

      <SettingsGroup title="构建">
        <SettingsRow
          label="技术栈"
          description="Tauri 2 · Rust · React 19 · TypeScript · SQLite"
          control={<span className="font-mono text-[9.5px] text-[var(--text-tertiary)]">开发预览</span>}
        />
        <SettingsRow
          label="许可证"
          description="计划采用 MIT OR Apache-2.0 双许可证。"
          control={<span className="text-[10px] text-[var(--text-tertiary)]">开源</span>}
        />
        <SettingsRow
          label="文档"
          description="产品规格、界面与体验规范、架构文档位于仓库 docs/ 目录。"
          control={
            <span className="inline-flex items-center gap-1 text-[10px] text-[var(--text-tertiary)]">
              <BookOpen className="h-3 w-3" />
              docs
            </span>
          }
        />
      </SettingsGroup>

      <SettingsHint>
        Nexus IRC 不要求注册账号。IRC 连接、翻译服务商与本地历史均由你控制。
      </SettingsHint>
    </div>
  );
}
