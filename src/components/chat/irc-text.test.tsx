import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { IrcText } from "@/components/chat/irc-text";

describe("IrcText code fences", () => {
  it("keeps the first word of a single-line fence", () => {
    const { container } = render(<IrcText text="look: ```foo bar``` ok" />);
    expect(container.querySelector("pre code")?.textContent).toBe("foo bar");
  });

  it("strips a language tag followed by a newline", () => {
    const { container } = render(<IrcText text={"```rust\nfn main() {}```"} />);
    expect(container.querySelector("pre code")?.textContent).toBe("fn main() {}");
  });

  it("renders code blocks without key warnings", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    render(<IrcText text={"a ```x``` b ```y``` c"} />);
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });
});

describe("IrcText colours", () => {
  it("renders a lone mIRC foreground with the theme-tuned palette", () => {
    const { getByText } = render(<IrcText text={"\u000304red\u0003 plain"} />);
    expect(getByText("red").getAttribute("style")).toContain("var(--irc-c4)");
    expect(getByText("plain", { exact: false }).tagName).not.toBe("SPAN");
  });

  it("keeps raw colours for an explicit foreground/background pair", () => {
    const { getByText } = render(<IrcText text={"\u00030,4alert"} />);
    const style = getByText("alert").style;
    expect(style.color).toBe("rgb(255, 255, 255)");
    expect(style.backgroundColor).toBe("rgb(255, 0, 0)");
  });

  it("supports extended codes, hex colours and resets", () => {
    const { getByText } = render(
      <IrcText text={"\u000352x\u000f \u0004ff8800hex\u000399 def"} />,
    );
    expect(getByText("x").style.color).toBe("rgb(255, 0, 0)");
    expect(getByText("hex").style.color).toBe("rgb(255, 136, 0)");
    expect(getByText("def", { exact: false }).tagName).not.toBe("SPAN");
  });
});
