import { useEffect, useState } from "react";
import { Pencil, Plus, Shield, Trash2, X } from "lucide-react";
import * as api from "@/services/api";
import { useAppStore } from "@/stores/app-store";
import { useChatStore } from "@/stores/chat-store";
import { SettingsGroup, SettingsHint } from "@/components/settings/settings-controls";
import { Switch } from "@/components/ui/switch";
import type { ProxyConfig, ProxyInput, ProxyKind } from "@/types/ipc";

const EMPTY_FORM: ProxyInput = {
  id: null,
  kind: "socks5",
  host: "127.0.0.1",
  port: 1080,
  username: null,
  enabled: true,
};

function kindLabel(kind: string): string {
  return kind === "http_connect" ? "HTTP CONNECT" : "SOCKS5";
}

function errorMessage(error: unknown): string {
  if (typeof error === "string") return error;
  if (error && typeof error === "object" && "message" in error) {
    return String(error.message);
  }
  return "操作失败";
}

export function ProxySettings() {
  const servers = useChatStore((state) => state.servers);
  const pushToast = useAppStore((state) => state.pushToast);
  const [proxies, setProxies] = useState<ProxyConfig[]>([]);
  const [editing, setEditing] = useState<ProxyInput | null>(null);
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(true);

  const refresh = async () => {
    try {
      setProxies(await api.listProxies());
    } catch (error) {
      pushToast(errorMessage(error), "error");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void refresh();
  }, []);

  const startCreate = () => {
    setEditing({ ...EMPTY_FORM });
    setPassword("");
  };

  const startEdit = (proxy: ProxyConfig) => {
    setEditing({
      id: proxy.id,
      kind: proxy.kind === "http_connect" ? "http_connect" : "socks5",
      host: proxy.host,
      port: proxy.port,
      username: proxy.username,
      enabled: proxy.enabled,
    });
    setPassword("");
  };

  const save = async () => {
    if (!editing) return;
    const host = editing.host.trim();
    if (!host) {
      pushToast("代理地址不能为空", "error");
      return;
    }
    if (!Number.isFinite(editing.port) || editing.port < 1 || editing.port > 65535) {
      pushToast("代理端口必须在 1–65535 之间", "error");
      return;
    }

    try {
      const saved = await api.saveProxy({
        ...editing,
        host,
        username: editing.username?.trim() || null,
      });
      if (password.trim()) {
        await api.setProxySecret(saved.id, password);
      }
      setEditing(null);
      setPassword("");
      await refresh();
      pushToast("代理配置已保存", "success");
    } catch (error) {
      pushToast(errorMessage(error), "error");
    }
  };

  const remove = async (proxy: ProxyConfig) => {
    try {
      await api.deleteProxy(proxy.id);
      await refresh();
      pushToast("代理已删除", "success");
    } catch (error) {
      pushToast(errorMessage(error), "error");
    }
  };

  const assign = async (serverId: string, proxyId: string) => {
    const server = servers.find((entry) => entry.config.id === serverId);
    if (!server) return;
    try {
      const updated = await api.updateServer({
        ...server.config,
        proxyId: proxyId || null,
      });
      useChatStore.getState().updateServerConfig(updated);
      pushToast(
        proxyId ? "代理已绑定，已连接的网络会自动重连" : "已切换为直连，已连接的网络会自动重连",
        "success",
      );
    } catch (error) {
      pushToast(errorMessage(error), "error");
    }
  };

  return (
    <SettingsGroup
      title="代理服务器"
      description="支持 SOCKS5 和 HTTP CONNECT。密码保存在 macOS Keychain，修改后需重新连接网络。"
    >
      {loading ? (
        <div className="px-4 py-6 text-center text-[12.5px] text-[var(--text-tertiary)]">
          正在读取代理配置…
        </div>
      ) : proxies.length === 0 ? (
        <div className="px-4 py-6 text-center text-[12.5px] text-[var(--text-tertiary)]">
          还没有配置代理。
        </div>
      ) : (
        proxies.map((proxy) => (
          <div key={proxy.id} className="settings-row items-start">
            <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-hover)] text-[var(--text-secondary)]">
              <Shield className="h-4 w-4" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                {kindLabel(proxy.kind)} · {proxy.host}:{proxy.port}
              </div>
              <div className="mt-0.5 flex flex-wrap gap-x-3 gap-y-1 text-[11.5px] text-[var(--text-tertiary)]">
                <span>{proxy.username ? `认证用户 ${proxy.username}` : "无认证"}</span>
                <span>{proxy.hasPassword ? "密码已保存" : "未保存密码"}</span>
                <span>{proxy.enabled ? "已启用" : "已停用"}</span>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                className="ui-icon-button"
                aria-label="编辑代理"
                onClick={() => startEdit(proxy)}
              >
                <Pencil className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                className="ui-icon-button"
                aria-label="删除代理"
                onClick={() => void remove(proxy)}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        ))
      )}

      {editing ? (
        <div className="border-t border-[var(--border-subtle)] px-4 py-4">
          <div className="mb-3 flex items-center justify-between">
            <div className="text-[13px] font-semibold text-[var(--text-primary)]">
              {editing.id ? "编辑代理" : "添加代理"}
            </div>
            <button
              type="button"
              className="ui-icon-button"
              aria-label="取消编辑"
              onClick={() => setEditing(null)}
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="grid grid-cols-[150px_1fr_110px] gap-2.5">
            <label className="block">
              <span className="mb-1 block text-[11.5px] font-medium text-[var(--text-secondary)]">
                类型
              </span>
              <select
                className="field h-[34px] text-[13.5px]"
                value={editing.kind}
                onChange={(event) =>
                  setEditing({ ...editing, kind: event.target.value as ProxyKind })
                }
              >
                <option value="socks5">SOCKS5</option>
                <option value="http_connect">HTTP CONNECT</option>
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-[11.5px] font-medium text-[var(--text-secondary)]">
                地址
              </span>
              <input
                className="field h-[34px] text-[13.5px]"
                value={editing.host}
                onChange={(event) =>
                  setEditing({ ...editing, host: event.target.value })
                }
                placeholder="127.0.0.1"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-[11.5px] font-medium text-[var(--text-secondary)]">
                端口
              </span>
              <input
                className="field h-[34px] text-[13.5px]"
                type="number"
                min={1}
                max={65535}
                value={editing.port}
                onChange={(event) =>
                  setEditing({ ...editing, port: Number(event.target.value) })
                }
              />
            </label>
          </div>

          <div className="mt-2.5 grid grid-cols-2 gap-2.5">
            <label className="block">
              <span className="mb-1 block text-[11.5px] font-medium text-[var(--text-secondary)]">
                用户名（可选）
              </span>
              <input
                className="field h-[34px] text-[13.5px]"
                value={editing.username ?? ""}
                onChange={(event) =>
                  setEditing({
                    ...editing,
                    username: event.target.value || null,
                  })
                }
                placeholder="proxy-user"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-[11.5px] font-medium text-[var(--text-secondary)]">
                密码（可选）
              </span>
              <input
                className="field h-[34px] text-[13.5px]"
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder="留空则保留已保存密码"
              />
            </label>
          </div>

          <div className="mt-3 flex items-center justify-between">
            <label className="flex items-center gap-2 text-[12.5px] text-[var(--text-secondary)]">
              <Switch
                checked={editing.enabled}
                onCheckedChange={(enabled) =>
                  setEditing({ ...editing, enabled })
                }
                label="启用代理"
              />
              启用此代理
            </label>
            <div className="flex items-center gap-2">
              <button
                type="button"
                className="ui-text-button"
                onClick={() => setEditing(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="ui-text-button"
                data-variant="primary"
                onClick={() => void save()}
              >
                保存代理
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="border-t border-[var(--border-subtle)] px-4 py-3">
          <button
            type="button"
            className="ui-text-button"
            onClick={startCreate}
          >
            <Plus className="h-3.5 w-3.5" />
            添加代理
          </button>
        </div>
      )}

      {servers.length > 0 ? (
        <div className="border-t border-[var(--border-subtle)] px-4 py-3">
          <div className="mb-2 text-[11.5px] font-semibold uppercase tracking-[0.05em] text-[var(--text-tertiary)]">
            为网络选择代理
          </div>
          <div className="space-y-2">
            {servers.map((server) => (
              <label
                key={server.config.id}
                className="flex items-center gap-3 text-[12.5px] text-[var(--text-secondary)]"
              >
                <span className="min-w-0 flex-1 truncate">{server.config.name}</span>
                <select
                  className="field h-[32px] w-auto min-w-[190px] text-[13px]"
                  value={server.config.proxyId ?? ""}
                  onChange={(event) =>
                    void assign(server.config.id, event.target.value)
                  }
                >
                  <option value="">直连</option>
                  {proxies.map((proxy) => (
                    <option key={proxy.id} value={proxy.id}>
                      {kindLabel(proxy.kind)} · {proxy.host}:{proxy.port}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
        </div>
      ) : null}

      <SettingsHint>
        代理只影响新建的 IRC 连接；切换代理后请断开并重新连接对应网络。代理密码不会写入 SQLite。
      </SettingsHint>
    </SettingsGroup>
  );
}
