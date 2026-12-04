import { create } from "zustand";
import { isDesktopRuntime, openSettingsWindow, setPreference } from "@/services/api";
import type { Density, DisplayMode, Preferences, Theme } from "@/types/ipc";
import { DEFAULT_SHORTCUTS, type ShortcutAction } from "@/lib/shortcuts";

export type SettingsSection =
  | "general"
  | "appearance"
  | "networks"
  | "translation"
  | "providers"
  | "notifications"
  | "privacy"
  | "data"
  | "shortcuts"
  | "about";

export interface Toast {
  id: number;
  message: string;
  tone: "default" | "error" | "success";
}

interface PersistedLayout {
  channelWidth: number;
  memberWidth: number;
  memberPanelVisible: boolean;
  channelSidebarVisible: boolean;
  showSystemMessages?: boolean;
  sendOnEnter?: boolean;
  notificationsEnabled?: boolean;
  notifyMentions?: boolean;
  notifyDirectMessages?: boolean;
  notifyKeywords?: boolean;
  allowCloudTranslation?: boolean;
  diagnosticLogs?: boolean;
  redactSecrets?: boolean;
  onboardingCompleted?: boolean;
  defaultDisplayMode?: DisplayMode;
  defaultTargetLang?: string;
  defaultTranslationEnabled?: boolean;
}

interface AppState {
  theme: Theme;
  density: Density;
  channelWidth: number;
  memberWidth: number;
  memberPanelVisible: boolean;
  channelSidebarVisible: boolean;
  showSystemMessages: boolean;
  sendOnEnter: boolean;
  notificationsEnabled: boolean;
  notifyMentions: boolean;
  notifyDirectMessages: boolean;
  notifyKeywords: boolean;
  allowCloudTranslation: boolean;
  diagnosticLogs: boolean;
  redactSecrets: boolean;
  onboardingCompleted: boolean;
  defaultDisplayMode: DisplayMode;
  defaultTargetLang: string;
  defaultTranslationEnabled: boolean;
  shortcuts: Record<ShortcutAction, string>;
  shortcutRecording: boolean;
  settingsOpen: boolean;
  settingsSection: SettingsSection;
  commandPaletteOpen: boolean;
  onboardingOpen: boolean;
  onboardingStep: number;
  joinDialogOpen: boolean;
  joinDialogServerId: string | null;
  toasts: Toast[];
  composerInsertion: { id: number; conversationId: string; text: string } | null;
  conversationSearchRequest: { id: number; conversationId: string; query: string } | null;
  setTheme: (theme: Theme) => void;
  toggleTheme: () => void;
  setDensity: (density: Density) => void;
  setChannelWidth: (width: number) => void;
  setMemberWidth: (width: number) => void;
  setMemberPanelVisible: (visible: boolean) => void;
  setChannelSidebarVisible: (visible: boolean) => void;
  toggleChannelSidebar: () => void;
  setShowSystemMessages: (visible: boolean) => void;
  setSendOnEnter: (enabled: boolean) => void;
  setNotificationsEnabled: (enabled: boolean) => void;
  setNotifyMentions: (enabled: boolean) => void;
  setNotifyDirectMessages: (enabled: boolean) => void;
  setNotifyKeywords: (enabled: boolean) => void;
  setAllowCloudTranslation: (enabled: boolean) => void;
  setDiagnosticLogs: (enabled: boolean) => void;
  setRedactSecrets: (enabled: boolean) => void;
  setDefaultDisplayMode: (mode: DisplayMode) => void;
  setDefaultTargetLang: (lang: string) => void;
  setDefaultTranslationEnabled: (enabled: boolean) => void;
  setShortcut: (action: ShortcutAction, binding: string) => void;
  resetShortcuts: () => void;
  setShortcutRecording: (recording: boolean) => void;
  applyPreferences: (preferences: Preferences) => void;
  /** Re-read localStorage-backed settings (another window may have changed them). */
  reloadPersistedSettings: () => void;
  openSettings: (section?: SettingsSection) => void;
  closeSettings: () => void;
  setSettingsSection: (section: SettingsSection) => void;
  setCommandPaletteOpen: (open: boolean) => void;
  openOnboarding: (step?: number) => void;
  closeOnboarding: () => void;
  setOnboardingStep: (step: number) => void;
  completeOnboarding: () => void;
  setJoinDialogOpen: (open: boolean, serverId?: string | null) => void;
  pushToast: (message: string, tone?: Toast["tone"]) => void;
  dismissToast: (id: number) => void;
  insertIntoComposer: (conversationId: string, text: string) => void;
  clearComposerInsertion: (id?: number) => void;
  requestConversationSearch: (conversationId: string, query: string) => void;
}

