import { useCallback, useEffect, useRef, useState } from "react";

interface HorizontalResizeOptions {
  value: number;
  min: number;
  max: number;
  invert?: boolean;
  onChange: (value: number) => void;
}

export function useHorizontalResize({
  value,
  min,
  max,
  invert = false,
  onChange,
}: HorizontalResizeOptions) {
  const valueRef = useRef(value);
  const [dragging, setDragging] = useState(false);
  // Tear-down of an in-progress drag, so unmounting mid-drag (e.g. ⌘B hides
  // the sidebar) removes the window listeners and the body class.
  const activeCleanup = useRef<(() => void) | null>(null);

  useEffect(
    () => () => {
      activeCleanup.current?.();
    },
    [],
  );

  useEffect(() => {
    valueRef.current = value;
  }, [value]);

  const onPointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      event.preventDefault();
      activeCleanup.current?.();

      const startX = event.clientX;
      const startWidth = valueRef.current;
      const pointerId = event.pointerId;
      setDragging(true);
      document.body.classList.add("is-resizing");

      const handleMove = (moveEvent: PointerEvent) => {
        if (moveEvent.pointerId !== pointerId) return;
        const delta = (moveEvent.clientX - startX) * (invert ? -1 : 1);
        const next = Math.min(max, Math.max(min, startWidth + delta));
        onChange(Math.round(next));
      };

      const cleanup = () => {
        activeCleanup.current = null;
        setDragging(false);
        document.body.classList.remove("is-resizing");
        window.removeEventListener("pointermove", handleMove);
        window.removeEventListener("pointerup", handleUp);
        window.removeEventListener("pointercancel", handleUp);
      };

      const handleUp = (upEvent: PointerEvent) => {
        if (upEvent.pointerId !== pointerId) return;
        cleanup();
      };

      activeCleanup.current = cleanup;
      window.addEventListener("pointermove", handleMove);
      window.addEventListener("pointerup", handleUp);
      window.addEventListener("pointercancel", handleUp);
    },
    [invert, max, min, onChange],
  );

  return { dragging, onPointerDown };
}
