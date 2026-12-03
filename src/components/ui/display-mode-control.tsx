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

  return (
    <div
      className={className ? `segmented-control ${className}` : "segmented-control"}
      role="group"
      aria-label="消息显示模式"
    >
      {modes.map((mode) => (
        <button
          type="button"
          key={mode}
          data-active={conversation.displayMode === mode}
          aria-pressed={conversation.displayMode === mode}
          title={displayModeLabel(mode)}
          onClick={() => setDisplayMode(conversation.id, mode)}
        >
          {displayModeLabel(mode)}
        </button>
      ))}
    </div>
  );
}
