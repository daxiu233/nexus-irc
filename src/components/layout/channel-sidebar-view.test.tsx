import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ChannelSidebar } from "@/components/layout/channel-sidebar";
import { useAppStore } from "@/stores/app-store";
import { useChatStore } from "@/stores/chat-store";
import { useServerBufferStore } from "@/stores/server-buffer-store";
import type { Conversation, ServerView } from "@/types/ipc";

function makeServer(id: string, name: string, nick: string): ServerView {
  return {
    config: {
      id,
      name,
      host: `${id}.example.net`,
      port: 6697,
      tls: true,
      tlsServerName: null,
      nick,
      altNicks: [],
      autoJoinChannels: [],
      encoding: "utf-8",
      username: nick,
      realname: nick,
      authMethod: "none",
      saslAccount: null,
      saslMechanism: null,
      hasNickPassword: false,
      hasServerPassword: false,
      autoConnect: true,
      clientCertPath: null,
      proxyId: null,
      sendIntervalMs: 500,
    },
    status: {
      serverId: id,
      state: "connected",
      message: null,
      since: 1,
    },
    unreadCount: 0,
    mentionCount: 0,
  };
}

function makeConversation(
  id: string,
  serverId: string,
  name: string,
  overrides: Partial<Conversation> = {},
): Conversation {
  return {
    id,
    serverId,
    kind: "channel",
    name,
    nameKey: name.toLowerCase(),
    topic: null,
    isJoined: true,
    isFavorite: false,
    sortOrder: 0,
    unreadCount: 0,
    mentionCount: 0,
    translationEnabled: false,
    targetLang: "zh-CN",
    displayMode: "bilingual",
    providerId: null,
    contextEnabled: false,
    ...overrides,
  };
}

function SidebarHarness() {
  const collapsed = useAppStore((state) => !state.channelSidebarVisible);
  return (
    <TooltipProvider>
      <ChannelSidebar width={252} collapsed={collapsed} />
    </TooltipProvider>
  );
}

describe("Chrome-style ChannelSidebar", () => {
  const selectConversationSpy = vi.fn(async (id: string) => {
    const conv = useChatStore.getState().conversations.find((item) => item.id === id);
    useChatStore.setState({
      activeConversationId: id,
      activeServerId: conv?.serverId ?? null,
    });
  });

  beforeEach(() => {
    window.localStorage.clear();
    selectConversationSpy.mockClear();
    useAppStore.setState({ channelSidebarVisible: true });
    useServerBufferStore.setState({ openServerId: null });
    useChatStore.setState({
      activeServerId: "srv-ergo",
      activeConversationId: "c-test",
      servers: [
        makeServer("srv-ergo", "Ergo Testnet", "alice"),
        makeServer("srv-libera", "Libera.Chat", "alice"),
      ],
      conversations: [
        makeConversation("c-test", "srv-ergo", "#test", { isFavorite: true, sortOrder: 0 }),
        makeConversation("c-ergo", "srv-ergo", "#ergo", { sortOrder: 1 }),
        makeConversation("c-libera", "srv-libera", "#libera", {
          isFavorite: true,
          sortOrder: 0,
          unreadCount: 3,
        }),
      ],
      selectConversation: selectConversationSpy,
      providers: [],
      providerHealth: {},
    });
  });

  it("renders expanded Chrome-style groups and toggles to collapsed icon rail and back", () => {
    render(<SidebarHarness />);

    expect(screen.getByText("网络分组")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("频道搜索")).toBeInTheDocument();
    expect(screen.getByText("#test")).toBeInTheDocument();
    expect(screen.getByText("#libera")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("sidebar-toggle-collapse"));
    expect(useAppStore.getState().channelSidebarVisible).toBe(false);
    expect(screen.queryByText("网络分组")).not.toBeInTheDocument();
    expect(screen.getByTestId("sidebar-toggle-expand")).toBeInTheDocument();

    const activeCollapsedTab = screen.getByRole("button", { name: "#test（Ergo Testnet）" });
    expect(activeCollapsedTab).toHaveAttribute("data-active", "true");

    fireEvent.click(screen.getByRole("button", { name: "#libera（Libera.Chat）" }));
    expect(selectConversationSpy).toHaveBeenCalledWith("c-libera");

    fireEvent.click(screen.getByTestId("sidebar-toggle-expand"));
    expect(useAppStore.getState().channelSidebarVisible).toBe(true);
    expect(screen.getByText("网络分组")).toBeInTheDocument();
  });

  it("filters conversations across all networks in expanded mode", () => {
    function Controlled() {
      const [visible] = useState(true);
      return (
        <TooltipProvider>
          <ChannelSidebar width={252} collapsed={!visible} />
        </TooltipProvider>
      );
    }

    render(<Controlled />);
    fireEvent.change(screen.getByPlaceholderText("频道搜索"), {
      target: { value: "libera" },
    });

    expect(screen.getByText("#libera")).toBeInTheDocument();
    expect(screen.queryByText("#test")).not.toBeInTheDocument();
    expect(screen.queryByText("#ergo")).not.toBeInTheDocument();
  });
});
