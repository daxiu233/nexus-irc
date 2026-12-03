import { useEffect, useState } from "react";
import { RotateCcw } from "lucide-react";
import {
  SHORTCUT_DEFINITIONS,
  formatShortcut,
  hasPrimaryModifier,
  normalizeShortcut,
  type ShortcutAction,
} from "@/lib/shortcuts";
import { SettingsGroup, SettingsHint, SettingsPageHeader } from "@/components/settings/settings-controls";
import { useAppStore } from "@/stores/app-store";

const FIXED_SHORTCUTS = [
  { label: "切换收藏频道", keys: ["⌘", "1–9"] },
  { label: "关闭弹窗或搜索", keys: ["Esc"] },
  { label: "发送消息", keys: ["Enter"] },
  { label: "换行", keys: ["⇧", "Enter"] },
  { label: "补全昵称或频道", keys: ["Tab"] },
  { label: "浏览发送历史", keys: ["↑", "↓"] },
];

export function ShortcutSettings() {
  const shortcuts = useAppStore((state) => state.shortcuts);
  const setShortcut = useAppStore((state) => state.setShortcut);
  const resetShortcuts = useAppStore((state) => state.resetShortcuts);
  const setShortcutRecording = useAppStore((state) => state.setShortcutRecording);
  const pushToast = useAppStore((state) => state.pushToast);
  const [recording, setRecording] = useState<ShortcutAction | null>(null);

  useEffect(() => {
    if (!recording) return;
    setShortcutRecording(true);

    const handleKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();

      if (event.key === "Escape") {
        setRecording(null);
        setShortcutRecording(false);
        return;
      }

      const binding = normalizeShortcut(event);
      if (!binding) return;
      if (!hasPrimaryModifier(binding)) {
        pushToast("全局快捷键必须包含 ⌘ 或 Ctrl", "default");
        return;
      }

      const conflict = SHORTCUT_DEFINITIONS.find(
        (definition) =>
          definition.id !== recording && shortcuts[definition.id] === binding,
      );
      if (conflict) {
        pushToast(`这个组合已被「${conflict.label}」使用`, "error");
        return;
      }

      setShortcut(recording, binding);
      setRecording(null);
      setShortcutRecording(false);
      pushToast("快捷键已更新", "success");
    };

    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
      setShortcutRecording(false);
    };
  }, [pushToast, recording, setShortcut, setShortcutRecording, shortcuts]);

  const beginRecording = (action: ShortcutAction) => {
    setRecording(action);
  };

  return (
    <div>
      <div className="mb-5 flex items-start justify-between gap-4">
        <SettingsPageHeader
          title="快捷键"
          description="点击「更改」后按下新的组合键；Esc 取消。输入框内的 Enter/Tab 等编辑快捷键保持固定。"
        />
        <button
          type="button"
          className="ui-text-button mt-1"
          onClick={() => {
            resetShortcuts();
            pushToast("快捷键已恢复默认", "success");
          }}
        >
          <RotateCcw className="h-3.5 w-3.5" />
          恢复默认
        </button>
      </div>

      <SettingsGroup title="全局快捷键">
        {SHORTCUT_DEFINITIONS.map((definition) => {
          const keys = formatShortcut(shortcuts[definition.id]);
          const isRecording = recording === definition.id;
          return (
            <div key={definition.id} className="settings-row min-h-[48px] py-2">
              <div className="min-w-0 flex-1">
                <div className="text-[13px] font-medium text-[var(--text-primary)]">
                  {definition.label}
                </div>
                <div className="mt-0.5 text-[11.5px] text-[var(--text-tertiary)]">
                  {definition.description}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {isRecording ? (
                  <span className="rounded-md border border-[var(--accent-border)] bg-[var(--accent-softer)] px-2.5 py-1 text-[12px] font-medium text-[var(--accent)]">
                    请按组合键…
                  </span>
                ) : (
                  <span className="flex items-center gap-1">
                    {keys.map((key) => (
                      <kbd key={key} className="kbd">
                        {key}
                      </kbd>
                    ))}
                  </span>
                )}
                <button
                  type="button"
                  className="ui-text-button h-7 px-2.5 text-[12px]"
                  onClick={() => beginRecording(definition.id)}
                >
                  {isRecording ? "取消" : "更改"}
                </button>
              </div>
            </div>
          );
        })}
      </SettingsGroup>

      <SettingsGroup title="固定编辑快捷键">
        {FIXED_SHORTCUTS.map((shortcut) => (
          <div key={shortcut.label} className="settings-row min-h-[40px] py-1.5">
            <span className="min-w-0 flex-1 text-[12.5px] text-[var(--text-primary)]">
              {shortcut.label}
            </span>
            <span className="flex shrink-0 items-center gap-1">
              {shortcut.keys.map((key) => (
                <kbd key={key} className="kbd">
                  {key}
                </kbd>
              ))}
            </span>
          </div>
        ))}
      </SettingsGroup>

      <SettingsHint>
        快捷键保存在本机，不上传。若组合键与 macOS 系统快捷键冲突，可在系统设置中调整系统快捷键，或在这里改绑。
      </SettingsHint>
    </div>
  );
}
