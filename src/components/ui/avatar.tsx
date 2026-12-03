import { cn } from "@/lib/cn";

interface AvatarProps {
  nick: string;
  size?: "xs" | "sm" | "md";
  className?: string;
}

function hashNick(nick: string): number {
  let hash = 0;
  for (let index = 0; index < nick.length; index += 1) {
    hash = nick.charCodeAt(index) + ((hash << 5) - hash);
  }
  return Math.abs(hash);
}

export function Avatar({ nick, size = "md", className }: AvatarProps) {
  const hue = hashNick(nick.toLocaleLowerCase()) % 360;
  const initials = nick.replace(/^[~&@%+]+/, "").slice(0, 2).toLocaleUpperCase();

  return (
    <span
      className={cn(
        "inline-flex shrink-0 select-none items-center justify-center rounded-[5px] font-semibold",
        size === "xs" && "h-[17px] w-[17px] text-[8px]",
        size === "sm" && "h-[22px] w-[22px] text-[9px]",
        size === "md" && "h-[30px] w-[30px] text-[10px]",
        className,
      )}
      style={{
        backgroundColor: `hsl(${hue} 58% 52% / 0.16)`,
        color: `hsl(${hue} 58% 43%)`,
      }}
      aria-hidden="true"
    >
      {initials}
    </span>
  );
}