const THEME_KEY = "nexus.theme";
const LAYOUT_KEY = ["nexus", "layout", "v1"].join(".");
const SHORTCUTS_KEY = ["nexus", "shortcuts", "v1"].join(".");

function readTheme(): Theme {
  try {
    const value = window.localStorage.getItem(THEME_KEY);
    return value === "light" || value === "dark" || value === "system" ? value : "system";
  } catch {
    return "system";
  }
}

function readLayout(): Partial<PersistedLayout> {
  try {
    const value = window.localStorage.getItem(LAYOUT_KEY);
    if (!value) return {};
    return JSON.parse(value) as Partial<PersistedLayout>;
  } catch {
    return {};
  }
}

function readShortcuts(): Record<ShortcutAction, string> {
  try {
    const raw = window.localStorage.getItem(SHORTCUTS_KEY);
    if (!raw) return { ...DEFAULT_SHORTCUTS };
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const shortcuts = { ...DEFAULT_SHORTCUTS };
    for (const [key, value] of Object.entries(parsed)) {
      if (key in shortcuts && typeof value === "string" && value.length > 0) {
        shortcuts[key as ShortcutAction] = value;
      }
    }
    return shortcuts;
  } catch {
    return { ...DEFAULT_SHORTCUTS };
  }
}

function persistLayout(layout: Partial<PersistedLayout>): void {
  try {
    const merged = { ...readLayout(), ...layout };
    window.localStorage.setItem(LAYOUT_KEY, JSON.stringify(merged));
  } catch {
    // Layout persistence is a convenience, not a core requirement.
  }
}

let layoutPersistTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Persist layout once resizing settles instead of writing localStorage on
 * every pointer move during a drag.
 */
function persistLayoutSoon(read: () => Partial<PersistedLayout>): void {
  if (layoutPersistTimer !== null) clearTimeout(layoutPersistTimer);
  layoutPersistTimer = setTimeout(() => {
    layoutPersistTimer = null;
    persistLayout(read());
  }, 250);
}

function syncPreference(key: string, value: unknown): void {
  void setPreference(key as never, value).catch((error: unknown) => {
    console.warn(`Could not sync preference "${key}"`, error);
  });
}

let nextToastId = 1;

const storedLayout = readLayout();

