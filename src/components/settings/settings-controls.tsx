import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

export function SettingsPageHeader({
  title,
  description,
}: {
  title: string;
  description?: string;
}) {
  return (
    <div className="mb-5">
      <h2 className="text-[19px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
        {title}
      </h2>
      {description ? (
        <p className="mt-1 max-w-[560px] text-[11.5px] leading-5 text-[var(--text-tertiary)]">
          {description}
        </p>
      ) : null}
    </div>
  );
}

export function SettingsGroup({
  title,
  description,
  children,
  className,
}: {
  title?: string;
  description?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("mb-5", className)}>
      {title ? (
        <div className="mb-1.5 px-0.5">
          <h3 className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--text-tertiary)]">
            {title}
          </h3>
          {description ? (
            <p className="mt-0.5 text-[10px] leading-4 text-[var(--text-quaternary)]">
              {description}
            </p>
          ) : null}
        </div>
      ) : null}
      <div className="settings-group">{children}</div>
    </section>
  );
}

export function SettingsRow({
  label,
  description,
  control,
  align = "center",
  children,
}: {
  label: ReactNode;
  description?: ReactNode;
  control?: ReactNode;
  align?: "center" | "start";
  children?: ReactNode;
}) {
  return (
    <div
      className="settings-row"
      data-align={align}
      style={align === "start" ? { alignItems: "flex-start" } : undefined}
    >
      <div className="min-w-0 flex-1">
        <div className="text-[12px] font-medium text-[var(--text-primary)]">{label}</div>
        {description ? (
          <div className="mt-0.5 text-[10.5px] leading-4 text-[var(--text-tertiary)]">
            {description}
          </div>
        ) : null}
        {children}
      </div>
      {control ? <div className="shrink-0">{control}</div> : null}
    </div>
  );
}

export function SettingsSelect<T extends string>({
  value,
  onChange,
  options,
  label,
  disabled = false,
  className,
}: {
  value: T;
  onChange: (value: T) => void;
  options: { value: T; label: string }[];
  label: string;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <select
      className={cn("field h-[26px] w-auto min-w-[124px] text-[11.5px]", className)}
      value={value}
      onChange={(event) => onChange(event.target.value as T)}
      aria-label={label}
      disabled={disabled}
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
}

export function SettingsSegmented<T extends string>({
  value,
  onChange,
  options,
  label,
}: {
  value: T;
  onChange: (value: T) => void;
  options: { value: T; label: string }[];
  label: string;
}) {
  return (
    <div className="segmented-control" role="group" aria-label={label}>
      {options.map((option) => (
        <button
          type="button"
          key={option.value}
          data-active={option.value === value}
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function SettingsHint({ children }: { children: ReactNode }) {
  return (
    <div className="mt-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-hover)] px-3 py-2 text-[10px] leading-4 text-[var(--text-tertiary)]">
      {children}
    </div>
  );
}
