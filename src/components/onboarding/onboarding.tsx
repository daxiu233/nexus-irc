import { useEffect, useMemo, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  FolderOpen,
  Globe,
  Hash,
  KeyRound,
  Languages,
  Loader2,
  Lock,
  MessageSquare,
  Server,
  ShieldCheck,
  Sparkles,
  User,
  Wifi,
  X,
} from "lucide-react";
import { Switch } from "@/components/ui/switch";
import {
  alternateNicksFor,
  hasWhitespace,
  normalizeAutoJoinChannels,
  normalizeEncoding,
} from "@/components/onboarding/onboarding-utils";
import { cn } from "@/lib/cn";
import { errorMessage } from "@/lib/errors";
import { languageLabel, providerKindLabel } from "@/lib/provider";
import * as api from "@/services/api";
import { useAppStore } from "@/stores/app-store";
import { useChatStore } from "@/stores/chat-store";
import { useFocusTrap } from "@/hooks/use-focus-trap";
import { DEFAULT_SEND_INTERVAL_MS } from "@/components/settings/send-rate-settings";
import type {
  ConnectionTestResult,
  ProxyConfig,
  ServerConfig,
  ServerView,
} from "@/types/ipc";

type PresetId = "libera" | "oftc" | "custom";
type AuthChoice = "sasl_plain" | "sasl_external" | "nick_serv" | "none";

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
    description: "自由软件与开源社区的主网络，Rust、Linux、Python 等频道都在这里。",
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
    description: "连接任意 IRC 网络，并手动设置服务器地址、端口与 TLS。",
  },
];

const STEPS = [
  { title: "选择网络", detail: "服务器与连接" },
  { title: "身份设置", detail: "昵称与真实身份" },
  { title: "身份验证", detail: "SASL 与密码" },
  { title: "频道与连接", detail: "编码、代理与翻译" },
];

const TARGET_LANGUAGES = [
  { value: "zh-CN", label: "简体中文" },
  { value: "zh-TW", label: "繁體中文" },
  { value: "en", label: "English" },
  { value: "ja", label: "日本語" },
  { value: "ko", label: "한국어" },
];

const ENCODINGS = [
  "UTF-8",
  "ISO-8859-1",
  "Windows-1252",
  "GBK",
  "Shift_JIS",
  "EUC-KR",
  "Big5",
] as const;

const AUTH_OPTIONS: { value: AuthChoice; label: string; detail: string }[] = [
  { value: "sasl_plain", label: "SASL PLAIN", detail: "账号与密码" },
  { value: "sasl_external", label: "SASL EXTERNAL", detail: "客户端证书" },
  { value: "nick_serv", label: "NickServ", detail: "昵称密码" },
  { value: "none", label: "无身份验证", detail: "仅连接网络" },
];

function FieldError({ id, message }: { id: string; message: string | null }) {
  if (!message) return null;
  return (
    <p id={id} role="alert" className="mt-1.5 text-[12px] leading-5 text-[var(--red)]">
      {message}
    </p>
  );
}

