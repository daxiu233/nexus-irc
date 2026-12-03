import { Component, type ErrorInfo, type ReactNode } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";

interface ErrorBoundaryState {
  error: Error | null;
}

export class ErrorBoundary extends Component<
  { children: ReactNode },
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("Nexus IRC UI error", error, info.componentStack);
  }

  render(): ReactNode {
    if (this.state.error) {
      return (
        <div className="app-shell">
          <div className="empty-state">
            <div className="mb-4 grid h-12 w-12 place-items-center rounded-[14px] border border-[var(--red)]/20 bg-[var(--bg-message-mention)] text-[var(--red)]">
              <AlertTriangle className="h-5 w-5" strokeWidth={1.7} />
            </div>
            <h1 className="text-[15px] font-semibold text-[var(--text-primary)]">
              界面遇到意外错误
            </h1>
            <p className="mt-1 max-w-[420px] break-words text-[11.5px] leading-5 text-[var(--text-tertiary)]">
              {this.state.error.message || "未知错误"}
            </p>
            <button
              type="button"
              className="ui-text-button mt-4"
              onClick={() => window.location.reload()}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              重新加载界面
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
