import { useHorizontalResize } from "@/hooks/use-horizontal-resize";
import { cn } from "@/lib/cn";

interface SidebarResizerProps {
  value: number;
  min: number;
  max: number;
  invert?: boolean;
  onResize: (value: number) => void;
  side: "left" | "right";
  label: string;
}

export function SidebarResizer({
  value,
  min,
  max,
  invert = false,
  onResize,
  side,
  label,
}: SidebarResizerProps) {
  const { dragging, onPointerDown } = useHorizontalResize({
    value,
    min,
    max,
    invert,
    onChange: onResize,
  });

  return (
    <div
      role="separator"
      aria-label={label}
      aria-orientation="vertical"
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      tabIndex={0}
      className={cn(
        "side-resizer",
        side === "left" ? "-left-[3px]" : "-right-[3px]",
      )}
      data-dragging={dragging}
      onPointerDown={onPointerDown}
      onKeyDown={(event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        const direction = event.key === "ArrowRight" ? 1 : -1;
        const signedDirection = invert ? -direction : direction;
        onResize(Math.min(max, Math.max(min, value + signedDirection * 10)));
      }}
    />
  );
}
