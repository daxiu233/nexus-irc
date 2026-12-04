import { describe, expect, it } from "vitest";
import { parseSlashCommand, type CommandContext } from "@/lib/commands";

const channel: CommandContext = { target: "#rust", kind: "channel" };
const dm: CommandContext = { target: "alice", kind: "dm" };

function raw(input: string, context: CommandContext = channel) {
  const result = parseSlashCommand(input, context);
  expect(result?.type).toBe("raw");
  return result && result.type === "raw" ? result.line : null;
}

describe("parseSlashCommand", () => {
  it("ignores plain text and escaped slashes", () => {
    expect(parseSlashCommand("hello", channel)).toBeNull();
    expect(parseSlashCommand("//not a command", channel)).toBeNull();
  });

  it("maps /msg to PRIVMSG instead of sending MSG verbatim", () => {
    expect(parseSlashCommand("/msg bob hi there", channel)).toEqual({
      type: "message",
      target: "bob",
      text: "hi there",
    });
    expect(parseSlashCommand("/msg bob", channel)?.type).toBe("error");
  });

  it("opens a DM with /query, optionally with a first message", () => {
    expect(parseSlashCommand("/query Bob", channel)).toEqual({
      type: "query",
      nick: "Bob",
      text: null,
    });
    expect(parseSlashCommand("/query bob yo", channel)).toEqual({
      type: "query",
      nick: "bob",
      text: "yo",
    });
    expect(parseSlashCommand("/query #chan", channel)?.type).toBe("error");
  });

  it("defaults /part and /topic to the current channel", () => {
    expect(raw("/part")).toBe("PART #rust");
    expect(raw("/part bye all")).toBe("PART #rust :bye all");
    expect(raw("/part #other later")).toBe("PART #other :later");
    expect(raw("/topic")).toBe("TOPIC #rust");
    expect(raw("/topic new topic here")).toBe("TOPIC #rust :new topic here");
    expect(raw("/topic #x hi")).toBe("TOPIC #x :hi");
    expect(parseSlashCommand("/part", dm)?.type).toBe("error");
  });

  it("maps /raw and /quote to the line without the prefix", () => {
    expect(raw("/raw PRIVMSG NickServ :help")).toBe("PRIVMSG NickServ :help");
    expect(raw("/quote CAP LS 302")).toBe("CAP LS 302");
    expect(parseSlashCommand("/raw", channel)?.type).toBe("error");
  });

  it("maps user and channel commands", () => {
    expect(raw("/nick newbie")).toBe("NICK newbie");
    expect(raw("/quit")).toBe("QUIT");
    expect(raw("/quit gone fishing")).toBe("QUIT :gone fishing");
    expect(raw("/notice bob hello you")).toBe("NOTICE bob :hello you");
    expect(raw("/whois bob")).toBe("WHOIS bob");
    expect(raw("/whois", dm)).toBe("WHOIS alice");
    expect(raw("/kick bob spamming links")).toBe("KICK #rust bob :spamming links");
    expect(raw("/kick #other bob")).toBe("KICK #other bob");
    expect(raw("/mode")).toBe("MODE #rust");
    expect(raw("/mode +o bob")).toBe("MODE #rust +o bob");
    expect(raw("/mode mynick +i")).toBe("MODE mynick +i");
    expect(raw("/invite bob")).toBe("INVITE bob #rust");
    expect(raw("/invite bob #other")).toBe("INVITE bob #other");
    expect(raw("/away lunch break")).toBe("AWAY :lunch break");
    expect(raw("/away")).toBe("AWAY");
  });

  it("handles /me, /join and unknown commands", () => {
    expect(parseSlashCommand("/me waves", channel)).toEqual({
      type: "action",
      target: "#rust",
      text: "waves",
    });
    expect(parseSlashCommand("/JOIN #go", channel)).toEqual({
      type: "join",
      channel: "#go",
    });
    expect(raw("/join #secret key123")).toBe("JOIN #secret key123");
    expect(raw("/motd")).toBe("MOTD");
    expect(raw("/list >100")).toBe("LIST >100");
  });
});
