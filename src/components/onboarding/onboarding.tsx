import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Globe,
  KeyRound,
  Languages,
  Loader2,
  Lock,
  MessageSquare,
  Server,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { errorMessage } from "@/lib/errors";
import { languageLabel, providerKindLabel } from "@/lib/provider";
import * as api from "@/services/api";
import { useAppStore } from "@/stores/app-store";
import { useChatStore } from "@/stores/chat-store";
import type { ServerConfig, ServerView } from "@/types/ipc";
import { useFocusTrap } from "@/hooks/use-focus-trap";

type PresetId = "libera" | "oftc" | "custom";
type AuthChoice = "sasl_plain" | "nick_serv" | "none";

const PRESETS: {
  id: PresetId;
  name: string;
  host: string;
  port: number;
  description: string;
  recommended?: boolean;
}[] = [
  {
    id: "libera",
    name: "Libera.Chat",
    host: "irc.libera.chat",
    port: 6697,
    description: "最大的自由软件社区网络，Rust、Linux、Python 等频道都在这里。",
    recommended: true,
  },
  {
    id: "oftc",
    name: "OFTC",
    host: "irc.oftc.net",
    port: 6697,
    description: "Debian、GNU 与众多开源项目的主场，技术讨论氛围浓厚。",
  },
  {
    id: "custom",
    name: "自定义服务器",
    host: "",
    port: 6697,
    description: "输入任意 IRC 服务器地址、端口与 TLS 设置。",
  },
];

const TARGET_LANGUAGES = [
  { value: "zh-CN", label: "简体中文" },
  { value: "zh-TW", label: "繁體中文" },
  { value: "en", label: "English" },
  { value: "ja", label: "日本語" },
  { value: "ko", label: "한국어" },
];

const STEPS = [
  { title: "选择网络", detail: "连接一个社区" },
  { title: "昵称与认证", detail: "设置身份" },
  { title: "翻译语言", detail: "可跳过" },
  { title: "准备就绪", detail: "开始交流" },
];

function StepDots({ step }: { step: number }) {
  return (
    <div className="flex items-center gap-1.5" aria-label={`第 ${step + 1} 步，共 4 步`}>
      {STEPS.map((item, index) => (
        <span
          key={item.title}
          className="h-1 rounded-full transition-all"
          style={{
            width: index === step ? 22 : 8,
            background:
              index <= step ? "var(--accent)" : "var(--border-strong)",
          }}
          title={item.title}
        />
      ))}
    </div>
  );
}

