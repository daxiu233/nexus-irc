import { cn } from "@/lib/cn";
import { nickColorStyle, nickInitials } from "@/lib/nick-color";

interface AvatarProps {
  nick: string;
  size?: "xs" | "sm" | "md";
  className?: string;
}

export function Avatar({ nick, size = "md", className }: AvatarProps) {
  const initials = nickInitials(nick);

  return (
    <span
      className={cn(
        "nick-avatar inline-flex shrink-0 select-none items-center justify-center rounded-[5px] font-semibold",
        size === "xs" && "h-[17px] w-[17px] text-[8px]",
        size === "sm" && "h-[22px] w-[22px] text-[9px]",
        size === "md" && "h-[30px] w-[30px] text-[10px]",
        className,
      )}
      style={nickColorStyle(nick)}
      aria-hidden="true"
    >
      {initials}
    </span>
  );
}
