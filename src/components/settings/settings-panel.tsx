import { useEffect, useRef } from "react";
import {
  Bell,
  Database,
  Info,
  Keyboard,
  Languages,
  Palette,
  Server,
  Shield,
  SlidersHorizontal,
  Sparkles,
  X,
} from "lucide-react";
import { ProviderSettings } from "@/components/settings/provider-settings";
import {
  AboutSettings,
  AppearanceSettings,
  DataSettings,
  GeneralSettings,
  NetworksSettings,
  NotificationsSettings,
  PrivacySettings,
  ShortcutsSettings,
  TranslationSettings,
} from "@/components/settings/settings-sections";
import { useAppStore, type SettingsSection } from "@/stores/app-store";
import { cn } from "@/lib/cn";
import { useFocusTrap } from "@/hooks/use-focus-trap";

const SECTIONS: {
  id: SettingsSection;
  label: string;
  icon: typeof SlidersHorizontal;
}[] = [
  { id: "general", label: "通用", icon: SlidersHorizontal },
  { id: "appearance", label: "外观", icon: Palette },
  { id: "networks", label: "IRC 网络", icon: Server },
  { id: "translation", label: "翻译", icon: Languages },
  { id: "providers", label: "AI 服务商", icon: Sparkles },
  { id: "notifications", label: "通知", icon: Bell },
  { id: "privacy", label: "隐私", icon: Shield },
  { id: "data", label: "数据", icon: Database },
  { id: "shortcuts", label: "快捷键", icon: Keyboard },
  { id: "about", label: "关于", icon: Info },
];

function SettingsContent({ section }: { section: SettingsSection }) {
  switch (section) {
    case "appearance":
      return <AppearanceSettings />;
    case "networks":
      return <NetworksSettings />;
    case "translation":
      return <TranslationSettings />;
    case "providers":
      return <ProviderSettings />;
    case "notifications":
      return <NotificationsSettings />;
    case "privacy":
      return <PrivacySettings />;
    case "data":
      return <DataSettings />;
    case "shortcuts":
      return <ShortcutsSettings />;
    case "about":
      return <AboutSettings />;
    case "general":
    default:
      return <GeneralSettings />;
  }
}

export function SettingsPanel({
  standalone = false,
}: {
  standalone?: boolean;
} = {}) {
  const section = useAppStore((state) => state.settingsSection);
  const setSection = useAppStore((state) => state.setSettingsSection);
  const closeSettings = useAppStore((state) => state.closeSettings);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    panelRef.current?.focus();
  }, []);
  // Only the in-window overlay is a modal; the standalone settings window
  // is a normal window and must not trap focus or claim aria-modal.
  useFocusTrap(panelRef, !standalone);

  return (
    <div
      ref={panelRef}
      className={cn("settings-shell outline-none", standalone && "settings-shell-standalone")}
      tabIndex={-1}
      role={standalone ? undefined : "dialog"}
      aria-modal={standalone ? undefined : true}
      aria-label="设置"
    >
      {!standalone ? (
      <div className="flex h-[46px] flex-none items-center border-b border-[var(--border-subtle)] bg-[var(--bg-titlebar)]">
        <div className="traffic-light-gap" />
        <div className="flex min-w-0 flex-1 items-center gap-2 pr-3">
          <span className="text-[12px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
            设置
          </span>
          <span className="text-[10.5px] text-[var(--text-tertiary)]">Nexus IRC</span>
          <span className="ml-2 rounded bg-[var(--bg-hover)] px-1.5 py-0.5 text-[9px] text-[var(--text-tertiary)]">
            ⌘,
          </span>
          <button
            type="button"
            className="ui-icon-button ml-auto"
            aria-label="关闭设置"
            onClick={closeSettings}
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>
      ) : null}

      <div className="flex min-h-0 flex-1">
        <nav
          className="settings-sidebar scroll-thin"
          aria-label="设置分类"
        >
          <div className="px-3 pb-1.5 pt-3 text-[9px] font-semibold uppercase tracking-[0.06em] text-[var(--text-tertiary)]">
            偏好设置
          </div>
          <div className="space-y-px px-2">
            {SECTIONS.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  type="button"
                  key={item.id}
                  className={cn("settings-nav-item")}
                  data-active={item.id === section}
                  aria-current={item.id === section ? "page" : undefined}
                  onClick={() => setSection(item.id)}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </div>

          <div className="mt-4 border-t border-[var(--border-subtle)] px-3 py-3">
            <div className="text-[9px] text-[var(--text-quaternary)]">
              Nexus IRC 0.1.0
            </div>
            <div className="mt-0.5 text-[9px] text-[var(--text-quaternary)]">
              Tauri 2 · React 19
            </div>
          </div>
        </nav>

        <div className="settings-content scroll-thin">
          <div className="settings-panel">
            <SettingsContent section={section} />
          </div>
        </div>
      </div>
    </div>
  );
}
