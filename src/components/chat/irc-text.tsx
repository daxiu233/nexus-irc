import type { MouseEvent, ReactNode } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { find } from "linkifyjs";

interface TextStyle {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  monospace: boolean;
  strike: boolean;
}

interface StyledSegment {
  text: string;
  style: TextStyle;
}

const plainStyle: TextStyle = {
  bold: false,
  italic: false,
  underline: false,
  monospace: false,
  strike: false,
};

function parseIrcSegments(input: string): StyledSegment[] {
  const text = input.replace(/^\u0001ACTION\s?/, "").replace(/\u0001$/, "");
  const segments: StyledSegment[] = [];
  let buffer = "";
  let style: TextStyle = { ...plainStyle };

  const flush = () => {
    if (!buffer) return;
    segments.push({ text: buffer, style: { ...style } });
    buffer = "";
  };

  const toggle = (key: keyof TextStyle) => {
    flush();
    style = { ...style, [key]: !style[key] };
  };

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];

    if (character === "\u0002") {
      toggle("bold");
      continue;
    }
    if (character === "\u001d") {
      toggle("italic");
      continue;
    }
    if (character === "\u001f") {
      toggle("underline");
      continue;
    }
    if (character === "\u0011") {
      toggle("monospace");
      continue;
    }
    if (character === "\u001e") {
      toggle("strike");
      continue;
    }
    if (character === "\u000f") {
      flush();
      style = { ...plainStyle };
      continue;
    }
    if (character === "\u0003") {
      flush();
      let cursor = index + 1;
      let foregroundDigits = 0;
      while (foregroundDigits < 2 && /\d/.test(text[cursor] ?? "")) {
        cursor += 1;
        foregroundDigits += 1;
      }
      if (foregroundDigits > 0 && text[cursor] === ",") {
        let backgroundDigits = 0;
        cursor += 1;
        while (backgroundDigits < 2 && /\d/.test(text[cursor] ?? "")) {
          cursor += 1;
          backgroundDigits += 1;
        }
      }
      index = cursor - 1;
      continue;
    }
    if (character === "\u0004") {
      flush();
      let cursor = index + 1;
      let digits = 0;
      while (digits < 6 && /[0-9a-f]/i.test(text[cursor] ?? "")) {
        cursor += 1;
        digits += 1;
      }
      if (text[cursor] === ",") {
        cursor += 1;
        let backgroundDigits = 0;
        while (backgroundDigits < 6 && /[0-9a-f]/i.test(text[cursor] ?? "")) {
          cursor += 1;
          backgroundDigits += 1;
        }
      }
      index = cursor - 1;
      continue;
    }
    if (character === "\u0016" || character === "\u0001") {
      continue;
    }

    buffer += character;
  }

  flush();
  return segments;
}

function handleLinkClick(event: MouseEvent<HTMLAnchorElement>, href: string): void {
  if (!/^https?:\/\//i.test(href)) {
    event.preventDefault();
    return;
  }
  if (isTauri()) {
    event.preventDefault();
    void openUrl(href);
  }
}

function renderPlainText(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const chunks = text.split(/(`[^`\n]+`)/g);

  chunks.forEach((chunk, chunkIndex) => {
    if (!chunk) return;
    if (chunk.startsWith("`") && chunk.endsWith("`") && chunk.length > 2) {
      nodes.push(
        <code className="irc-code" key={`${keyPrefix}-code-${chunkIndex}`}>
          {chunk.slice(1, -1)}
        </code>,
      );
      return;
    }

    const links = find(chunk, "url");
    let cursor = 0;
    links.forEach((link, linkIndex) => {
      if (link.start > cursor) {
        nodes.push(chunk.slice(cursor, link.start));
      }
      const href = /^https?:\/\//i.test(link.href)
        ? link.href
        : `https://${link.href}`;
      nodes.push(
        <a
          key={`${keyPrefix}-link-${chunkIndex}-${linkIndex}`}
          href={href}
          className="irc-link"
          target="_blank"
          rel="noreferrer noopener"
          onClick={(event) => handleLinkClick(event, href)}
        >
          {link.value}
        </a>,
      );
      cursor = link.end;
    });
    if (cursor < chunk.length) nodes.push(chunk.slice(cursor));
  });

  return nodes;
}

function StyledText({ segment, keyPrefix }: { segment: StyledSegment; keyPrefix: string }) {
  const classNames: string[] = [];
  if (segment.style.bold) classNames.push("font-semibold");
  if (segment.style.italic) classNames.push("italic");
  if (segment.style.underline) classNames.push("underline");
  if (segment.style.monospace) classNames.push("font-mono");
  if (segment.style.strike) classNames.push("line-through");

  const content = renderPlainText(segment.text, keyPrefix);
  if (classNames.length === 0) return <>{content}</>;
  return <span className={classNames.join(" ")}>{content}</span>;
}

interface IrcTextProps {
  text: string;
  className?: string;
}

export function IrcText({ text, className }: IrcTextProps) {
  const parts = text.split(/(```[\w-]*\n?[\s\S]*?```)/g);

  return (
    <div className={className ? `${className} whitespace-pre-wrap` : "whitespace-pre-wrap"}>
      {parts.map((part, partIndex) => {
        if (part.startsWith("```") && part.endsWith("```") && part.length >= 6) {
          // A language tag is only a tag when the fence is followed by a
          // newline; on a single line ("```foo bar```") "foo" is content.
          const body = part.slice(3, -3).replace(/^[\w-]*\n/, "");
          return (
            <pre
              key={`code-${partIndex}`}
              className="my-2 overflow-x-auto rounded-md border border-[var(--border-subtle)] bg-[var(--bg-code)] px-3 py-2 font-mono text-[11.5px] leading-[1.55] text-[var(--text-primary)]"
            >
              <code>{body}</code>
            </pre>
          );
        }

        const segments = parseIrcSegments(part);
        return segments.map((segment, segmentIndex) => (
          <StyledText
            key={`${partIndex}-${segmentIndex}`}
            segment={segment}
            keyPrefix={`${partIndex}-${segmentIndex}`}
          />
        ));
      })}
    </div>
  );
}
