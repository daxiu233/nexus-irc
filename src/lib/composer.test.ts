import { describe, expect, it } from "vitest";
import {
  completeChannel,
  completeNickname,
  getSlashCommandQuery,
  isImeComposing,
  needsDraftTranslation,
  shouldSendOnEnter,
} from "@/lib/composer";

describe("shouldSendOnEnter", () => {
  it("never sends while an IME composition is active", () => {
    expect(
      shouldSendOnEnter({
        key: "Enter",
        shiftKey: false,
        isComposing: true,
        sendOnEnter: true,
      }),
    ).toBe(false);

    expect(
      shouldSendOnEnter({
        key: "Enter",
        shiftKey: false,
        isComposing: false,
        nativeIsComposing: true,
        sendOnEnter: true,
      }),
    ).toBe(false);

    expect(
      shouldSendOnEnter({
        key: "Enter",
        shiftKey: false,
        isComposing: false,
        keyCode: 229,
        sendOnEnter: true,
      }),
    ).toBe(false);
  });

  it("respects Shift+Enter and the send-on-enter preference", () => {
    expect(
      shouldSendOnEnter({
        key: "Enter",
        shiftKey: true,
        isComposing: false,
        sendOnEnter: true,
      }),
    ).toBe(false);

    expect(
      shouldSendOnEnter({
        key: "Enter",
        shiftKey: false,
        isComposing: false,
        sendOnEnter: false,
      }),
    ).toBe(false);

    expect(
      shouldSendOnEnter({
        key: "Enter",
        shiftKey: false,
        isComposing: false,
        sendOnEnter: true,
      }),
    ).toBe(true);
  });
});

describe("completion", () => {
  const members = [{ nick: "alice" }, { nick: "alicia" }, { nick: "bob" }];
  const channels = [{ name: "#linux" }, { name: "#liberation" }];

  it("completes a nick at the caret and preserves the suffix", () => {
    const result = completeNickname("hey ali, how are you", 7, members);
    expect(result.completed).toBe(true);
    expect(result.text).toBe("hey alice, how are you");
    expect(result.caret).toBe(9);
  });

  it("completes a channel token", () => {
    const result = completeChannel("join #li", 8, channels);
    expect(result.completed).toBe(true);
    expect(result.text).toBe("join #liberation");
    expect(result.caret).toBe(16);
  });
});

describe("composer helpers", () => {
  it("only exposes slash hints before the first argument", () => {
    expect(getSlashCommandQuery("/jo", 3)).toBe("jo");
    expect(getSlashCommandQuery("/join #rust", 10)).toBeNull();
    expect(getSlashCommandQuery("hello /jo", 9)).toBeNull();
  });

  it("detects when a draft should be translated before sending", () => {
    expect(needsDraftTranslation("你好，有人知道 SASL 怎么配置吗？", "en")).toBe(true);
    expect(needsDraftTranslation("How do I configure SASL?", "en")).toBe(false);
    expect(needsDraftTranslation("How do I configure SASL?", "zh-CN")).toBe(true);
    expect(needsDraftTranslation("/join #rust", "en")).toBe(false);
  });
});

describe("isImeComposing", () => {
  it("detects every way browsers report an active composition", () => {
    expect(isImeComposing({ isComposing: true })).toBe(true);
    expect(isImeComposing({ nativeEvent: { isComposing: true } })).toBe(true);
    expect(isImeComposing({ keyCode: 229 })).toBe(true);
    expect(isImeComposing({ keyCode: 13 }, true)).toBe(true);
    expect(isImeComposing({ keyCode: 13, nativeEvent: { isComposing: false } })).toBe(false);
  });
});
