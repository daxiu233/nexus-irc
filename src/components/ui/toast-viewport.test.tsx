import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastViewport } from "@/components/ui/toast-viewport";
import { useAppStore } from "@/stores/app-store";

beforeEach(() => {
  vi.useFakeTimers();
  useAppStore.setState({ toasts: [] });
});
afterEach(() => vi.useRealTimers());

describe("ToastViewport", () => {
  it("announces errors as alerts and others as status", () => {
    useAppStore.setState({
      toasts: [
        { id: 1, message: "坏了", tone: "error" },
        { id: 2, message: "好了", tone: "success" },
      ],
    });
    render(<ToastViewport />);
    expect(screen.getByRole("alert")).toHaveTextContent("坏了");
    expect(screen.getByRole("status")).toHaveTextContent("好了");
  });

  it("does not auto-dismiss while hovered", () => {
    useAppStore.setState({ toasts: [{ id: 3, message: "hover me", tone: "default" }] });
    render(<ToastViewport />);
    fireEvent.mouseEnter(screen.getByRole("status"));
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(useAppStore.getState().toasts).toHaveLength(1);

    fireEvent.mouseLeave(screen.getByRole("status"));
    act(() => {
      vi.advanceTimersByTime(4_000);
    });
    expect(useAppStore.getState().toasts).toHaveLength(0);
  });
});
