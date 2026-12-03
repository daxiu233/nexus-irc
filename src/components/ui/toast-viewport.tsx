import { useEffect } from "react";
import { AlertCircle, CheckCircle2, Info, X } from "lucide-react";
import { useAppStore, type Toast } from "@/stores/app-store";

function ToastItem({ toast }: { toast: Toast }) {
  const dismissToast = useAppStore((state) => state.dismissToast);

  useEffect(() => {
    const timeout = window.setTimeout(() => dismissToast(toast.id), 3400);
    return () => window.clearTimeout(timeout);
  }, [dismissToast, toast.id]);

  const Icon =
    toast.tone === "error" ? AlertCircle : toast.tone === "success" ? CheckCircle2 : Info;

  return (
    <div className="toast" data-tone={toast.tone} role="status">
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

  return (
    <div className="pointer-events-none fixed bottom-4 right-4 z-[120] flex flex-col items-end gap-2">
      {toasts.map((toast) => (
        <div key={toast.id} className="pointer-events-auto">
          <ToastItem toast={toast} />
        </div>
      ))}
    </div>
  );
}