export const useAppStore = create<AppState>()((set, get) => ({
  theme: readTheme(),
  density: "comfortable",
  channelWidth: storedLayout.channelWidth ?? 252,
  memberWidth: storedLayout.memberWidth ?? 244,
  memberPanelVisible: storedLayout.memberPanelVisible ?? true,
  channelSidebarVisible: storedLayout.channelSidebarVisible ?? true,
  showSystemMessages: storedLayout.showSystemMessages ?? true,
  sendOnEnter: storedLayout.sendOnEnter ?? true,
  notificationsEnabled: storedLayout.notificationsEnabled ?? true,
  notifyMentions: storedLayout.notifyMentions ?? true,
  notifyDirectMessages: storedLayout.notifyDirectMessages ?? true,
  notifyKeywords: storedLayout.notifyKeywords ?? false,
  allowCloudTranslation: storedLayout.allowCloudTranslation ?? true,
  diagnosticLogs: storedLayout.diagnosticLogs ?? false,
  redactSecrets: storedLayout.redactSecrets ?? true,
  onboardingCompleted: storedLayout.onboardingCompleted ?? false,
  defaultDisplayMode: storedLayout.defaultDisplayMode ?? "bilingual",
  defaultTargetLang: storedLayout.defaultTargetLang ?? "zh-CN",
  defaultTranslationEnabled: storedLayout.defaultTranslationEnabled ?? false,
  shortcuts: readShortcuts(),
  shortcutRecording: false,
  settingsOpen: false,
  settingsSection: "general",
  commandPaletteOpen: false,
  onboardingOpen: false,
  onboardingStep: 0,
  joinDialogOpen: false,
  joinDialogServerId: null,
  toasts: [],
  composerInsertion: null,
  conversationSearchRequest: null,

  setTheme: (theme) => {
    set({ theme });
    try {
      window.localStorage.setItem(THEME_KEY, theme);
    } catch {
      // Ignore private-mode failures.
    }
    syncPreference("theme", theme);
  },

  toggleTheme: () => {
    const current = get().theme;
    get().setTheme(current === "dark" ? "light" : "dark");
  },

  setDensity: (density) => {
    set({ density });
    syncPreference("density", density);
  },

  setChannelWidth: (channelWidth) => {
    const width = Math.round(channelWidth);
    set({ channelWidth: width });
    persistLayoutSoon(() => ({
      channelWidth: get().channelWidth,
      memberWidth: get().memberWidth,
      memberPanelVisible: get().memberPanelVisible,
      channelSidebarVisible: get().channelSidebarVisible,
    }));
  },

  setMemberWidth: (memberWidth) => {
    const width = Math.round(memberWidth);
    set({ memberWidth: width });
    persistLayoutSoon(() => ({
      channelWidth: get().channelWidth,
      memberWidth: get().memberWidth,
      memberPanelVisible: get().memberPanelVisible,
      channelSidebarVisible: get().channelSidebarVisible,
    }));
  },

  setMemberPanelVisible: (memberPanelVisible) => {
    set({ memberPanelVisible });
    persistLayout({
      channelWidth: get().channelWidth,
      memberWidth: get().memberWidth,
      memberPanelVisible,
      channelSidebarVisible: get().channelSidebarVisible,
    });
    syncPreference("memberPanelVisible", memberPanelVisible);
  },

  setChannelSidebarVisible: (channelSidebarVisible) => {
    set({ channelSidebarVisible });
    persistLayout({
      channelWidth: get().channelWidth,
      memberWidth: get().memberWidth,
      memberPanelVisible: get().memberPanelVisible,
      channelSidebarVisible,
    });
  },

  toggleChannelSidebar: () => {
    get().setChannelSidebarVisible(!get().channelSidebarVisible);
  },

  setShowSystemMessages: (showSystemMessages) => {
    set({ showSystemMessages });
    persistLayout({ showSystemMessages });
    syncPreference("showSystemMessages", showSystemMessages);
  },

  setSendOnEnter: (sendOnEnter) => {
    set({ sendOnEnter });
    persistLayout({ sendOnEnter });
    syncPreference("sendOnEnter", sendOnEnter);
  },

  setNotificationsEnabled: (notificationsEnabled) => {
    set({ notificationsEnabled });
    persistLayout({ notificationsEnabled });
    syncPreference("notificationsEnabled", notificationsEnabled);
  },

  setNotifyMentions: (notifyMentions) => {
    set({ notifyMentions });
    persistLayout({ notifyMentions });
  },

  setNotifyDirectMessages: (notifyDirectMessages) => {
    set({ notifyDirectMessages });
    persistLayout({ notifyDirectMessages });
  },

  setNotifyKeywords: (notifyKeywords) => {
    set({ notifyKeywords });
    persistLayout({ notifyKeywords });
  },

  setAllowCloudTranslation: (allowCloudTranslation) => {
    set({ allowCloudTranslation });
    persistLayout({ allowCloudTranslation });
    syncPreference("allowCloudTranslation", allowCloudTranslation);
  },

  setDiagnosticLogs: (diagnosticLogs) => {
    set({ diagnosticLogs });
    persistLayout({ diagnosticLogs });
  },

  setRedactSecrets: (redactSecrets) => {
    set({ redactSecrets });
    persistLayout({ redactSecrets });
  },

  setDefaultDisplayMode: (defaultDisplayMode) => {
    set({ defaultDisplayMode });
    persistLayout({ defaultDisplayMode });
    syncPreference("defaultDisplayMode", defaultDisplayMode);
  },

  setDefaultTargetLang: (defaultTargetLang) => {
    set({ defaultTargetLang });
    persistLayout({ defaultTargetLang });
  },

  setDefaultTranslationEnabled: (defaultTranslationEnabled) => {
    set({ defaultTranslationEnabled });
    persistLayout({ defaultTranslationEnabled });
  },

  setShortcut: (action, binding) => {
    const shortcuts = { ...get().shortcuts, [action]: binding };
    set({ shortcuts });
    try {
      window.localStorage.setItem(SHORTCUTS_KEY, JSON.stringify(shortcuts));
    } catch {
      // Shortcut persistence is best-effort.
    }
  },

  resetShortcuts: () => {
    const shortcuts = { ...DEFAULT_SHORTCUTS };
    set({ shortcuts });
    try {
      window.localStorage.setItem(SHORTCUTS_KEY, JSON.stringify(shortcuts));
    } catch {
      // Shortcut persistence is best-effort.
    }
  },

  setShortcutRecording: (shortcutRecording) => set({ shortcutRecording }),

  reloadPersistedSettings: () => {
    const layout = readLayout();
    const state = get();
    set({
      theme: readTheme(),
      shortcuts: readShortcuts(),
      channelWidth: layout.channelWidth ?? state.channelWidth,
      memberWidth: layout.memberWidth ?? state.memberWidth,
      memberPanelVisible: layout.memberPanelVisible ?? state.memberPanelVisible,
      channelSidebarVisible: layout.channelSidebarVisible ?? state.channelSidebarVisible,
      showSystemMessages: layout.showSystemMessages ?? state.showSystemMessages,
      sendOnEnter: layout.sendOnEnter ?? state.sendOnEnter,
      notificationsEnabled: layout.notificationsEnabled ?? state.notificationsEnabled,
      notifyMentions: layout.notifyMentions ?? state.notifyMentions,
      notifyDirectMessages: layout.notifyDirectMessages ?? state.notifyDirectMessages,
      notifyKeywords: layout.notifyKeywords ?? state.notifyKeywords,
      allowCloudTranslation: layout.allowCloudTranslation ?? state.allowCloudTranslation,
      diagnosticLogs: layout.diagnosticLogs ?? state.diagnosticLogs,
      redactSecrets: layout.redactSecrets ?? state.redactSecrets,
      defaultDisplayMode: layout.defaultDisplayMode ?? state.defaultDisplayMode,
      defaultTargetLang: layout.defaultTargetLang ?? state.defaultTargetLang,
      defaultTranslationEnabled:
        layout.defaultTranslationEnabled ?? state.defaultTranslationEnabled,
    });
  },

  applyPreferences: (preferences) => {
    try {
      window.localStorage.setItem(THEME_KEY, preferences.theme);
    } catch {
      // Ignore private-mode failures.
    }
    set({
      theme: preferences.theme,
      density: preferences.density,
      channelWidth: Math.max(208, Math.min(360, preferences.channelWidth)),
      memberWidth: Math.max(188, Math.min(300, preferences.memberWidth)),
      memberPanelVisible: preferences.memberPanelVisible,
      showSystemMessages: preferences.showSystemMessages,
      sendOnEnter: preferences.sendOnEnter,
      notificationsEnabled: preferences.notificationsEnabled,
      allowCloudTranslation: preferences.allowCloudTranslation ?? true,
      onboardingCompleted: preferences.onboardingCompleted,
      defaultDisplayMode: preferences.defaultDisplayMode,
      onboardingOpen: preferences.onboardingCompleted ? false : true,
      onboardingStep: 0,
    });
  },

  openSettings: (section) => {
    if (isDesktopRuntime()) {
      void openSettingsWindow(section).catch(() => {
        set((state) => ({
          settingsOpen: true,
          settingsSection: section ?? state.settingsSection,
          commandPaletteOpen: false,
          onboardingOpen: false,
        }));
      });
      return;
    }
    set((state) => ({
      settingsOpen: true,
      settingsSection: section ?? state.settingsSection,
      commandPaletteOpen: false,
      onboardingOpen: false,
    }));
  },

  closeSettings: () => set({ settingsOpen: false }),

  setSettingsSection: (settingsSection) => set({ settingsSection }),

  setCommandPaletteOpen: (commandPaletteOpen) => set({ commandPaletteOpen }),

  openOnboarding: (onboardingStep = 0) =>
    set({
      onboardingOpen: true,
      onboardingStep,
      settingsOpen: false,
      commandPaletteOpen: false,
    }),

  closeOnboarding: () => set({ onboardingOpen: false }),

  setOnboardingStep: (onboardingStep) => set({ onboardingStep }),

  completeOnboarding: () => {
    set({ onboardingOpen: false, onboardingCompleted: true });
    persistLayout({ onboardingCompleted: true });
    syncPreference("onboardingCompleted", true);
  },

  setJoinDialogOpen: (joinDialogOpen, serverId) =>
    set({
      joinDialogOpen,
      joinDialogServerId: joinDialogOpen ? (serverId ?? null) : null,
    }),

  pushToast: (message, tone = "default") => {
    const toast: Toast = { id: nextToastId++, message, tone };
    set((state) => ({ toasts: [...state.toasts.slice(-2), toast] }));
  },

  dismissToast: (id) => {
    set((state) => ({ toasts: state.toasts.filter((toast) => toast.id !== id) }));
  },

  insertIntoComposer: (conversationId, text) => {
    set({
      composerInsertion: { id: Date.now() + Math.random(), conversationId, text },
    });
  },

  clearComposerInsertion: (id) => {
    set((state) =>
      id === undefined || state.composerInsertion?.id === id
        ? { composerInsertion: null }
        : state,
    );
  },

  requestConversationSearch: (conversationId, query) => {
    set({
      conversationSearchRequest: {
        id: Date.now() + Math.random(),
        conversationId,
        query,
      },
    });
  },
}));
