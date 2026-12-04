import { describe, expect, it } from "vitest";
import { readSections } from "@/components/layout/channel-sidebar";

describe("sidebar section memory", () => {
  it("restores collapsed groups and ignores junk", () => {
    window.localStorage.setItem(
      "nexus.sidebar.sections.v1",
      JSON.stringify({ dms: false, channels: "nope" }),
    );
    expect(readSections()).toEqual({ favorites: true, channels: true, dms: false });
    window.localStorage.setItem("nexus.sidebar.sections.v1", "{broken");
    expect(readSections()).toEqual({ favorites: true, channels: true, dms: true });
  });
});
