import { displayModeLabel } from "@/lib/provider";
import { useChatStore } from "@/stores/chat-store";
import type { Conversation, DisplayMode } from "@/types/ipc";

const modes: DisplayMode[] = ["original", "bilingual", "translated", "hover"];

interface DisplayModeControlProps {
  conversation: Conversation;
  className?: string;
}

export function DisplayModeControl({ conversation, className }: DisplayModeControlProps) {
  const setDisplayMode = useChatStore((state) => state.setDisplayMode);
  // With auto-translation off the modes have no visible effect; dim them so
  // the control does not compete with the translation toggle beside it.
  const inactive = !conversation.translationEnabled;

  return (
    <div
      className={className ? `segmented-control ${className}` : "segmented-control"}
      role="group"
      aria-label={inactive ? "消息显示模式（启用自动翻译后生效）" : "消息显示模式"}
      title={inactive ? "启用自动翻译后生效" : undefined}
      data-inactive={inactive || undefined}
      style={inactive ? { opacity: 0.55 } : undefined}
    >
      {modes.map((mode) => (
        <button
          type="button"
          key={mode}
          data-active={conversation.displayMode === mode}
          aria-pressed={conversation.displayMode === mode}
          title={inactive ? undefined : displayModeLabel(mode)}
          onClick={() => setDisplayMode(conversation.id, mode)}
        >
          {displayModeLabel(mode)}
        </button>
      ))}
    </div>
  );
}
