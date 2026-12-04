import { describe, expect, it } from "vitest";
import {
  channelMonogram,
  connectionLabel,
  readNetworkGroups,
  readSections,
} from "@/components/layout/channel-sidebar";

describe("sidebar memory and helpers", () => {
  it("restores collapsed sections and ignores junk", () => {
    window.localStorage.setItem(
      "nexus.sidebar.sections.v1",
      JSON.stringify({ dms: false, channels: "nope" }),
    );
    expect(readSections()).toEqual({ favorites: true, channels: true, dms: false });
    window.localStorage.setItem("nexus.sidebar.sections.v1", "{broken");
    expect(readSections()).toEqual({ favorites: true, channels: true, dms: true });
  });

  it("restores collapsed network groups safely", () => {
    window.localStorage.setItem(
      "nexus.sidebar.networks.v1",
      JSON.stringify({ "srv-ergo": false, "srv-libera": "invalid", arr: [1] }),
    );
    expect(readNetworkGroups()).toEqual({ "srv-ergo": false });

    window.localStorage.setItem("nexus.sidebar.networks.v1", "[1,2]");
    expect(readNetworkGroups()).toEqual({});

    window.localStorage.setItem("nexus.sidebar.networks.v1", "{bad-json");
    expect(readNetworkGroups()).toEqual({});
  });

  it("derives deterministic channel monograms", () => {
    expect(channelMonogram("#test")).toBe("#T");
    expect(channelMonogram("##ergo")).toBe("#E");
    expect(channelMonogram("&linux")).toBe("#L");
    expect(channelMonogram("#测试")).toBe("#测");
    expect(channelMonogram("#")).toBe("#");
  });

  it("maps connection states to Chinese labels", () => {
    expect(connectionLabel("connected")).toBe("已连接");
    expect(connectionLabel("connecting")).toBe("正在连接");
    expect(connectionLabel("reconnecting")).toBe("正在重连");
    expect(connectionLabel("error")).toBe("连接出错");
    expect(connectionLabel("disconnected")).toBe("未连接");
  });
});
