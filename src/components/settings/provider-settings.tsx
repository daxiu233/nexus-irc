import { useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import {
  CheckCircle2,
  CircleAlert,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Star,
  StarOff,
  TestTube2,
  Trash2,
  X,
} from "lucide-react";
import {
  SettingsGroup,
  SettingsHint,
  SettingsPageHeader,
  SettingsRow,
} from "@/components/settings/settings-controls";
import { Switch } from "@/components/ui/switch";
import { errorMessage } from "@/lib/errors";
import {
  needsInsecureHttpOptIn,
  providerBaseUrlLabel,
  providerBaseUrlPlaceholder,
  providerInitial,
  providerKindDescription,
  providerKindLabel,
  providerModelPlaceholder,
  providerRequiresApiKey,
  providerRequiresBaseUrl,
  providerUsesApiKey,
  providerUsesModels,
} from "@/lib/provider";
import * as api from "@/services/api";
import { useAppStore } from "@/stores/app-store";
import { useChatStore } from "@/stores/chat-store";
import type { ProviderConfig, ProviderInput, ProviderKind } from "@/types/ipc";

const PROVIDER_KINDS: { value: ProviderKind; label: string }[] = [
  { value: "deep_l", label: "DeepL" },
  { value: "google_cloud", label: "Google Cloud Translation" },
  { value: "open_ai", label: "OpenAI" },
  { value: "open_ai_compatible", label: "OpenAI Compatible" },
  { value: "ollama", label: "Ollama" },
  { value: "libre_translate", label: "LibreTranslate" },
];

interface ProviderFormState {
  name: string;
  kind: ProviderKind;
  baseUrl: string;
  model: string;
  enabled: boolean;
  isDefault: boolean;
  isFallback: boolean;
  allowInsecureHttp: boolean;
}

function formFromProvider(provider: ProviderConfig | null): ProviderFormState {
  if (!provider) {
    return {
      name: "",
      kind: "open_ai_compatible",
      baseUrl: "",
      model: "",
      enabled: true,
      isDefault: false,
      isFallback: false,
      allowInsecureHttp: false,
    };
  }
  return {
    name: provider.name,
    kind: provider.kind,
    baseUrl: provider.baseUrl ?? "",
    model: provider.model ?? "",
    enabled: provider.enabled,
    isDefault: provider.isDefault,
    isFallback: provider.isFallback,
    allowInsecureHttp: provider.config?.allowInsecureHttp === true,
  };
}

function ProviderFormDialog({
  open,
  provider,
  onOpenChange,
}: {
  open: boolean;
  provider: ProviderConfig | null;
  onOpenChange: (open: boolean) => void;
}) {
  const upsertProvider = useChatStore((state) => state.upsertProvider);
  const pushToast = useAppStore((state) => state.pushToast);
  const [form, setForm] = useState<ProviderFormState>(() => formFromProvider(provider));
  const [secret, setSecret] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setForm(formFromProvider(provider));
    setSecret("");
    setSaving(false);
    setError(null);
    setModels([]);
    setLoadingModels(false);
    setModelsError(null);
  }, [open, provider]);

  useEffect(() => {
    setModels([]);
    setModelsError(null);
  }, [form.kind, form.baseUrl, secret]);

  const update = <K extends keyof ProviderFormState>(
    key: K,
    value: ProviderFormState[K],
  ) => {
    setForm((current) => {
      const next = { ...current, [key]: value };
      if (key === "isDefault" && value === true) next.isFallback = false;
      if (key === "isFallback" && value === true) next.isDefault = false;
      if (key === "kind") {
        next.baseUrl = "";
        next.model = "";
        next.allowInsecureHttp = false;
      }
      return next;
    });
    if (key === "kind") {
      setSecret("");
      setModels([]);
      setModelsError(null);
    }
  };

  const usesModels = providerUsesModels(form.kind);
  const usesApiKey = providerUsesApiKey(form.kind);
  const requiresApiKey = providerRequiresApiKey(form.kind);
  const hasStoredSecret = Boolean(provider?.hasSecret && provider.kind === form.kind);
  const hasUsableSecret = Boolean(secret.trim()) || hasStoredSecret;
  const canFetchModels =
    usesModels &&
    (!providerRequiresBaseUrl(form.kind) || Boolean(form.baseUrl.trim())) &&
    (!requiresApiKey || hasUsableSecret);

  const fetchModels = async () => {
    if (!canFetchModels || loadingModels) return;
    setLoadingModels(true);
    setModelsError(null);
    setModels([]);
    try {
      const fetched = await api.listProviderModels({
        id: provider?.id ?? null,
        kind: form.kind,
        baseUrl: form.baseUrl.trim() || null,
        secret: secret.trim() || null,
        config: {
          ...(provider?.config ?? {}),
          allowInsecureHttp: form.allowInsecureHttp,
        },
      });
      setModels(fetched);
      if (fetched.length === 1) {
        update("model", fetched[0]);
      }
      pushToast(`已获取 ${fetched.length} 个模型`, "success");
    } catch (fetchError) {
      setModelsError(errorMessage(fetchError));
    } finally {
      setLoadingModels(false);
    }
  };

  const save = async () => {
    if (saving) return;
    if (providerRequiresBaseUrl(form.kind) && !form.baseUrl.trim()) {
      setError("请填写 API 地址");
      return;
    }
    if (form.kind === "open_ai_compatible" && !form.model.trim()) {
      setError("请填写模型名称，或先获取模型");
      return;
    }
    if (requiresApiKey && !hasStoredSecret && !secret.trim()) {
      setError("请填写 API Key");
      return;
    }
    const name = form.name.trim() || providerKindLabel(form.kind);
    setSaving(true);
    setError(null);
    try {
      const input: ProviderInput = {
        id: provider?.id ?? null,
        kind: form.kind,
        name,
        baseUrl: form.baseUrl.trim() || null,
        model: usesModels ? form.model.trim() || null : null,
        enabled: form.enabled,
        isDefault: form.isDefault,
        isFallback: form.isFallback,
        config: {
          ...(provider?.config ?? {}),
          allowInsecureHttp: form.allowInsecureHttp,
        },
      };
      const saved = await api.saveProvider(input);
      if (usesApiKey && secret.trim()) {
        await api.setProviderSecret(saved.id, secret.trim());
      }
      upsertProvider({
        ...saved,
        hasSecret: saved.hasSecret || (usesApiKey && Boolean(secret.trim())),
      });
      pushToast(provider ? "翻译服务已更新" : "翻译服务已添加", "success");
      onOpenChange(false);
    } catch (saveError) {
      setError(errorMessage(saveError));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog-content fixed left-1/2 top-1/2 z-[88] max-h-[86vh] w-[min(560px,calc(100vw-48px))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-[13px] border border-[var(--border)] bg-[var(--bg-elevated)] p-0 shadow-[var(--shadow-dialog)]">
          <div className="flex items-start gap-3 border-b border-[var(--border-subtle)] px-5 py-4">
            <div className="min-w-0 flex-1">
              <Dialog.Title className="text-[15px] font-semibold text-[var(--text-primary)]">
                {provider ? "编辑翻译服务" : "添加翻译服务"}
              </Dialog.Title>
              <Dialog.Description className="mt-1 text-[12px] leading-5 text-[var(--text-tertiary)]">
                API Key 会保存到系统凭据存储，不会写入偏好设置或日志。
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button type="button" className="ui-icon-button h-6 w-6" aria-label="关闭">
                <X className="h-3.5 w-3.5" />
              </button>
            </Dialog.Close>
          </div>

          <div className="space-y-4 px-5 py-4">
            <div className="grid grid-cols-2 gap-3">
              <label className="block">
                <span className="mb-1.5 block text-[12px] font-medium text-[var(--text-secondary)]">
                  名称
                </span>
                <input
                  className="field"
                  value={form.name}
                  onChange={(event) => update("name", event.target.value)}
                  placeholder={providerKindLabel(form.kind)}
                  autoFocus
                />
              </label>
              <label className="block">
                <span className="mb-1.5 block text-[12px] font-medium text-[var(--text-secondary)]">
                  服务类型
                </span>
                <select
                  className="field"
                  value={form.kind}
                  onChange={(event) => update("kind", event.target.value as ProviderKind)}
                >
                  {PROVIDER_KINDS.map((kind) => (
                    <option key={kind.value} value={kind.value}>
                      {kind.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <p className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-hover)] px-3 py-2 text-[12px] leading-5 text-[var(--text-tertiary)]">
              {providerKindDescription(form.kind)}
            </p>

            <label className="block">
              <span className="mb-1.5 block text-[12px] font-medium text-[var(--text-secondary)]">
                {providerBaseUrlLabel(form.kind)}
                {providerRequiresBaseUrl(form.kind) ? (
                  <span className="text-[var(--red)]"> *</span>
                ) : (
                  <span className="text-[var(--text-quaternary)]"> · 可选</span>
                )}
              </span>
              <input
                className="field h-9 font-mono text-[13px]"
                value={form.baseUrl}
                onChange={(event) => update("baseUrl", event.target.value)}
                placeholder={providerBaseUrlPlaceholder(form.kind)}
                spellCheck={false}
              />
            </label>

            {usesModels ? (
              <div className="space-y-2">
                <label className="block">
                  <span className="mb-1.5 block text-[12px] font-medium text-[var(--text-secondary)]">
                    模型
                    {form.kind === "open_ai_compatible" ? (
                      <span className="text-[var(--red)]"> *</span>
                    ) : (
                      <span className="text-[var(--text-quaternary)]"> · 可选</span>
                    )}
                  </span>
                  <div className="flex gap-2">
                    <input
                      className="field h-9 min-w-0 flex-1 font-mono text-[13px]"
                      value={form.model}
                      onChange={(event) => update("model", event.target.value)}
                      placeholder={providerModelPlaceholder(form.kind)}
                      spellCheck={false}
                    />
                    <button
                      type="button"
                      className="ui-text-button h-9 shrink-0 px-3 text-[11px]"
                      disabled={!canFetchModels || loadingModels}
                      onClick={() => void fetchModels()}
                    >
                      {loadingModels ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="h-3.5 w-3.5" />
                      )}
                      {loadingModels ? "获取中…" : "获取模型"}
                    </button>
                  </div>
                </label>
                {models.length > 0 ? (
                  <select
                    className="field h-9 text-[13px]"
                    value={models.includes(form.model) ? form.model : ""}
                    onChange={(event) => update("model", event.target.value)}
                    aria-label="选择获取到的模型"
                  >
                    <option value="">选择已获取的模型…</option>
                    {models.map((model) => (
                      <option key={model} value={model}>
                        {model}
                      </option>
                    ))}
                  </select>
                ) : null}
                {modelsError ? (
                  <p className="break-words text-[12px] leading-5 text-[var(--red)]">
                    {modelsError}
                  </p>
                ) : (
                  <p className="text-[12px] leading-5 text-[var(--text-tertiary)]">
                    {requiresApiKey && !hasUsableSecret
                      ? "填写 API Key 后可获取模型；也可以手动输入。"
                      : "支持 OpenAI /models 或 Ollama /api/tags；获取失败时仍可手动输入。"}
                  </p>
                )}
              </div>
            ) : null}

            {usesApiKey ? (
              <label className="block">
                <span className="mb-1.5 block text-[12px] font-medium text-[var(--text-secondary)]">
                  API Key
                  {requiresApiKey ? (
                    <span className="text-[var(--red)]"> *</span>
                  ) : (
                    <span className="text-[var(--text-quaternary)]"> · 可选</span>
                  )}
                  {hasStoredSecret ? (
                    <span className="text-[var(--green)]"> · 已保存</span>
                  ) : null}
                </span>
                <input
                  className="field h-9 font-mono text-[13px]"
                  type="password"
                  value={secret}
                  onChange={(event) => setSecret(event.target.value)}
                  placeholder={
                    hasStoredSecret
                      ? "留空则保留现有 Key"
                      : requiresApiKey
                        ? "必填"
                        : "可选"
                  }
                  autoComplete="off"
                  spellCheck={false}
                />
                <p className="mt-1 text-[12px] leading-5 text-[var(--text-tertiary)]">
                  {requiresApiKey
                    ? "必填，保存在 macOS Keychain。"
                    : "可选；公共实例或私有部署要求时填写。"}
                </p>
              </label>
            ) : (
              <p className="text-[12px] leading-5 text-[var(--text-tertiary)]">
                Ollama 本地服务不需要 API Key。
              </p>
            )}

            <div className="rounded-lg border border-[var(--border-subtle)]">
              <div className="flex items-center justify-between px-3 py-2">
                <span className="text-[13px] text-[var(--text-primary)]">启用服务</span>
                <Switch
                  checked={form.enabled}
                  onCheckedChange={(value) => update("enabled", value)}
                  label="启用服务"
                />
              </div>
              <div className="flex items-center justify-between border-t border-[var(--border-subtle)] px-3 py-2">
                <span className="text-[13px] text-[var(--text-primary)]">设为默认服务</span>
                <Switch
                  checked={form.isDefault}
                  onCheckedChange={(value) => update("isDefault", value)}
                  label="设为默认服务"
                />
              </div>
              <div className="flex items-center justify-between border-t border-[var(--border-subtle)] px-3 py-2">
                <span className="text-[13px] text-[var(--text-primary)]">失败时作为备用</span>
                <Switch
                  checked={form.isFallback}
                  onCheckedChange={(value) => update("isFallback", value)}
                  label="失败时作为备用"
                />
              </div>
            </div>

            {needsInsecureHttpOptIn(form.kind, form.baseUrl) ? (
              <div className="flex items-start justify-between gap-3 rounded-lg border border-[var(--red)]/20 px-3 py-2">
                <span className="text-[12px] leading-5 text-[var(--text-secondary)]">
                  这是远程的 HTTP 地址：API Key 和消息内容会以明文传输。仅在你信任这段网络时开启。
                </span>
                <Switch
                  checked={form.allowInsecureHttp}
                  onCheckedChange={(value) => update("allowInsecureHttp", value)}
                  label="允许不安全的 HTTP"
                />
              </div>
            ) : null}

            {error ? (
              <div className="flex items-start gap-2 rounded-md border border-[var(--red)]/20 bg-[var(--bg-message-mention)] px-3 py-2 text-[12px] leading-5 text-[var(--red)]">
                <CircleAlert className="mt-0.5 h-3 w-3 shrink-0" />
                <span className="break-words">{error}</span>
              </div>
            ) : null}
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-hover)] px-5 py-3">
            <Dialog.Close asChild>
              <button type="button" className="ui-text-button" data-variant="ghost">
                取消
              </button>
            </Dialog.Close>
            <button
              type="button"
              className="ui-text-button"
              data-variant="primary"
              disabled={saving}
              onClick={() => void save()}
            >
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
              {saving ? "正在保存…" : "保存服务"}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function providerInput(
  provider: ProviderConfig,
  patch: Partial<Pick<ProviderInput, "enabled" | "isDefault" | "isFallback">>,
): ProviderInput {
  return {
    id: provider.id,
    kind: provider.kind,
    name: provider.name,
    baseUrl: provider.baseUrl,
    model: provider.model,
    enabled: patch.enabled ?? provider.enabled,
    isDefault: patch.isDefault ?? provider.isDefault,
    isFallback: patch.isFallback ?? provider.isFallback,
    config: provider.config,
  };
}

export function ProviderSettings() {
  const providers = useChatStore((state) => state.providers);
  const providerHealth = useChatStore((state) => state.providerHealth);
  const upsertProvider = useChatStore((state) => state.upsertProvider);
  const removeProvider = useChatStore((state) => state.removeProvider);
  const updateProviderHealth = useChatStore((state) => state.updateProviderHealth);
  const pushToast = useAppStore((state) => state.pushToast);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<ProviderConfig | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);

  const testProvider = async (provider: ProviderConfig) => {
    if (testingId) return;
    setTestingId(provider.id);
    try {
      const health = await api.testProvider(provider.id);
      updateProviderHealth(health);
      pushToast(
        `${provider.name}：${health.message ?? (health.status === "ok" ? "连接正常" : "连接失败")}`,
        health.status === "error" ? "error" : "success",
      );
    } catch (error) {
      pushToast(errorMessage(error), "error");
    } finally {
      setTestingId(null);
    }
  };

  const patchProvider = async (
    provider: ProviderConfig,
    patch: Partial<Pick<ProviderInput, "enabled" | "isDefault" | "isFallback">>,
  ) => {
    try {
      const saved = await api.saveProvider(providerInput(provider, patch));
      upsertProvider({ ...saved, hasSecret: provider.hasSecret });
    } catch (error) {
      pushToast(errorMessage(error), "error");
    }
  };

  const deleteProvider = async (provider: ProviderConfig) => {
    if (!window.confirm(`删除翻译服务 “${provider.name}”？`)) return;
    try {
      await api.deleteProvider(provider.id);
      removeProvider(provider.id);
      pushToast("翻译服务已删除", "success");
    } catch (error) {
      pushToast(errorMessage(error), "error");
    }
  };

  return (
    <div>
      <div className="mb-5 flex items-start justify-between gap-6">
        <SettingsPageHeader
          title="AI 服务商"
          description="配置翻译服务、默认服务与失败备用服务。OpenAI、OpenAI Compatible 与 Ollama 可自动获取模型列表。"
        />
        <button
          type="button"
          className="ui-text-button mt-1"
          data-variant="primary"
          onClick={() => {
            setEditing(null);
            setFormOpen(true);
          }}
        >
          <Plus className="h-3.5 w-3.5" />
          添加服务商
        </button>
      </div>

      <SettingsGroup title="已配置服务" description="API Key 使用系统 Keychain 存储，界面只显示是否已配置。">
        {providers.length === 0 ? (
          <div className="px-4 py-10 text-center text-[11.5px] text-[var(--text-tertiary)]">
            还没有翻译服务。添加 DeepL、OpenAI 或本地 Ollama 后即可开始翻译。
          </div>
        ) : (
          providers.map((provider) => {
            const health = providerHealth[provider.id];
            return (
              <div key={provider.id} className="settings-row items-start">
                <span className="provider-logo mt-0.5">
                  {providerInitial(provider.name)}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[12px] font-semibold text-[var(--text-primary)]">
                      {provider.name}
                    </span>
                    {providerKindLabel(provider.kind) !== provider.name ? (
                      <span className="text-[10px] text-[var(--text-tertiary)]">
                        {providerKindLabel(provider.kind)}
                      </span>
                    ) : null}
                    {provider.isDefault ? (
                      <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[8.5px] font-semibold text-[var(--accent)]">
                        默认
                      </span>
                    ) : null}
                    {provider.isFallback ? (
                      <span className="rounded bg-[var(--bg-hover)] px-1.5 py-0.5 text-[8.5px] font-semibold text-[var(--text-secondary)]">
                        备用
                      </span>
                    ) : null}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[9.5px] text-[var(--text-tertiary)]">
                    <span className="max-w-[260px] truncate font-mono">
                      {provider.baseUrl ?? "使用官方默认地址"}
                    </span>
                    {provider.model ? (
                      <span className="font-mono">{provider.model}</span>
                    ) : null}
                    <span className="inline-flex items-center gap-1">
                      <span
                        className="progress-dot"
                        data-status={health?.status ?? "unknown"}
                      />
                      {health?.message ??
                        (health?.status === "ok" ? "可用" : "尚未测试")}
                      {health?.latencyMs != null ? ` · ${health.latencyMs} ms` : ""}
                    </span>
                    <span>{provider.hasSecret ? "API Key 已保存" : "无需 API Key"}</span>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    className="ui-text-button h-6 px-2 text-[10px]"
                    onClick={() => void testProvider(provider)}
                    disabled={testingId === provider.id}
                  >
                    {testingId === provider.id ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <TestTube2 className="h-3 w-3" />
                    )}
                    测试
                  </button>
                  <button
                    type="button"
                    className="ui-icon-button h-6 w-6"
                    aria-label={provider.isDefault ? "已是默认服务" : "设为默认服务"}
                    title={provider.isDefault ? "已是默认服务" : "设为默认服务"}
                    disabled={provider.isDefault}
                    onClick={() => void patchProvider(provider, { isDefault: true })}
                  >
                    {provider.isDefault ? (
                      <Star className="h-3 w-3 fill-current text-[var(--orange)]" />
                    ) : (
                      <StarOff className="h-3 w-3" />
                    )}
                  </button>
                  <button
                    type="button"
                    className="ui-icon-button h-6 w-6"
                    aria-label="编辑服务"
                    title="编辑服务"
                    onClick={() => {
                      setEditing(provider);
                      setFormOpen(true);
                    }}
                  >
                    <Pencil className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    className="ui-icon-button h-6 w-6"
                    aria-label="删除服务"
                    title="删除服务"
                    onClick={() => void deleteProvider(provider)}
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                  <Switch
                    checked={provider.enabled}
                    onCheckedChange={(enabled) =>
                      void patchProvider(provider, { enabled })
                    }
                    label={`${provider.name} 启用状态`}
                    className="ml-1"
                  />
                </div>
              </div>
            );
          })
        )}
      </SettingsGroup>

      <SettingsGroup title="故障转移">
        <SettingsRow
          label="自动切换备用服务"
          description="默认服务失败或超时后，按备用服务顺序重试。当前 Phase 1 使用后端配置。"
          control={
            <span className="inline-flex items-center gap-1 text-[10.5px] text-[var(--green)]">
              <CheckCircle2 className="h-3 w-3" />
              已启用
            </span>
          }
        />
        <SettingsRow
          label="请求失败原因"
          description="错误信息会写入结构化日志；界面只显示可读摘要，不包含 API Key 或请求正文。"
          control={
            <span className="text-[10px] text-[var(--text-tertiary)]">
              脱敏显示
            </span>
          }
        />
      </SettingsGroup>

      <SettingsHint>
        提示：自动故障转移可能把内容发送给第二家服务商。若对隐私敏感，请关闭备用服务或使用本地
        Ollama。
      </SettingsHint>

      <ProviderFormDialog
        open={formOpen}
        provider={editing}
        onOpenChange={setFormOpen}
      />
    </div>
  );
}
