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
