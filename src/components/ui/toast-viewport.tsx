import { useEffect, useRef, useState } from "react";
import { AlertCircle, CheckCircle2, Info, X } from "lucide-react";
import { useAppStore, type Toast } from "@/stores/app-store";

/** Errors stay longer: they usually need reading, not just noticing. */
export function toastDuration(tone: Toast["tone"]): number {
  return tone === "error" ? 7000 : 3400;
}

function ToastItem({ toast }: { toast: Toast }) {
  const dismissToast = useAppStore((state) => state.dismissToast);
  const [paused, setPaused] = useState(false);
  const remaining = useRef(toastDuration(toast.tone));

  // Auto-dismiss, paused while hovered or focused so it can be read.
  useEffect(() => {
    if (paused) return;
    const startedAt = Date.now();
    const timeout = window.setTimeout(() => dismissToast(toast.id), remaining.current);
    return () => {
      window.clearTimeout(timeout);
      remaining.current = Math.max(800, remaining.current - (Date.now() - startedAt));
    };
  }, [dismissToast, paused, toast.id]);

  const Icon =
    toast.tone === "error" ? AlertCircle : toast.tone === "success" ? CheckCircle2 : Info;
  const isError = toast.tone === "error";

  return (
    <div
      className="toast"
      data-tone={toast.tone}
      role={isError ? "alert" : "status"}
      aria-live={isError ? "assertive" : "polite"}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <Icon className="toast-icon h-3.5 w-3.5 shrink-0" strokeWidth={2} />
      <span className="min-w-0 flex-1">{toast.message}</span>
      <button
        type="button"
        className="ui-icon-button -mr-1 h-5 w-5"
        aria-label="关闭提示"
        onClick={() => dismissToast(toast.id)}
      >
        <X className="h-3 w-3" />
      </button>
    </div>
  );
}

export function ToastViewport() {
  const toasts = useAppStore((state) => state.toasts);

  // Top-right under the title bar: bottom-right covered the send button.
  return (
    <div className="pointer-events-none fixed right-4 top-[56px] z-[120] flex flex-col items-end gap-2">
      {toasts.map((toast) => (
        <div key={toast.id} className="pointer-events-auto">
          <ToastItem toast={toast} />
        </div>
      ))}
    </div>
  );
}
