import { fireEvent, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useHorizontalResize } from "@/hooks/use-horizontal-resize";

function Handle({ onChange }: { onChange: (value: number) => void }) {
  const { onPointerDown } = useHorizontalResize({ value: 200, min: 100, max: 400, onChange });
  return <div data-testid="handle" onPointerDown={onPointerDown} />;
}

describe("useHorizontalResize", () => {
  it("removes listeners and the body class when unmounted mid-drag", () => {
    const onChange = vi.fn();
    const { getByTestId, unmount } = render(<Handle onChange={onChange} />);
    fireEvent.pointerDown(getByTestId("handle"), { button: 0, clientX: 0, pointerId: 1 });
    expect(document.body.classList.contains("is-resizing")).toBe(true);

    unmount();
    expect(document.body.classList.contains("is-resizing")).toBe(false);
    window.dispatchEvent(new MouseEvent("pointermove", { clientX: 50 }));
    expect(onChange).not.toHaveBeenCalled();
  });
});
