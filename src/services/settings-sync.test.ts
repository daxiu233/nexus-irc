import { describe, expect, it } from "vitest";
import { applyRemoteSettings, diffAppSettings } from "@/services/settings-sync";
import { useAppStore } from "@/stores/app-store";

describe("settings sync", () => {
  it("diffs only the synced keys", () => {
    const previous = useAppStore.getState();
    const next = { ...previous, sendOnEnter: !previous.sendOnEnter, toasts: [] };
    expect(diffAppSettings(previous, next)).toEqual({ sendOnEnter: next.sendOnEnter });
    expect(diffAppSettings(previous, previous)).toBeNull();
  });

  it("applies a patch from another window", () => {
    useAppStore.setState({ theme: "light", showSystemMessages: true });
    applyRemoteSettings({
      source: "other-window",
      app: { theme: "dark", showSystemMessages: false },
    });
    expect(useAppStore.getState().theme).toBe("dark");
    expect(useAppStore.getState().showSystemMessages).toBe(false);
  });

  it("re-reads localStorage-backed settings", () => {
    useAppStore.setState({ sendOnEnter: true });
    window.localStorage.setItem("nexus.layout.v1", JSON.stringify({ sendOnEnter: false }));
    useAppStore.getState().reloadPersistedSettings();
    expect(useAppStore.getState().sendOnEnter).toBe(false);
  });
});