function StepHeading({
  step,
  title,
  description,
}: {
  step: number;
  title: string;
  description: string;
}) {
  return (
    <div>
      <div className="text-[12px] font-semibold uppercase tracking-[0.08em] text-[var(--accent)]">
        第 {step + 1} 步，共 {STEPS.length} 步
      </div>
      <h2
        id="onboarding-step-title"
        className="mt-2 text-[28px] font-semibold leading-[1.18] tracking-[-0.035em] text-[var(--text-primary)]"
      >
        {title}
      </h2>
      <p className="mt-2.5 max-w-[620px] text-[14px] leading-6 text-[var(--text-tertiary)]">
        {description}
      </p>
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
  const updateServerConfig = useChatStore((state) => state.updateServerConfig);
  const upsertProvider = useChatStore((state) => state.upsertProvider);

  const firstServer = servers[0]?.config;
  const [preset, setPreset] = useState<PresetId>("libera");
  const [customName, setCustomName] = useState("自定义服务器");
  const [host, setHost] = useState("irc.libera.chat");
  const [port, setPort] = useState(6697);
  const [tls, setTls] = useState(true);
  const [nick, setNick] = useState(firstServer?.nick ?? "shimeng");
  const [altNickInput, setAltNickInput] = useState(
    firstServer?.altNicks?.join(", ") ?? "",
  );
  const [username, setUsername] = useState(
    firstServer?.username ?? firstServer?.nick ?? "shimeng",
  );
  const [realname, setRealname] = useState(firstServer?.realname ?? "Nexus IRC");
  const [serverPassword, setServerPassword] = useState("");
  const [auth, setAuth] = useState<AuthChoice>("sasl_plain");
  const [saslAccount, setSaslAccount] = useState(
    firstServer?.saslAccount ?? firstServer?.nick ?? "shimeng",
  );
  const [saslPassword, setSaslPassword] = useState("");
  const [nickPassword, setNickPassword] = useState("");
  const [clientCertPath, setClientCertPath] = useState("");
  const [certPickerError, setCertPickerError] = useState<string | null>(null);
  const [autoJoinInput, setAutoJoinInput] = useState(
    firstServer?.autoJoinChannels?.join(", ") ?? "",
  );
  const [encoding, setEncoding] = useState(
    normalizeEncoding(firstServer?.encoding ?? "UTF-8"),
  );
  const [proxies, setProxies] = useState<ProxyConfig[]>([]);
  const [proxyId, setProxyId] = useState(firstServer?.proxyId ?? "");
  const [proxiesLoading, setProxiesLoading] = useState(true);
  const [proxyLoadError, setProxyLoadError] = useState<string | null>(null);
  const [targetLang, setTargetLang] = useState(defaultTargetLang);
  const [providerId, setProviderId] = useState(
    providers.find((provider) => provider.isDefault)?.id ?? providers[0]?.id ?? "",
  );
  const [autoTranslate, setAutoTranslate] = useState(true);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<ConnectionTestResult | null>(null);
  const [testError, setTestError] = useState<string | null>(null);
  const [finishing, setFinishing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const headingRef = useRef<HTMLDivElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    headingRef.current?.focus();
  }, [step]);

  useEffect(() => {
    let cancelled = false;
    setProxiesLoading(true);
    setProxyLoadError(null);
    void api
      .listProxies()
      .then((entries) => {
        if (cancelled) return;
        setProxies(entries);
        setProxyId((current) =>
          entries.some((proxy) => proxy.enabled && proxy.id === current)
            ? current
            : "",
        );
      })
      .catch((loadError: unknown) => {
        if (!cancelled) setProxyLoadError(errorMessage(loadError));
      })
      .finally(() => {
        if (!cancelled) setProxiesLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    setTestResult(null);
    setTestError(null);
  }, [host, port, tls, proxyId, auth, saslAccount, clientCertPath]);

  const safeStep = Math.min(3, Math.max(0, step));
  const selectedPreset = PRESETS.find((item) => item.id === preset) ?? PRESETS[0];
  const provider = providers.find((entry) => entry.id === providerId);
  const enabledProxies = proxies.filter((proxy) => proxy.enabled);
  const selectedProxy = enabledProxies.find((proxy) => proxy.id === proxyId);
  const parsedAltNicks = useMemo(
    () => alternateNicksFor(altNickInput, nick),
    [altNickInput, nick],
  );
  const parsedAutoJoin = useMemo(
    () => normalizeAutoJoinChannels(autoJoinInput),
    [autoJoinInput],
  );
  const existingServer = servers.find(
    (server) =>
      server.config.host.toLocaleLowerCase() === host.trim().toLocaleLowerCase() &&
      server.config.port === port,
  );

  const networkErrors = useMemo<Record<string, string>>(() => {
    const next: Record<string, string> = {};
    if (!host.trim()) next.host = "请输入服务器地址";
    else if (hasWhitespace(host.trim())) next.host = "服务器地址不能包含空格";
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      next.port = "端口必须是 1–65535 之间的整数";
    }
    if (preset === "custom" && !customName.trim()) {
      next.customName = "请输入网络显示名称";
    }
    return next;
  }, [customName, host, port, preset]);

  const identityErrors = useMemo<Record<string, string>>(() => {
    const next: Record<string, string> = {};
    if (!nick.trim()) next.nick = "请输入昵称";
    else if (hasWhitespace(nick.trim())) next.nick = "昵称不能包含空格";
    if (!username.trim()) next.username = "请输入 Username / Ident";
    else if (hasWhitespace(username.trim())) {
      next.username = "Username / Ident 不能包含空格";
    }
    if (!realname.trim()) next.realname = "请输入 Real Name";
    return next;
  }, [nick, realname, username]);

  const authErrors = useMemo<Record<string, string>>(() => {
    const next: Record<string, string> = {};
    if (auth === "sasl_plain") {
      if (!saslAccount.trim()) next.saslAccount = "请输入 SASL 账号";
      else if (hasWhitespace(saslAccount.trim())) {
        next.saslAccount = "SASL 账号不能包含空格";
      }
      if (!saslPassword) next.saslPassword = "请输入 SASL 密码";
    }
    if (auth === "sasl_external") {
      if (!clientCertPath.trim()) {
        next.clientCertPath = "请选择或输入客户端证书 PEM 路径";
      }
      if (!tls) {
        next.clientCertPath =
          "SASL EXTERNAL 需要 TLS，请返回第一步开启 TLS 加密连接";
      }
    }
    if (auth === "nick_serv" && !nickPassword) {
      next.nickPassword = "请输入 NickServ 密码";
    }
    return next;
  }, [auth, clientCertPath, nickPassword, saslAccount, saslPassword, tls]);

  const channelErrors = useMemo<Record<string, string>>(() => {
    const next: Record<string, string> = {};
    if (!(ENCODINGS as readonly string[]).includes(encoding)) {
      next.encoding = "请选择受支持的编码";
    }
    return next;
  }, [encoding]);

  const stepErrors = [networkErrors, identityErrors, authErrors, channelErrors];
  const canContinue = Object.keys(stepErrors[safeStep]).length === 0;
  const allStepsValid = stepErrors.every((errors) => Object.keys(errors).length === 0);

  const touch = (key: string) => {
    setTouched((current) => (current[key] ? current : { ...current, [key]: true }));
  };

  const visibleError = (
    key: string,
    value: string | number,
    message: string | undefined,
  ): string | null => {
    if (!message) return null;
    return touched[key] || String(value).length > 0 ? message : null;
  };

  const choosePreset = (id: PresetId) => {
    setPreset(id);
    const next = PRESETS.find((item) => item.id === id);
    if (!next) return;
    if (id === "custom") {
      setHost("");
      setPort(6697);
      setTls(true);
      return;
    }
    setHost(next.host);
    setPort(next.port);
    setTls(true);
  };

  const chooseCertificate = async () => {
    setCertPickerError(null);
    try {
      const selected = await open({
        multiple: false,
        directory: false,
        title: "选择客户端证书",
        filters: [{ name: "PEM 证书", extensions: ["pem", "crt", "cer"] }],
      });
      const path = Array.isArray(selected) ? selected[0] : selected;
      if (path) {
        setClientCertPath(path);
        touch("clientCertPath");
      }
    } catch {
      setCertPickerError("无法打开文件选择器，请直接在下方输入证书路径。");
    }
  };

  const buildServerConfig = (id = ""): ServerConfig => {
    const trimmedNick = nick.trim();
    const trimmedHost = host.trim();
    const trimmedAccount = saslAccount.trim();
    return {
      id,
      name:
        preset === "custom"
          ? customName.trim() || trimmedHost
          : selectedPreset.name,
      host: trimmedHost,
      port,
      tls,
      tlsServerName: existingServer?.config.tlsServerName ?? null,
      nick: trimmedNick,
      altNicks: alternateNicksFor(altNickInput, trimmedNick),
      username: username.trim(),
      realname: realname.trim(),
      authMethod: auth,
      saslAccount: auth === "sasl_plain" ? trimmedAccount : null,
      saslMechanism:
        auth === "sasl_plain"
          ? "PLAIN"
          : auth === "sasl_external"
            ? "EXTERNAL"
            : null,
      hasNickPassword: auth === "nick_serv" && nickPassword.length > 0,
      hasServerPassword: serverPassword.length > 0,
      autoConnect: existingServer?.config.autoConnect ?? false,
      clientCertPath:
        auth === "sasl_external" ? clientCertPath.trim() || null : null,
      proxyId: proxyId || null,
      sendIntervalMs:
        existingServer?.config.sendIntervalMs ?? DEFAULT_SEND_INTERVAL_MS,
      autoJoinChannels: normalizeAutoJoinChannels(autoJoinInput),
      encoding,
    };
  };

  const skip = () => {
    completeOnboarding();
    pushToast("可以随时在设置中添加 IRC 网络", "default");
  };

  const testConnection = async () => {
    if (testing) return;
    setTestError(null);
    setTestResult(null);
    setTesting(true);
    try {
      const result = await api.testServerConnection(
        buildServerConfig(existingServer?.config.id ?? ""),
      );
      setTestResult(result);
    } catch (testFailure) {
      setTestError(errorMessage(testFailure));
    } finally {
      setTesting(false);
    }
  };

  const persistSecrets = async (serverId: string) => {
    if (serverPassword.length > 0) {
      await api.setServerSecret(serverId, "server_password", serverPassword);
    }
    if (auth === "sasl_plain" && saslPassword.length > 0) {
      await api.setServerSecret(serverId, "sasl_password", saslPassword);
    }
    if (auth === "nick_serv" && nickPassword.length > 0) {
      await api.setServerSecret(serverId, "nick_password", nickPassword);
    }
  };

  const finish = async () => {
    if (finishing) return;
    setError(null);
    if (!allStepsValid) {
      const firstInvalid = stepErrors.findIndex(
        (errors) => Object.keys(errors).length > 0,
      );
      setStep(Math.max(0, firstInvalid));
      setError("请先完成标有错误的必填设置。");
      return;
    }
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
        const baseConfig = buildServerConfig(existingServer.config.id);
        const nextConfig: ServerConfig = {
          ...existingServer.config,
          ...baseConfig,
          id: existingServer.config.id,
          hasServerPassword:
            baseConfig.hasServerPassword ||
            existingServer.config.hasServerPassword,
          hasNickPassword:
            auth === "nick_serv"
              ? baseConfig.hasNickPassword ||
                existingServer.config.hasNickPassword
              : false,
        };
        const updated = await api.updateServer(nextConfig);
        updateServerConfig({
          ...nextConfig,
          ...updated,
          id: existingServer.config.id,
          autoJoinChannels: nextConfig.autoJoinChannels,
          encoding: nextConfig.encoding,
          hasNickPassword: nextConfig.hasNickPassword,
          hasServerPassword: nextConfig.hasServerPassword,
        });
        await persistSecrets(existingServer.config.id);
        await selectServer(existingServer.config.id);
        if (existingServer.status.state !== "connected") {
          await connectServer(existingServer.config.id);
        }
        completeOnboarding();
        pushToast(`已选择现有网络 ${existingServer.config.name}`, "success");
        return;
      }

      const config = buildServerConfig();
      const saved = await api.createServer(config);
      await persistSecrets(saved.id);

      const savedConfig: ServerConfig = {
        ...config,
        ...saved,
        autoJoinChannels: config.autoJoinChannels,
        encoding: config.encoding,
        hasNickPassword: config.hasNickPassword,
        hasServerPassword: config.hasServerPassword,
      };
      const view: ServerView = {
        config: savedConfig,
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
      pushToast(`正在连接 ${savedConfig.name}`, "success");
    } catch (finishError) {
      setError(errorMessage(finishError));
    } finally {
      setFinishing(false);
    }
  };

  const authSummary = (() => {
    let summary = "";
    if (auth === "sasl_plain") {
      summary = `SASL PLAIN · ${saslAccount.trim()}`;
    } else if (auth === "sasl_external") {
      summary = `SASL EXTERNAL · ${clientCertPath.trim()}`;
    } else if (auth === "nick_serv") {
      summary = "NickServ · 密码已设置";
    } else {
      summary = "无身份验证";
    }
    if (serverPassword.length > 0) summary += " · 服务器密码已设置";
    return summary;
  })();

  const networkName =
    preset === "custom" ? customName.trim() || host.trim() : selectedPreset.name;
  const altNickSummary =
    parsedAltNicks.length > 0 ? parsedAltNicks.join(", ") : "无备用昵称";
  const autoJoinSummary =
    parsedAutoJoin.length > 0 ? parsedAutoJoin.join("  ") : "未设置自动加入频道";
  const proxySummary = selectedProxy
    ? `${selectedProxy.host}:${selectedProxy.port} · ${selectedProxy.kind.toUpperCase()}`
    : "直连";
  const translationSummary = autoTranslate
    ? `${languageLabel(targetLang)} · ${provider?.name ?? "默认翻译服务"}`
    : "自动翻译已关闭";

  const summaryRows = [
    {
      label: "网络",
      value: `${networkName} · ${host.trim()}:${port} · ${tls ? "TLS" : "明文连接"}`,
    },
    {
      label: "身份",
      value: `${nick.trim()} · 备用：${altNickSummary}\n${username.trim()} · ${realname.trim()}`,
    },
    { label: "认证", value: authSummary },
    { label: "自动加入", value: autoJoinSummary },
    { label: "编码", value: encoding },
    { label: "代理", value: proxySummary },
    { label: "翻译", value: translationSummary },
  ];

  useFocusTrap(shellRef);

  return (
    <div
      ref={shellRef}
      className="onboarding-shell outline-none"
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-labelledby="onboarding-step-title"
    >
      {/* The overlay covers the title bar; keep the window draggable. */}
      <div
        className="absolute inset-x-0 top-0 z-10"
        style={{ height: "var(--titlebar-height)" }}
        data-tauri-drag-region
        aria-hidden="true"
      />
      <aside className="relative hidden w-[34%] min-w-[320px] max-w-[390px] flex-col overflow-hidden border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-8 py-8 lg:flex">
        <div className="flex items-center gap-2.5">
          <span className="grid h-9 w-9 place-items-center rounded-[10px] border border-[var(--border)] bg-[var(--bg-elevated)] text-[var(--accent)] shadow-sm">
            <MessageSquare className="h-4 w-4" strokeWidth={2} />
          </span>
          <div>
            <div className="text-[14.5px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
              Nexus IRC
            </div>
            <div className="text-[12px] text-[var(--text-tertiary)]">
              专业 IRC · 智能翻译
            </div>
          </div>
        </div>

        <div className="mt-14 max-w-[320px]">
          <div className="text-[12px] font-semibold uppercase tracking-[0.08em] text-[var(--accent)]">
            Welcome
          </div>
          <h1 className="mt-3 text-[32px] font-semibold leading-[1.16] tracking-[-0.035em] text-[var(--text-primary)]">
            连接社区，
            <br />
            开始交流。
          </h1>
          <p className="mt-4 text-[14px] leading-6 text-[var(--text-tertiary)]">
            保留 IRC 的开放与专业能力，同时提供接近现代即时通讯软件的阅读、输入和翻译体验。
          </p>
        </div>

        <div className="mt-10 space-y-5">
          {[
            {
              icon: Globe,
              title: "多网络并存",
              detail: "Libera、OFTC 或任意服务器，随时切换。",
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
                <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
                  <Icon className="h-4 w-4" strokeWidth={1.8} />
                </span>
                <div>
                  <div className="text-[13px] font-semibold text-[var(--text-secondary)]">
                    {item.title}
                  </div>
                  <div className="mt-1 text-[12px] leading-5 text-[var(--text-tertiary)]">
                    {item.detail}
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        <div className="mt-auto flex items-center gap-1.5 pt-6 text-[12px] text-[var(--text-quaternary)]">
          <Lock className="h-3.5 w-3.5" />
          不需要注册账号 · MIT OR Apache-2.0
        </div>
      </aside>

      <section className="relative flex min-w-0 flex-1 flex-col bg-[var(--bg-main)]">
        <header className="flex min-h-[58px] flex-none items-center border-b border-[var(--border-subtle)] px-4 sm:px-6">
          <div className="traffic-light-gap lg:hidden" />
          <nav aria-label="引导步骤" className="min-w-0">
            <ol className="flex items-center gap-1 sm:gap-2">
              {STEPS.map((item, index) => {
                const complete = index < safeStep;
                const current = index === safeStep;
                return (
                  <li key={item.title} className="flex items-center">
                    <div
                      className={cn(
                        "flex items-center gap-2 rounded-md px-1.5 py-1",
                        current && "bg-[var(--accent-softer)]",
                      )}
                      aria-current={current ? "step" : undefined}
                    >
                      <span
                        className={cn(
                          "grid h-5 w-5 shrink-0 place-items-center rounded-full border text-[11px] font-semibold",
                          complete &&
                            "border-[var(--accent)] bg-[var(--accent)] text-white",
                          current &&
                            "border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent)]",
                          !complete &&
                            !current &&
                            "border-[var(--border)] text-[var(--text-tertiary)]",
                        )}
                      >
                        {complete ? (
                          <Check className="h-3 w-3" strokeWidth={3} />
                        ) : (
                          index + 1
                        )}
                      </span>
                      <span
                        className={cn(
                          "hidden whitespace-nowrap text-[12.5px] sm:inline",
                          current
                            ? "font-semibold text-[var(--text-primary)]"
                            : "text-[var(--text-tertiary)]",
                        )}
                      >
                        {item.title}
                      </span>
                    </div>
                    {index < STEPS.length - 1 ? (
                      <span className="mx-1 h-px w-3 bg-[var(--border)] sm:w-5" />
                    ) : null}
                  </li>
                );
              })}
            </ol>
          </nav>
          <button
            type="button"
            className="ml-auto flex shrink-0 items-center gap-1 rounded-md px-2 py-1.5 text-[12px] text-[var(--text-tertiary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)]"
            onClick={skip}
          >
            稍后设置
            <X className="h-3.5 w-3.5" />
          </button>
        </header>

        <div className="scroll-thin min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <div
            ref={headingRef}
            tabIndex={-1}
            className="mx-auto w-full max-w-[680px] px-6 pb-8 pt-7 outline-none focus-visible:shadow-none sm:px-8 sm:pt-8"
          >
            {safeStep === 0 ? (
              <div>
                <StepHeading
                  step={0}
                  title={servers.length === 0 ? "添加你的第一个 IRC 网络" : "选择 IRC 网络"}
                  description="选择常用网络，或输入任意服务器。Nexus 默认使用 TLS 与 6697 端口建立安全连接。"
                />

                <div className="mt-7 space-y-6">
                  <div
                    className="grid grid-cols-1 gap-3 sm:grid-cols-3"
                    role="group"
                    aria-label="常用 IRC 网络"
                  >
                    {PRESETS.map((item) => {
                      const active = preset === item.id;
                      return (
                        <button
                          type="button"
                          key={item.id}
                          aria-pressed={active}
                          className="relative flex min-h-[142px] flex-col rounded-xl border p-4 text-left transition-colors"
                          style={{
                            borderColor: active
                              ? "var(--accent-border)"
                              : "var(--border-subtle)",
                            background: active
                              ? "var(--accent-softer)"
                              : "var(--bg-elevated)",
                          }}
                          onClick={() => choosePreset(item.id)}
                        >
                          <span
                            className="grid h-8 w-8 place-items-center rounded-md"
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
                              <Server className="h-4 w-4" />
                            ) : (
                              <Globe className="h-4 w-4" />
                            )}
                          </span>
                          <span className="mt-3 text-[14px] font-semibold text-[var(--text-primary)]">
                            {item.name}
                          </span>
                          <span className="mt-1.5 text-[12px] leading-5 text-[var(--text-tertiary)]">
                            {item.description}
                          </span>
                          {item.recommended ? (
                            <span className="absolute right-3 top-3 rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[11px] font-semibold text-[var(--accent)]">
                              推荐
                            </span>
                          ) : null}
                          {active ? (
                            <span className="absolute bottom-3 right-3 grid h-5 w-5 place-items-center rounded-full bg-[var(--accent)] text-white">
                              <Check className="h-3 w-3" strokeWidth={3} />
                            </span>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>

                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-4">
                    <div className="flex items-center gap-2">
                      <Server className="h-4 w-4 text-[var(--text-tertiary)]" />
                      <h3 className="text-[15px] font-semibold text-[var(--text-primary)]">
                        连接详情
                      </h3>
                    </div>

                    {preset === "custom" ? (
                      <label className="mt-4 block" htmlFor="onboarding-network-name">
                        <span className="mb-1.5 block text-[13px] font-medium text-[var(--text-secondary)]">
                          显示名称
                        </span>
                        <input
                          id="onboarding-network-name"
                          className="field h-10"
                          value={customName}
                          onChange={(event) => setCustomName(event.target.value)}
                          onBlur={() => touch("customName")}
                          placeholder="我的 IRC 网络"
                          aria-invalid={Boolean(
                            visibleError(
                              "customName",
                              customName,
                              networkErrors.customName,
                            ),
                          )}
                          aria-describedby={
                            networkErrors.customName ? "custom-name-error" : undefined
                          }
                        />
                        <FieldError
                          id="custom-name-error"
                          message={visibleError(
                            "customName",
                            customName,
                            networkErrors.customName,
                          )}
                        />
                      </label>
                    ) : null}

                    <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-[minmax(0,1fr)_128px]">
                      <label className="block" htmlFor="onboarding-host">
                        <span className="mb-1.5 block text-[13px] font-medium text-[var(--text-secondary)]">
                          服务器地址
                        </span>
                        <input
                          id="onboarding-host"
                          className="field h-10 font-mono text-[14px]"
                          value={host}
                          onChange={(event) => setHost(event.target.value)}
                          onBlur={() => touch("host")}
                          placeholder="irc.example.net"
                          spellCheck={false}
                          autoCapitalize="none"
                          aria-invalid={Boolean(
                            visibleError("host", host, networkErrors.host),
                          )}
                          aria-describedby={
                            networkErrors.host ? "host-error" : undefined
                          }
                        />
                        <FieldError
                          id="host-error"
                          message={visibleError("host", host, networkErrors.host)}
                        />
                      </label>
                      <label className="block" htmlFor="onboarding-port">
                        <span className="mb-1.5 block text-[13px] font-medium text-[var(--text-secondary)]">
                          端口
                        </span>
                        <input
                          id="onboarding-port"
                          className="field h-10 font-mono text-[14px]"
                          type="number"
                          min={1}
                          max={65535}
                          value={port}
                          onChange={(event) => {
                            const next = Number.parseInt(event.target.value, 10);
                            setPort(Number.isNaN(next) ? 0 : next);
                          }}
                          onBlur={() => touch("port")}
                          aria-invalid={Boolean(
                            visibleError("port", port, networkErrors.port),
                          )}
                          aria-describedby={
                            networkErrors.port ? "port-error" : undefined
                          }
                        />
                        <FieldError
                          id="port-error"
                          message={visibleError("port", port, networkErrors.port)}
                        />
                      </label>
                    </div>

                    <div className="mt-4 flex items-center justify-between gap-4 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-hover)] px-4 py-3">
                      <div className="flex min-w-0 items-start gap-2.5">
                        <Lock
                          className={cn(
                            "mt-0.5 h-4 w-4 shrink-0",
                            tls ? "text-[var(--green)]" : "text-[var(--orange)]",
                          )}
                        />
                        <div>
                          <div className="text-[13px] font-medium text-[var(--text-primary)]">
                            TLS 加密连接
                          </div>
                          <div className="mt-0.5 text-[12px] leading-5 text-[var(--text-tertiary)]">
                            {tls
                              ? "证书校验开启，推荐用于所有公共网络。"
                              : "明文连接会暴露账号与消息内容。"}
                          </div>
                        </div>
                      </div>
                      <Switch
                        checked={tls}
                        onCheckedChange={setTls}
                        label="使用 TLS 加密连接"
                      />
                    </div>
                  </div>

                  {existingServer ? (
                    <div className="rounded-lg border border-[var(--accent-border)] bg-[var(--accent-softer)] px-4 py-3 text-[12.5px] leading-5 text-[var(--accent)]">
                      此网络已存在。完成引导后会更新该网络配置并切换到{" "}
                      {existingServer.config.name}，不会创建重复网络。
                    </div>
                  ) : null}
                </div>
              </div>
            ) : null}

            {safeStep === 1 ? (
              <div>
                <StepHeading
                  step={1}
                  title="设置你的 IRC 身份"
                  description="昵称会显示在频道成员列表中。Username / Ident 与 Real Name 会出现在 WHOIS 信息里。"
                />

                <div className="mt-7 grid grid-cols-1 gap-5 sm:grid-cols-2">
                  <label className="block" htmlFor="onboarding-nick">
                    <span className="mb-1.5 block text-[13px] font-medium text-[var(--text-secondary)]">
                      昵称 <span className="text-[var(--red)]">*</span>
                    </span>
                    <input
                      id="onboarding-nick"
                      className="field h-10 font-mono text-[14px]"
                      value={nick}
                      onChange={(event) => setNick(event.target.value)}
                      onBlur={() => touch("nick")}
                      placeholder="shimeng"
                      spellCheck={false}
                      autoCapitalize="none"
                      aria-invalid={Boolean(
                        visibleError("nick", nick, identityErrors.nick),
                      )}
                      aria-describedby={identityErrors.nick ? "nick-error" : undefined}
                    />
                    <FieldError
                      id="nick-error"
                      message={visibleError("nick", nick, identityErrors.nick)}
                    />
                  </label>

                  <label className="block" htmlFor="onboarding-alt-nicks">
                    <span className="mb-1.5 block text-[13px] font-medium text-[var(--text-secondary)]">
                      备用昵称 <span className="text-[var(--text-quaternary)]">可选</span>
                    </span>
                    <input
                      id="onboarding-alt-nicks"
                      className="field h-10 font-mono text-[14px]"
                      value={altNickInput}
                      onChange={(event) => setAltNickInput(event.target.value)}
                      placeholder={`${nick.trim() || "nick"}_ ${nick.trim() || "nick"}__`}
                      spellCheck={false}
                      autoCapitalize="none"
                    />
                    <p className="mt-1.5 text-[12px] leading-5 text-[var(--text-tertiary)]">
                      逗号、空格或换行分隔。留空时自动使用{" "}
                      <span className="font-mono">
                        {nick.trim() || "nick"}_
                      </span>{" "}
                      与{" "}
                      <span className="font-mono">
                        {nick.trim() || "nick"}__
                      </span>
                      。
                    </p>
                  </label>

                  <label className="block" htmlFor="onboarding-username">
                    <span className="mb-1.5 block text-[13px] font-medium text-[var(--text-secondary)]">
                      Username / Ident <span className="text-[var(--red)]">*</span>
                    </span>
                    <input
                      id="onboarding-username"
                      className="field h-10 font-mono text-[14px]"
                      value={username}
                      onChange={(event) => setUsername(event.target.value)}
                      onBlur={() => touch("username")}
                      placeholder="shimeng"
                      spellCheck={false}
                      autoCapitalize="none"
                      aria-invalid={Boolean(
                        visibleError("username", username, identityErrors.username),
                      )}
                      aria-describedby={
                        identityErrors.username ? "username-error" : undefined
                      }
                    />
                    <FieldError
                      id="username-error"
                      message={visibleError(
                        "username",
                        username,
                        identityErrors.username,
                      )}
                    />
                  </label>

                  <label className="block" htmlFor="onboarding-realname">
                    <span className="mb-1.5 block text-[13px] font-medium text-[var(--text-secondary)]">
                      Real Name <span className="text-[var(--red)]">*</span>
                    </span>
                    <input
                      id="onboarding-realname"
                      className="field h-10 text-[14px]"
                      value={realname}
                      onChange={(event) => setRealname(event.target.value)}
                      onBlur={() => touch("realname")}
                      placeholder="你的真实姓名或公开称呼"
                      aria-invalid={Boolean(
                        visibleError("realname", realname, identityErrors.realname),
                      )}
                      aria-describedby={
                        identityErrors.realname ? "realname-error" : undefined
                      }
                    />
                    <FieldError
                      id="realname-error"
                      message={visibleError(
                        "realname",
                        realname,
                        identityErrors.realname,
                      )}
                    />
                  </label>
                </div>

                <div className="mt-6 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-4">
                  <div className="flex items-center gap-2 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--text-tertiary)]">
                    <User className="h-3.5 w-3.5" />
                    身份预览
                  </div>
                  <div className="mt-3 flex items-start gap-3">
                    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[var(--accent-soft)] text-[13px] font-semibold uppercase text-[var(--accent)]">
                      {(nick.trim() || "?").slice(0, 1)}
                    </span>
                    <div className="min-w-0">
                      <div className="break-words text-[14px] font-semibold text-[var(--text-primary)]">
                        {nick.trim() || "未设置昵称"}
                      </div>
                      <div className="mt-0.5 break-words font-mono text-[12.5px] leading-5 text-[var(--text-tertiary)]">
                        {username.trim() || "username"} · {realname.trim() || "Real Name"}
                      </div>
                      <div className="mt-1 break-words text-[12px] leading-5 text-[var(--text-quaternary)]">
                        备用昵称：{altNickSummary}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            ) : null}

            {safeStep === 2 ? (
              <div>
                <StepHeading
                  step={2}
                  title="配置身份验证"
                  description="身份验证可以保护昵称并完成网络登录。服务器密码独立于下方认证方式，可同时使用。"
                />

                <div className="mt-7 space-y-5">
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <KeyRound className="h-4 w-4 text-[var(--text-tertiary)]" />
                      <h3 className="text-[15px] font-semibold text-[var(--text-primary)]">
                        服务器密码
                      </h3>
                      <span className="rounded bg-[var(--bg-hover)] px-1.5 py-0.5 text-[11px] text-[var(--text-tertiary)]">
                        可选
                      </span>
                    </div>
                    <label className="mt-4 block" htmlFor="onboarding-server-password">
                      <span className="mb-1.5 block text-[13px] font-medium text-[var(--text-secondary)]">
                        Server Password
                      </span>
                      <input
                        id="onboarding-server-password"
                        className="field h-10"
                        type="password"
                        value={serverPassword}
                        onChange={(event) => setServerPassword(event.target.value)}
                        placeholder="未设置则留空"
                        autoComplete="new-password"
                      />
                      <p className="mt-1.5 text-[12px] leading-5 text-[var(--text-tertiary)]">
                        用于在连接注册阶段向服务器提供密码，与 SASL 或 NickServ 无关。
                      </p>
                    </label>
                  </div>

                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-4">
                    <label className="block" htmlFor="onboarding-auth-method">
                      <span className="mb-1.5 block text-[13px] font-medium text-[var(--text-secondary)]">
                        认证方式
                      </span>
                      <select
                        id="onboarding-auth-method"
                        className="field h-10"
                        value={auth}
                        onChange={(event) =>
                          setAuth(event.target.value as AuthChoice)
                        }
                      >
                        {AUTH_OPTIONS.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label} — {option.detail}
                          </option>
                        ))}
                      </select>
                    </label>

                    {auth === "sasl_plain" ? (
                      <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
                        <label className="block" htmlFor="onboarding-sasl-account">
                          <span className="mb-1.5 block text-[13px] font-medium text-[var(--text-secondary)]">
                            SASL 账号 <span className="text-[var(--red)]">*</span>
                          </span>
                          <input
                            id="onboarding-sasl-account"
                            className="field h-10 font-mono text-[14px]"
                            value={saslAccount}
                            onChange={(event) => setSaslAccount(event.target.value)}
                            onBlur={() => touch("saslAccount")}
                            placeholder="account"
                            spellCheck={false}
                            autoCapitalize="none"
                            autoComplete="username"
                            aria-invalid={Boolean(
                              visibleError(
                                "saslAccount",
                                saslAccount,
                                authErrors.saslAccount,
                              ),
                            )}
                            aria-describedby={
                              authErrors.saslAccount
                                ? "sasl-account-error"
                                : undefined
                            }
                          />
                          <FieldError
                            id="sasl-account-error"
                            message={visibleError(
                              "saslAccount",
                              saslAccount,
                              authErrors.saslAccount,
                            )}
                          />
                        </label>
                        <label className="block" htmlFor="onboarding-sasl-password">
                          <span className="mb-1.5 block text-[13px] font-medium text-[var(--text-secondary)]">
                            SASL 密码 <span className="text-[var(--red)]">*</span>
                          </span>
                          <input
                            id="onboarding-sasl-password"
                            className="field h-10"
                            type="password"
                            value={saslPassword}
                            onChange={(event) => setSaslPassword(event.target.value)}
                            onBlur={() => touch("saslPassword")}
                            placeholder="保存在 macOS Keychain"
                            autoComplete="new-password"
                            aria-invalid={Boolean(
                              visibleError(
                                "saslPassword",
                                saslPassword,
                                authErrors.saslPassword,
                              ),
                            )}
                            aria-describedby={
                              authErrors.saslPassword
                                ? "sasl-password-error"
                                : undefined
                            }
                          />
                          <FieldError
                            id="sasl-password-error"
                            message={visibleError(
                              "saslPassword",
                              saslPassword,
                              authErrors.saslPassword,
                            )}
                          />
                        </label>
                      </div>
                    ) : null}

                    {auth === "sasl_external" ? (
                      <div className="mt-5">
                        <label className="block" htmlFor="onboarding-client-cert">
                          <span className="mb-1.5 block text-[13px] font-medium text-[var(--text-secondary)]">
                            客户端证书 PEM 路径{" "}
                            <span className="text-[var(--red)]">*</span>
                          </span>
                          <div className="flex flex-col gap-2 sm:flex-row">
                            <input
                              id="onboarding-client-cert"
                              className="field h-10 min-w-0 flex-1 font-mono text-[14px]"
                              value={clientCertPath}
                              onChange={(event) =>
                                setClientCertPath(event.target.value)
                              }
                              onBlur={() => touch("clientCertPath")}
                              placeholder="/Users/you/.config/nexus/client.pem"
                              spellCheck={false}
                              autoCapitalize="none"
                              aria-invalid={Boolean(
                                visibleError(
                                  "clientCertPath",
                                  clientCertPath,
                                  authErrors.clientCertPath,
                                ),
                              )}
                              aria-describedby={
                                authErrors.clientCertPath
                                  ? "client-cert-error"
                                  : undefined
                              }
                            />
                            <button
                              type="button"
                              className="ui-text-button h-10 shrink-0 justify-center px-3.5"
                              onClick={() => void chooseCertificate()}
                            >
                              <FolderOpen className="h-4 w-4" />
                              选择文件…
                            </button>
                          </div>
                          <FieldError
                            id="client-cert-error"
                            message={visibleError(
                              "clientCertPath",
                              clientCertPath,
                              authErrors.clientCertPath,
                            )}
                          />
                        </label>
                        {certPickerError ? (
                          <p className="mt-1.5 text-[12px] leading-5 text-[var(--orange)]">
                            {certPickerError}
                          </p>
                        ) : null}
                        <p className="mt-2 text-[12px] leading-5 text-[var(--text-tertiary)]">
                          SASL EXTERNAL 不需要密码。选择器不可用时，可直接粘贴证书路径。
                        </p>
                      </div>
                    ) : null}

                    {auth === "nick_serv" ? (
                      <label
                        className="mt-5 block"
                        htmlFor="onboarding-nickserv-password"
                      >
                        <span className="mb-1.5 block text-[13px] font-medium text-[var(--text-secondary)]">
                          NickServ 密码 <span className="text-[var(--red)]">*</span>
                        </span>
                        <input
                          id="onboarding-nickserv-password"
                          className="field h-10"
                          type="password"
                          value={nickPassword}
                          onChange={(event) => setNickPassword(event.target.value)}
                          onBlur={() => touch("nickPassword")}
                          placeholder="保存在 macOS Keychain"
                          autoComplete="new-password"
                          aria-invalid={Boolean(
                            visibleError(
                              "nickPassword",
                              nickPassword,
                              authErrors.nickPassword,
                            ),
                          )}
                          aria-describedby={
                            authErrors.nickPassword
                              ? "nickserv-password-error"
                              : undefined
                          }
                        />
                        <FieldError
                          id="nickserv-password-error"
                          message={visibleError(
                            "nickPassword",
                            nickPassword,
                            authErrors.nickPassword,
                          )}
                        />
                        <p className="mt-1.5 text-[12px] leading-5 text-[var(--text-tertiary)]">
                          连接成功后通过 NickServ IDENTIFY 登录昵称。
                        </p>
                      </label>
                    ) : null}

                    {auth === "none" ? (
                      <div className="mt-5 flex items-start gap-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-hover)] px-4 py-3 text-[13px] leading-5 text-[var(--text-tertiary)]">
                        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                        <span>
                          不使用身份验证也可以连接。昵称可能被他人占用，部分频道也可能限制发言。
                        </span>
                      </div>
                    ) : null}
                  </div>

                  <div className="flex items-start gap-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-4 py-3">
                    <Lock className="mt-0.5 h-4 w-4 shrink-0 text-[var(--green)]" />
                    <p className="text-[12.5px] leading-5 text-[var(--text-tertiary)]">
                      所有密码通过 macOS Keychain 保存，不写入 SQLite、配置文件或前端持久化状态。
                      客户端证书路径保存在本地网络配置中。
                    </p>
                  </div>
                </div>
              </div>
            ) : null}

            {safeStep === 3 ? (
              <div>
                <StepHeading
                  step={3}
                  title="频道、编码与连接"
                  description="设置连接后自动加入的频道，并确认编码、代理与翻译偏好。连接测试为可选步骤。"
                />

                <div className="mt-7 space-y-5">
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-4">
                    <label className="block" htmlFor="onboarding-autojoin">
                      <span className="flex items-center gap-2 text-[13px] font-medium text-[var(--text-secondary)]">
                        <Hash className="h-4 w-4" />
                        自动加入频道
                      </span>
                      <textarea
                        id="onboarding-autojoin"
                        className="field mt-2.5 min-h-[76px] resize-y py-2.5 leading-6"
                        value={autoJoinInput}
                        onChange={(event) => setAutoJoinInput(event.target.value)}
                        placeholder={"#rust, #linux\n#debian"}
                        spellCheck={false}
                      />
                    </label>
                    <p className="mt-1.5 text-[12px] leading-5 text-[var(--text-tertiary)]">
                      使用逗号、空格或换行分隔。裸频道名会自动补上 #，重复频道会忽略大小写去重。
                    </p>
                    <div className="mt-3 flex flex-wrap gap-2" aria-live="polite">
                      {parsedAutoJoin.length === 0 ? (
                        <span className="text-[12px] text-[var(--text-quaternary)]">
                          尚未添加自动加入频道
                        </span>
                      ) : (
                        parsedAutoJoin.map((channel) => (
                          <span
                            key={channel}
                            className="max-w-full break-all rounded-md border border-[var(--border-subtle)] bg-[var(--bg-hover)] px-2 py-1 font-mono text-[12px] text-[var(--text-secondary)]"
                          >
                            {channel}
                          </span>
                        ))
                      )}
                    </div>
                  </div>

                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-4">
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <label className="block" htmlFor="onboarding-encoding">
                        <span className="mb-1.5 block text-[13px] font-medium text-[var(--text-secondary)]">
                          连接编码（Encoding）
                        </span>
                        <select
                          id="onboarding-encoding"
                          className="field h-10"
                          value={encoding}
                          onChange={(event) =>
                            setEncoding(normalizeEncoding(event.target.value))
                          }
                          aria-invalid={Boolean(channelErrors.encoding)}
                        >
                          {ENCODINGS.map((entry) => (
                            <option key={entry} value={entry}>
                              {entry}
                            </option>
                          ))}
                        </select>
                        <FieldError
                          id="encoding-error"
                          message={channelErrors.encoding ?? null}
                        />
                      </label>
                      <label className="block" htmlFor="onboarding-proxy">
                        <span className="mb-1.5 block text-[13px] font-medium text-[var(--text-secondary)]">
                          代理
                        </span>
                        <select
                          id="onboarding-proxy"
                          className="field h-10"
                          value={proxyId}
                          onChange={(event) => setProxyId(event.target.value)}
                          disabled={proxiesLoading}
                        >
                          <option value="">
                            {proxiesLoading ? "正在加载代理…" : "直连（不使用代理）"}
                          </option>
                          {enabledProxies.map((proxy) => (
                            <option key={proxy.id} value={proxy.id}>
                              {proxy.host}:{proxy.port} · {proxy.kind.toUpperCase()}
                            </option>
                          ))}
                        </select>
                        <p className="mt-1.5 break-words text-[12px] leading-5 text-[var(--text-tertiary)]">
                          {proxyLoadError
                            ? `代理列表加载失败：${proxyLoadError}`
                            : enabledProxies.length === 0
                              ? "尚未配置启用的代理，可在设置 → 网络中新增。"
                              : "仅显示已启用的代理。"}
                        </p>
                      </label>
                    </div>

                    <div className="mt-4 flex flex-col gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-hover)] px-4 py-3 sm:flex-row sm:items-center">
                      <div className="min-w-0 flex-1">
                        <div className="text-[13px] font-medium text-[var(--text-primary)]">
                          连接测试
                        </div>
                        <div className="mt-0.5 break-words text-[12px] leading-5 text-[var(--text-tertiary)]">
                          验证 {host.trim() || "服务器"}:{port} 的{" "}
                          {tls ? "TLS" : "TCP"} 可达性
                          {proxyId ? "与代理路径" : ""}。不会保存任何设置。
                        </div>
                      </div>
                      <button
                        type="button"
                        className="ui-text-button h-9 shrink-0 justify-center px-3.5"
                        disabled={
                          testing ||
                          !host.trim() ||
                          !Number.isInteger(port) ||
                          port < 1 ||
                          port > 65535
                        }
                        onClick={() => void testConnection()}
                      >
                        {testing ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <Wifi className="h-4 w-4" />
                        )}
                        {testing ? "测试中…" : "测试连接"}
                      </button>
                    </div>

                    {testResult ? (
                      <div
                        role="status"
                        className="mt-3 flex items-start gap-2 rounded-lg border border-[var(--green)]/25 bg-[var(--accent-softer)] px-4 py-3 text-[12.5px] leading-5 text-[var(--green)]"
                      >
                        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                        <span className="break-words">
                          连接正常 · {testResult.latencyMs} ms ·{" "}
                          {testResult.tls ? "TLS" : "明文"} ·{" "}
                          {testResult.proxy ? "经代理" : "直连"}
                        </span>
                      </div>
                    ) : null}
                    {testError ? (
                      <div
                        role="alert"
                        className="mt-3 flex items-start gap-2 rounded-lg border border-[var(--red)]/20 bg-[var(--bg-message-mention)] px-4 py-3 text-[12.5px] leading-5 text-[var(--red)]"
                      >
                        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                        <span className="break-words">连接测试失败：{testError}</span>
                      </div>
                    ) : null}
                  </div>

                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <Languages className="h-4 w-4 text-[var(--text-tertiary)]" />
                      <h3 className="text-[15px] font-semibold text-[var(--text-primary)]">
                        翻译
                      </h3>
                      <span className="rounded bg-[var(--bg-hover)] px-1.5 py-0.5 text-[11px] text-[var(--text-tertiary)]">
                        可选
                      </span>
                      <div className="ml-auto">
                        <Switch
                          checked={autoTranslate}
                          onCheckedChange={setAutoTranslate}
                          label="自动翻译新消息"
                        />
                      </div>
                    </div>
                    <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <label className="block" htmlFor="onboarding-target-lang">
                        <span className="mb-1.5 block text-[13px] font-medium text-[var(--text-secondary)]">
                          目标语言
                        </span>
                        <select
                          id="onboarding-target-lang"
                          className="field h-10"
                          value={targetLang}
                          onChange={(event) => setTargetLang(event.target.value)}
                          disabled={!autoTranslate}
                        >
                          {TARGET_LANGUAGES.map((language) => (
                            <option key={language.value} value={language.value}>
                              {language.label}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="block" htmlFor="onboarding-provider">
                        <span className="mb-1.5 block text-[13px] font-medium text-[var(--text-secondary)]">
                          翻译服务
                        </span>
                        <select
                          id="onboarding-provider"
                          className="field h-10"
                          value={providerId}
                          onChange={(event) => setProviderId(event.target.value)}
                          disabled={!autoTranslate}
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
                    <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] leading-5 text-[var(--text-tertiary)]">
                      <span>
                        {autoTranslate
                          ? `新消息自动翻译为${languageLabel(targetLang)}`
                          : "自动翻译已关闭，可稍后在设置中开启"}
                      </span>
                      {provider ? (
                        <>
                          <span className="text-[var(--border-strong)]">·</span>
                          <span className="inline-flex items-center gap-1.5">
                            <span
                              className="progress-dot"
                              data-status={
                                providerHealth[provider.id]?.status ?? "unknown"
                              }
                            />
                            {provider.name} ·{" "}
                            {providerHealth[provider.id]?.message ?? "尚未测试连接"}
                            {provider.hasSecret ? " · Key 已配置" : ""}
                          </span>
                        </>
                      ) : null}
                    </div>
                  </div>

                  <div className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]">
                    <div className="border-b border-[var(--border-subtle)] px-4 py-3.5">
                      <div className="flex items-center gap-2">
                        <ShieldCheck className="h-4 w-4 text-[var(--text-tertiary)]" />
                        <h3 className="text-[15px] font-semibold text-[var(--text-primary)]">
                          连接摘要
                        </h3>
                      </div>
                      <p className="mt-1 text-[12px] leading-5 text-[var(--text-tertiary)]">
                        完成前请确认以下设置。网络、身份与认证参数会保存在本机。
                      </p>
                    </div>
                    {summaryRows.map((row) => (
                      <div
                        key={row.label}
                        className="grid grid-cols-[82px_minmax(0,1fr)] items-start gap-3 border-b border-[var(--border-subtle)] px-4 py-3 last:border-b-0"
                      >
                        <span className="pt-0.5 text-[12px] font-medium text-[var(--text-tertiary)]">
                          {row.label}
                        </span>
                        <span className="min-w-0 whitespace-pre-wrap break-words text-[13px] leading-5 text-[var(--text-primary)] [overflow-wrap:anywhere]">
                          {row.value}
                        </span>
                      </div>
                    ))}
                  </div>

                  {existingServer ? (
                    <div className="rounded-lg border border-[var(--accent-border)] bg-[var(--accent-softer)] px-4 py-3 text-[12.5px] leading-5 text-[var(--accent)]">
                      该网络已存在。完成后将更新配置并切换到{" "}
                      {existingServer.config.name}；若尚未连接则自动连接。
                    </div>
                  ) : null}

                  {error ? (
                    <div
                      role="alert"
                      className="flex items-start gap-2 rounded-lg border border-[var(--red)]/20 bg-[var(--bg-message-mention)] px-4 py-3 text-[13px] leading-5 text-[var(--red)]"
                    >
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                      <span className="break-words">{error}</span>
                    </div>
                  ) : null}
                </div>
              </div>
            ) : null}
          </div>
        </div>

        <footer className="flex min-h-[68px] flex-none items-center border-t border-[var(--border-subtle)] px-5 sm:px-8">
          <button
            type="button"
            className={
              safeStep === 0
                ? "ui-text-button invisible h-9"
                : "ui-text-button h-9 disabled:opacity-45"
            }
            data-variant="ghost"
            aria-hidden={safeStep === 0 || undefined}
            tabIndex={safeStep === 0 ? -1 : undefined}
            disabled={safeStep === 0 || finishing}
            onClick={() => setStep(Math.max(0, safeStep - 1))}
          >
            <ArrowLeft className="h-4 w-4" />
            返回
          </button>

          <div className="ml-auto flex items-center gap-3">
            <span className="hidden text-[12px] text-[var(--text-quaternary)] md:inline">
              {!canContinue
                ? "请完成本页必填项"
                : safeStep === 2
                ? "密码仅保存在 macOS Keychain"
                : "网络配置保存在本机"}
            </span>
            {safeStep < 3 ? (
              <button
                type="button"
                className="ui-text-button h-9 px-4 disabled:opacity-45"
                data-variant="primary"
                disabled={!canContinue || finishing}
                onClick={() => {
                  setError(null);
                  setStep(safeStep + 1);
                }}
              >
                继续
                <ArrowRight className="h-4 w-4" />
              </button>
            ) : (
              <button
                type="button"
                className="ui-text-button h-9 px-4 disabled:opacity-45"
                data-variant="primary"
                disabled={finishing || !canContinue || !allStepsValid}
                onClick={() => void finish()}
              >
                {finishing ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Sparkles className="h-4 w-4" />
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
