import { emit, listen, type UnlistenFn } from "@tauri-apps/api/event";
import { isTauri } from "@tauri-apps/api/core";
import { useAppStore } from "@/stores/app-store";
import { useChatStore } from "@/stores/chat-store";
import type { Conversation, ProviderConfig, ProviderHealth, ServerConfig } from "@/types/ipc";

/**
 * The settings window is a separate webview with its own JS context and its
 * own zustand stores. This module mirrors user-facing settings between
 * windows: Tauri events when running on desktop, and `storage` events (for
 * the localStorage-backed keys) as a fallback that also works in a browser.
 */

export const PREFS_EVENT = "prefs://changed";
export const WORKSPACE_RELOAD_EVENT = "workspace://reload";

export const SYNCED_APP_KEYS = [
  "theme",
  "density",
  "channelWidth",
  "memberWidth",
  "memberPanelVisible",
  "channelSidebarVisible",
  "showSystemMessages",
  "sendOnEnter",
  "notificationsEnabled",
  "notifyMentions",
  "notifyDirectMessages",
  "notifyKeywords",
  "allowCloudTranslation",
  "diagnosticLogs",
  "redactSecrets",
  "defaultDisplayMode",
  "defaultTargetLang",
  "defaultTranslationEnabled",
  "shortcuts",
] as const;

type AppState = ReturnType<typeof useAppStore.getState>;
type SyncedAppKey = (typeof SYNCED_APP_KEYS)[number];
export type AppSettingsPatch = Partial<Pick<AppState, SyncedAppKey>>;

export interface SettingsSyncPayload {
  source: string;
  app?: AppSettingsPatch;
  providers?: ProviderConfig[];
  providerHealth?: Record<string, ProviderHealth>;
  serverConfigs?: ServerConfig[];
  conversations?: Conversation[];
}

const sourceId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
let applyingRemote = false;

export function diffAppSettings(previous: AppState, next: AppState): AppSettingsPatch | null {
  const patch: Record<string, unknown> = {};
  for (const key of SYNCED_APP_KEYS) {
    if (previous[key] !== next[key]) patch[key] = next[key];
  }
  return Object.keys(patch).length > 0 ? (patch as AppSettingsPatch) : null;
}

/** Apply a payload from another window without re-broadcasting it. */
export function applyRemoteSettings(payload: SettingsSyncPayload): void {
  if (payload.source === sourceId) return;
  applyingRemote = true;
  try {
    if (payload.app && Object.keys(payload.app).length > 0) {
      useAppStore.setState(payload.app);
    }
    const chatPatch: Partial<ReturnType<typeof useChatStore.getState>> = {};
    if (payload.providers) chatPatch.providers = payload.providers;
    if (payload.providerHealth) chatPatch.providerHealth = payload.providerHealth;
    if (payload.conversations) chatPatch.conversations = payload.conversations;
    if (payload.serverConfigs) {
      const byId = new Map(payload.serverConfigs.map((config) => [config.id, config]));
      chatPatch.servers = useChatStore
        .getState()
        .servers.map((server) => {
          const config = byId.get(server.config.id);
          return config ? { ...server, config } : server;
        });
    }
    if (Object.keys(chatPatch).length > 0) useChatStore.setState(chatPatch);
  } finally {
    applyingRemote = false;
  }
}

function broadcast(payload: Omit<SettingsSyncPayload, "source">): void {
  if (!isTauri()) return;
  void emit(PREFS_EVENT, { ...payload, source: sourceId }).catch((error: unknown) => {
    console.warn("Could not broadcast settings change", error);
  });
}

/** Ask every window (including this one's peers) to reload the workspace. */
export function requestWorkspaceReload(): void {
  if (!isTauri()) return;
  void emit(WORKSPACE_RELOAD_EVENT, { source: sourceId }).catch(() => undefined);
}

function handleStorageEvent(event: StorageEvent): void {
  if (!event.key || !event.key.startsWith("nexus.")) return;
  // localStorage-backed settings changed in another window: re-read them.
  applyingRemote = true;
  try {
    useAppStore.getState().reloadPersistedSettings();
  } finally {
    applyingRemote = false;
  }
}

/**
 * Start mirroring settings to and from other windows. Returns a cleanup that
 * removes every listener, including ones registered before a failure.
 */
export async function subscribeSettingsSync(): Promise<() => void> {
  const cleanups: Array<() => void> = [];
  const cleanup = () => {
    for (const fn of cleanups.splice(0)) {
      try {
        fn();
      } catch {
        // Ignore teardown errors.
      }
    }
  };

  cleanups.push(
    useAppStore.subscribe((next, previous) => {
      if (applyingRemote) return;
      const patch = diffAppSettings(previous, next);
      if (patch) broadcast({ app: patch });
    }),
  );

  cleanups.push(
    useChatStore.subscribe((next, previous) => {
      if (applyingRemote) return;
      const payload: Omit<SettingsSyncPayload, "source"> = {};
      if (next.providers !== previous.providers) payload.providers = next.providers;
      if (next.providerHealth !== previous.providerHealth) {
        payload.providerHealth = next.providerHealth;
      }
      if (
        next.servers !== previous.servers &&
        next.servers.length === previous.servers.length &&
        next.servers.some(
          (server, index) => server.config !== previous.servers[index]?.config,
        )
      ) {
        payload.serverConfigs = next.servers.map((server) => server.config);
      }
      if (next.conversations !== previous.conversations) {
        payload.conversations = next.conversations;
      }
      if (Object.keys(payload).length > 0) broadcast(payload);
    }),
  );

  if (typeof window !== "undefined") {
    window.addEventListener("storage", handleStorageEvent);
    cleanups.push(() => window.removeEventListener("storage", handleStorageEvent));
  }

  if (isTauri()) {
    try {
      const results = await Promise.allSettled([
        listen<SettingsSyncPayload>(PREFS_EVENT, ({ payload }) =>
          applyRemoteSettings(payload),
        ),
        listen<{ source: string }>(WORKSPACE_RELOAD_EVENT, ({ payload }) => {
          if (payload.source !== sourceId) void useChatStore.getState().reload();
        }),
      ]);
      for (const result of results) {
        if (result.status === "fulfilled") cleanups.push(result.value as UnlistenFn);
      }
      const failure = results.find((result) => result.status === "rejected");
      if (failure && failure.status === "rejected") throw failure.reason;
    } catch (error) {
      cleanup();
      throw error;
    }
  }

  return cleanup;
}
