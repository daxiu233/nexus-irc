import { useAnnouncer } from "@/services/announcer";

/** Visually hidden polite live region for mentions and DMs. */
export function LiveAnnouncer() {
  const text = useAnnouncer((state) => state.text);
  const id = useAnnouncer((state) => state.id);
  return (
    <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
      <span key={id}>{text}</span>
    </div>
  );
}