export function Onboarding() {
  const step = useAppStore((state) => state.onboardingStep);
  const setStep = useAppStore((state) => state.setOnboardingStep);
  const completeOnboarding = useAppStore((state) => state.completeOnboarding);
  const pushToast = useAppStore((state) => state.pushToast);
  const defaultTargetLang = useAppStore((state) => state.defaultTargetLang);
  const setDefaultTargetLang = useAppStore((state) => state.setDefaultTargetLang);
  const setDefaultTranslationEnabled = useAppStore(
    (state) => state.setDefaultTranslationEnabled,
  );
  const servers = useChatStore((state) => state.servers);
  const providers = useChatStore((state) => state.providers);
  const providerHealth = useChatStore((state) => state.providerHealth);
  const addServer = useChatStore((state) => state.addServer);
  const selectServer = useChatStore((state) => state.selectServer);
  const connectServer = useChatStore((state) => state.connectServer);
  const upsertProvider = useChatStore((state) => state.upsertProvider);

  const [preset, setPreset] = useState<PresetId>("libera");
  const [customName, setCustomName] = useState("自定义服务器");
  const [host, setHost] = useState("irc.libera.chat");
  const [port, setPort] = useState(6697);
  const [tls, setTls] = useState(true);
  const [nick, setNick] = useState(servers[0]?.config.nick ?? "");
  const [auth, setAuth] = useState<AuthChoice>("sasl_plain");
  const [account, setAccount] = useState(servers[0]?.config.nick ?? "");
  const [password, setPassword] = useState("");
  const [targetLang, setTargetLang] = useState(defaultTargetLang);
  const [providerId, setProviderId] = useState(
    providers.find((provider) => provider.isDefault)?.id ?? providers[0]?.id ?? "",
  );
  const [autoTranslate, setAutoTranslate] = useState(true);
  const [finishing, setFinishing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const shellRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    shellRef.current?.focus();
  }, []);

  const safeStep = Math.min(3, Math.max(0, step));
  const selectedPreset = PRESETS.find((item) => item.id === preset) ?? PRESETS[0];
  const provider = providers.find((entry) => entry.id === providerId);
  const existingServer = servers.find(
    (server) =>
      server.config.host.toLocaleLowerCase() === host.trim().toLocaleLowerCase() &&
      server.config.port === port,
  );

  const canContinue = useMemo(() => {
    if (safeStep === 0) {
      if (preset === "custom") return Boolean(host.trim() && customName.trim());
      return true;
    }
    if (safeStep === 1) return Boolean(nick.trim()) && !/\s/.test(nick.trim());
    return true;
  }, [customName, host, nick, preset, safeStep]);

  const choosePreset = (id: PresetId) => {
    setPreset(id);
    const next = PRESETS.find((item) => item.id === id);
    if (!next || id === "custom") return;
    setHost(next.host);
    setPort(next.port);
    setTls(true);
  };

  const skip = () => {
    completeOnboarding();
    pushToast("可以随时在设置中添加 IRC 网络", "default");
  };

  const finish = async () => {
    if (finishing) return;
    setError(null);
    setFinishing(true);
    try {
      setDefaultTargetLang(targetLang);
      setDefaultTranslationEnabled(autoTranslate);

      if (provider && !provider.isDefault) {
        const savedProvider = await api.saveProvider({
          id: provider.id,
          kind: provider.kind,
          name: provider.name,
          baseUrl: provider.baseUrl,
          model: provider.model,
          enabled: true,
          isDefault: true,
          isFallback: provider.isFallback,
          config: provider.config,
        });
        upsertProvider({
          ...savedProvider,
          hasSecret: provider.hasSecret || savedProvider.hasSecret,
        });
      }

      if (existingServer) {
        await selectServer(existingServer.config.id);
        if (existingServer.status.state !== "connected") {
          await connectServer(existingServer.config.id);
        }
        completeOnboarding();
        pushToast(`已选择现有网络 ${existingServer.config.name}`, "success");
        return;
      }

      const trimmedNick = nick.trim();
      const config: ServerConfig = {
        id: "",
        name:
          preset === "custom"
            ? customName.trim() || host.trim()
            : selectedPreset.name,
        host: host.trim(),
        port,
        tls,
        tlsServerName: null,
        nick: trimmedNick,
        altNicks: [`${trimmedNick}_`, `${trimmedNick}__`],
        username: trimmedNick,
        realname: trimmedNick,
        authMethod: auth,
        saslAccount: auth === "sasl_plain" ? account.trim() || trimmedNick : null,
        saslMechanism: auth === "sasl_plain" ? "PLAIN" : null,
        hasNickPassword: false,
        hasServerPassword: false,
        autoConnect: false,
        clientCertPath: null,
        proxyId: null,
        sendIntervalMs: 2000,
      };

      const saved = await api.createServer(config);
      if (password && auth !== "none") {
        await api.setServerSecret(
          saved.id,
          auth === "sasl_plain" ? "sasl_password" : "nick_password",
          password,
        );
      }

      const view: ServerView = {
        config: saved,
        status: {
          serverId: saved.id,
          state: "disconnected",
          message: null,
          since: Date.now(),
        },
        unreadCount: 0,
        mentionCount: 0,
      };
      addServer(view);
      await selectServer(saved.id);
      await connectServer(saved.id);
      completeOnboarding();
      pushToast(`正在连接 ${saved.name}`, "success");
    } catch (finishError) {
      setError(errorMessage(finishError));
    } finally {
      setFinishing(false);
    }
  };

  useFocusTrap(shellRef);

  return (
    <div
      ref={shellRef}
      className="onboarding-shell outline-none"
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label="首次启动引导"
    >
      {/* The overlay covers the title bar; keep the window draggable. */}
      <div
        className="absolute inset-x-0 top-0 z-10"
        style={{ height: "var(--titlebar-height)" }}
        data-tauri-drag-region
        aria-hidden="true"
      />
      <aside className="relative hidden w-[42%] min-w-[360px] max-w-[520px] flex-col overflow-hidden border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-10 py-9 lg:flex">
        <div className="flex items-center gap-2.5">
          <span className="grid h-9 w-9 place-items-center rounded-[10px] border border-[var(--border)] bg-[var(--bg-elevated)] text-[var(--accent)] shadow-sm">
            <MessageSquare className="h-4 w-4" strokeWidth={2} />
          </span>
          <div>
            <div className="text-[14.5px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
              Nexus IRC
            </div>
            <div className="text-[11px] text-[var(--text-tertiary)]">
              现代 IRC · 智能翻译
            </div>
          </div>
        </div>

        <div className="mt-16 max-w-[340px]">
          <div className="text-[11.5px] font-semibold uppercase tracking-[0.08em] text-[var(--accent)]">
            Welcome
          </div>
          <h1 className="mt-3 text-[32px] font-semibold leading-[1.18] tracking-[-0.035em] text-[var(--text-primary)]">
            连接社区，
            <br />
            开始交流。
          </h1>
          <p className="mt-4 text-[14px] leading-6 text-[var(--text-tertiary)]">
            Nexus 保留 IRC 的开放与专业能力，同时提供接近现代即时通讯软件的阅读、输入和翻译体验。
          </p>
        </div>

        <div className="mt-12 space-y-4">
          {[
            {
              icon: Globe,
              title: "多网络并存",
              detail: "Libera、OFTC 或任意服务器，快速切换。",
            },
            {
              icon: Languages,
              title: "原文 + 译文",
              detail: "外语消息自动翻译，原文永不丢失。",
            },
            {
              icon: ShieldCheck,
              title: "本地优先",
              detail: "历史保存在 SQLite，凭据进入 Keychain。",
            },
          ].map((item) => {
            const Icon = item.icon;
            return (
              <div key={item.title} className="flex items-start gap-3">
                <span className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
                  <Icon className="h-3.5 w-3.5" strokeWidth={1.8} />
                </span>
                <div>
                  <div className="text-[12.5px] font-semibold text-[var(--text-secondary)]">
                    {item.title}
                  </div>
                  <div className="mt-0.5 text-[11.5px] leading-4 text-[var(--text-tertiary)]">
                    {item.detail}
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        <div className="mt-auto flex items-center gap-1.5 text-[9.5px] text-[var(--text-quaternary)]">
          <Lock className="h-2.5 w-2.5" />
          不需要注册账号 · MIT OR Apache-2.0
        </div>
      </aside>

      <section className="relative flex min-w-0 flex-1 flex-col bg-[var(--bg-main)]">
        <header className="flex h-[46px] flex-none items-center border-b border-[var(--border-subtle)]">
          <div className="traffic-light-gap" />
          <StepDots step={safeStep} />
          <span className="ml-3 text-[10px] text-[var(--text-tertiary)]">
            {safeStep + 1} / {STEPS.length} · {STEPS[safeStep].title}
          </span>
          <button
            type="button"
            className="ml-auto mr-3 flex items-center gap-1 rounded-md px-2 py-1 text-[10.5px] text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)]"
            onClick={skip}
          >
            稍后设置
            <X className="h-3 w-3" />
          </button>
        </header>

        <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex min-h-full w-full max-w-[610px] flex-col justify-center px-8 py-10">
            {safeStep === 0 ? (
              <div>
                <div className="mb-1.5 text-[11.5px] font-semibold uppercase tracking-[0.07em] text-[var(--text-tertiary)]">
                  第一步
                </div>
                <h2 className="text-[24px] font-semibold tracking-[-0.025em] text-[var(--text-primary)]">
                  {servers.length === 0 ? "添加你的第一个 IRC 网络" : "添加 IRC 网络"}
                </h2>
                <p className="mt-2 text-[13px] leading-5 text-[var(--text-tertiary)]">
                  选择常用网络，或者手动输入服务器地址。Nexus 会使用 TLS 6697 端口作为默认安全连接。
                </p>

                <div className="mt-6 grid grid-cols-3 gap-2.5">
                  {PRESETS.map((item) => {
                    const active = preset === item.id;
                    return (
                      <button
                        type="button"
                        key={item.id}
                        className="relative flex min-h-[122px] flex-col rounded-xl border p-3 text-left transition-colors"
                        style={{
                          borderColor: active
                            ? "var(--accent-border)"
                            : "var(--border-subtle)",
                          background: active
                            ? "var(--accent-softer)"
                            : "var(--bg-elevated)",
                        }}
                        onClick={() => choosePreset(item.id)}
                        aria-pressed={active}
                      >
                        <span
                          className="grid h-7 w-7 place-items-center rounded-md"
                          style={{
                            background: active
                              ? "var(--accent-soft)"
                              : "var(--bg-hover)",
                            color: active
                              ? "var(--accent)"
                              : "var(--text-secondary)",
                          }}
                        >
                          {item.id === "custom" ? (
                            <Server className="h-3.5 w-3.5" />
                          ) : (
                            <Globe className="h-3.5 w-3.5" />
                          )}
                        </span>
                        <span className="mt-2.5 text-[13px] font-semibold text-[var(--text-primary)]">
                          {item.name}
                        </span>
                        <span className="mt-1 text-[11px] leading-4 text-[var(--text-tertiary)]">
                          {item.description}
                        </span>
                        {item.recommended ? (
                          <span className="absolute right-2 top-2 rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--accent)]">
                            推荐
                          </span>
                        ) : null}
                        {active ? (
                          <span className="absolute bottom-2.5 right-2.5 grid h-4 w-4 place-items-center rounded-full bg-[var(--accent)] text-white">
                            <Check className="h-2.5 w-2.5" strokeWidth={3} />
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>

                {preset === "custom" ? (
                  <div className="mt-5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-4">
                    <div className="grid grid-cols-2 gap-3">
                      <label className="block">
                        <span className="mb-1 block text-[11.5px] font-medium text-[var(--text-secondary)]">
                          显示名称
                        </span>
                        <input
                          className="field"
                          value={customName}
                          onChange={(event) => setCustomName(event.target.value)}
                          placeholder="我的 IRC 网络"
                        />
                      </label>
                      <label className="block">
                        <span className="mb-1 block text-[11.5px] font-medium text-[var(--text-secondary)]">
                          服务器地址
                        </span>
                        <input
                          className="field font-mono text-[14px]"
                          value={host}
                          onChange={(event) => setHost(event.target.value)}
                          placeholder="irc.example.net"
                          spellCheck={false}
                        />
                      </label>
                      <label className="block">
                        <span className="mb-1 block text-[11.5px] font-medium text-[var(--text-secondary)]">
                          端口
                        </span>
                        <input
                          className="field font-mono text-[14px]"
                          type="number"
                          min={1}
                          max={65535}
                          value={port}
                          onChange={(event) =>
                            setPort(Number(event.target.value) || 6697)
                          }
                        />
                      </label>
                      <div className="flex items-end pb-1.5">
                        <div className="flex w-full items-center justify-between rounded-md border border-[var(--border-subtle)] px-3 py-1.5">
                          <span className="text-[10.5px] text-[var(--text-secondary)]">
                            使用 TLS
                          </span>
                          <Switch
                            checked={tls}
                            onCheckedChange={setTls}
                            label="使用 TLS"
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="mt-4 flex items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-hover)] px-3 py-2 text-[10px] text-[var(--text-tertiary)]">
                    <Lock className="h-3 w-3 text-[var(--green)]" />
                    {selectedPreset.host}:{selectedPreset.port} · TLS · 安全连接
                  </div>
                )}
              </div>
            ) : null}

            {safeStep === 1 ? (
              <div>
                <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-[0.07em] text-[var(--text-tertiary)]">
                  第二步
                </div>
                <h2 className="text-[22px] font-semibold tracking-[-0.025em] text-[var(--text-primary)]">
                  设置昵称与认证
                </h2>
                <p className="mt-2 text-[11.5px] leading-5 text-[var(--text-tertiary)]">
                  昵称会显示在频道成员列表中。若网络支持 SASL，建议使用账号密码认证，避免昵称被占用。
                </p>

                <div className="mt-6 space-y-4">
                  <label className="block">
                    <span className="mb-1 block text-[11.5px] font-medium text-[var(--text-secondary)]">
                      昵称
                    </span>
                    <input
                      autoFocus
                      className="field font-mono text-[14px]"
                      value={nick}
                      onChange={(event) => {
                        setNick(event.target.value);
                        if (auth === "sasl_plain") setAccount(event.target.value);
                      }}
                      placeholder="你的昵称"
                      spellCheck={false}
                    />
                    {/\s/.test(nick) ? (
                      <span className="mt-1 block text-[9.5px] text-[var(--red)]">
                        昵称不能包含空格
                      </span>
                    ) : null}
                  </label>

                  <label className="block">
                    <span className="mb-1 block text-[11.5px] font-medium text-[var(--text-secondary)]">
                      认证方式
                    </span>
                    <select
                      className="field"
                      value={auth}
                      onChange={(event) => setAuth(event.target.value as AuthChoice)}
                    >
                      <option value="sasl_plain">SASL PLAIN（推荐）</option>
                      <option value="nick_serv">NickServ 密码</option>
                      <option value="none">无认证</option>
                    </select>
                  </label>

                  {auth === "sasl_plain" ? (
                    <div className="grid grid-cols-2 gap-3">
                      <label className="block">
                        <span className="mb-1 block text-[11.5px] font-medium text-[var(--text-secondary)]">
                          SASL 账号
                        </span>
                        <input
                          className="field font-mono text-[14px]"
                          value={account}
                          onChange={(event) => setAccount(event.target.value)}
                          placeholder="account"
                          spellCheck={false}
                        />
                      </label>
                      <label className="block">
                        <span className="mb-1 block text-[11.5px] font-medium text-[var(--text-secondary)]">
                          密码
                        </span>
                        <input
                          className="field"
                          type="password"
                          value={password}
                          onChange={(event) => setPassword(event.target.value)}
                          placeholder="保存在 Keychain"
                          autoComplete="off"
                        />
                      </label>
                    </div>
                  ) : null}

                  {auth === "nick_serv" ? (
                    <label className="block">
                      <span className="mb-1 block text-[11.5px] font-medium text-[var(--text-secondary)]">
                        NickServ 密码
                      </span>
                      <input
                        className="field"
                        type="password"
                        value={password}
                        onChange={(event) => setPassword(event.target.value)}
                        placeholder="保存在 Keychain"
                        autoComplete="off"
                      />
                    </label>
                  ) : null}

                  {auth === "none" ? (
                    <div className="flex items-start gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-hover)] px-3 py-2.5 text-[11.5px] leading-4 text-[var(--text-tertiary)]">
                      <KeyRound className="mt-0.5 h-3 w-3 shrink-0" />
                      不使用认证也可以连接，但昵称可能被他人占用，部分频道可能限制发言。
                    </div>
                  ) : (
                    <div className="flex items-center gap-1.5 text-[9.5px] text-[var(--text-quaternary)]">
                      <Lock className="h-2.5 w-2.5" />
                      凭据通过系统 Keychain 加密保存，不会写入配置文件。
                    </div>
                  )}
                </div>

                <div className="mt-5 flex items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2.5">
                  <Globe className="h-3.5 w-3.5 text-[var(--text-tertiary)]" />
                  <span className="text-[10.5px] text-[var(--text-secondary)]">
                    {preset === "custom" ? customName : selectedPreset.name}
                  </span>
                  <span className="font-mono text-[11px] text-[var(--text-tertiary)]">
                    {host}:{port}
                  </span>
                  <span className="ml-auto rounded bg-[var(--bg-hover)] px-1.5 py-0.5 text-[8.5px] text-[var(--text-tertiary)]">
                    {tls ? "TLS" : "明文"}
                  </span>
                </div>
              </div>
            ) : null}

            {safeStep === 2 ? (
              <div>
                <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-[0.07em] text-[var(--text-tertiary)]">
                  第三步
                </div>
                <h2 className="text-[22px] font-semibold tracking-[-0.025em] text-[var(--text-primary)]">
                  将外语消息翻译为
                </h2>
                <p className="mt-2 text-[11.5px] leading-5 text-[var(--text-tertiary)]">
                  这是新频道的默认目标语言。每个频道之后都可以单独调整，也可以完全关闭自动翻译。
                </p>

                <div className="mt-6 grid grid-cols-2 gap-3">
                  <label className="block">
                    <span className="mb-1 block text-[11.5px] font-medium text-[var(--text-secondary)]">
                      目标语言
                    </span>
                    <select
                      className="field"
                      value={targetLang}
                      onChange={(event) => setTargetLang(event.target.value)}
                    >
                      {TARGET_LANGUAGES.map((language) => (
                        <option key={language.value} value={language.value}>
                          {language.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-[11.5px] font-medium text-[var(--text-secondary)]">
                      翻译服务
                    </span>
                    <select
                      className="field"
                      value={providerId}
                      onChange={(event) => setProviderId(event.target.value)}
                    >
                      {providers.length === 0 ? (
                        <option value="">稍后在设置中配置</option>
                      ) : null}
                      {providers.map((entry) => (
                        <option key={entry.id} value={entry.id}>
                          {providerKindLabel(entry.kind) === entry.name
                            ? entry.name
                            : `${entry.name} · ${providerKindLabel(entry.kind)}`}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div className="mt-4 flex items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2.5">
                  <div>
                    <div className="text-[11px] font-medium text-[var(--text-primary)]">
                      自动翻译新消息
                    </div>
                    <div className="mt-0.5 text-[11px] text-[var(--text-tertiary)]">
                      输入框也会提供发送前翻译预览
                    </div>
                  </div>
                  <Switch
                    checked={autoTranslate}
                    onCheckedChange={setAutoTranslate}
                    label="自动翻译新消息"
                  />
                </div>

                {provider ? (
                  <div className="mt-3 flex items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-hover)] px-3 py-2 text-[11px] text-[var(--text-tertiary)]">
                    <span
                      className="progress-dot"
                      data-status={providerHealth[provider.id]?.status ?? "unknown"}
                    />
                    {provider.name} ·{" "}
                    {providerHealth[provider.id]?.message ?? "尚未测试连接"}
                    {provider.hasSecret ? " · Key 已配置" : ""}
                  </div>
                ) : null}

                <button
                  type="button"
                  className="mt-5 text-[10.5px] text-[var(--text-tertiary)] underline-offset-2 hover:text-[var(--text-secondary)] hover:underline"
                  onClick={() => {
                    setAutoTranslate(false);
                    setStep(3);
                  }}
                >
                  跳过翻译设置，稍后配置
                </button>
              </div>
            ) : null}

            {safeStep === 3 ? (
              <div>
                <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-[0.07em] text-[var(--text-tertiary)]">
                  最后一步
                </div>
                <h2 className="text-[22px] font-semibold tracking-[-0.025em] text-[var(--text-primary)]">
                  准备就绪
                </h2>
                <p className="mt-2 text-[11.5px] leading-5 text-[var(--text-tertiary)]">
                  确认以下设置后即可连接。连接成功后，使用 ⌘K 搜索频道，或在左侧点击
                  + 加入频道。
                </p>

                <div className="mt-6 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]">
                  {[
                    {
                      icon: Server,
                      label: "网络",
                      value: `${preset === "custom" ? customName : selectedPreset.name} · ${host}:${port}`,
                    },
                    {
                      icon: MessageSquare,
                      label: "昵称",
                      value: nick.trim(),
                    },
                    {
                      icon: KeyRound,
                      label: "认证",
                      value:
                        auth === "sasl_plain"
                          ? `SASL PLAIN · ${account.trim() || nick.trim()}`
                          : auth === "nick_serv"
                            ? "NickServ 密码"
                            : "无认证",
                    },
                    {
                      icon: Languages,
                      label: "翻译",
                      value: autoTranslate
                        ? `${languageLabel(targetLang)} · ${provider?.name ?? "默认服务"}`
                        : "已关闭自动翻译",
                    },
                  ].map((row) => {
                    const Icon = row.icon;
                    return (
                      <div
                        key={row.label}
                        className="flex items-center gap-3 border-b border-[var(--border-subtle)] px-3.5 py-2.5 last:border-b-0"
                      >
                        <Icon className="h-3.5 w-3.5 shrink-0 text-[var(--text-tertiary)]" />
                        <span className="w-10 shrink-0 text-[10px] text-[var(--text-tertiary)]">
                          {row.label}
                        </span>
                        <span className="min-w-0 flex-1 truncate text-[11px] text-[var(--text-primary)]">
                          {row.value}
                        </span>
                      </div>
                    );
                  })}
                </div>

                {existingServer ? (
                  <div className="mt-3 flex items-center gap-2 rounded-lg border border-[var(--accent-border)] bg-[var(--accent-softer)] px-3 py-2 text-[10px] text-[var(--accent)]">
                    <Sparkles className="h-3 w-3" />
                    该网络已存在，将直接切换到 {existingServer.config.name} 并尝试连接。
                  </div>
                ) : null}

                {error ? (
                  <div className="mt-3 rounded-lg border border-[var(--red)]/20 bg-[var(--bg-message-mention)] px-3 py-2 text-[10.5px] leading-4 text-[var(--red)]">
                    {error}
                  </div>
                ) : null}

                <div className="mt-4 flex items-center gap-1.5 text-[9.5px] text-[var(--text-quaternary)]">
                  <ShieldCheck className="h-3 w-3 text-[var(--green)]" />
                  Nexus 不要求注册账号，也不会把凭据上传到云端。
                </div>
              </div>
            ) : null}
          </div>
        </div>

        <footer className="flex h-[62px] flex-none items-center border-t border-[var(--border-subtle)] px-8">
          <button
            type="button"
            className={safeStep === 0 ? "ui-text-button invisible" : "ui-text-button"}
            data-variant="ghost"
            aria-hidden={safeStep === 0 || undefined}
            tabIndex={safeStep === 0 ? -1 : undefined}
            disabled={safeStep === 0 || finishing}
            onClick={() => setStep(Math.max(0, safeStep - 1))}
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            返回
          </button>

          <div className="ml-auto flex items-center gap-3">
            <span className="text-[9.5px] text-[var(--text-quaternary)]">
              {safeStep === 2 ? "翻译设置可以稍后修改" : "所有设置都可以在之后调整"}
            </span>
            {safeStep < 3 ? (
              <button
                type="button"
                className="ui-text-button"
                data-variant="primary"
                disabled={!canContinue}
                onClick={() => setStep(safeStep + 1)}
              >
                继续
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            ) : (
              <button
                type="button"
                className="ui-text-button"
                data-variant="primary"
                disabled={finishing || !canContinue}
                onClick={() => void finish()}
              >
                {finishing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
                {finishing ? "正在连接…" : "完成并连接"}
              </button>
            )}
          </div>
        </footer>
      </section>
    </div>
  );
}
