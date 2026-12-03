interface DateSeparatorProps {
  label: string;
  timestamp: number;
}

export function DateSeparator({ label, timestamp }: DateSeparatorProps) {
  return (
    <div
      className="flex items-center gap-3 px-5 py-3"
      role="separator"
      aria-label={`日期分隔：${label}`}
      title={new Date(timestamp).toLocaleString("zh-CN")}
    >
      <span className="h-px flex-1 bg-[var(--border-subtle)]" />
      <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-1 text-[11.5px] font-medium text-[var(--text-tertiary)]">
        {label}
      </span>
      <span className="h-px flex-1 bg-[var(--border-subtle)]" />
    </div>
  );
}
