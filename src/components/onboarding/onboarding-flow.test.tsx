import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import * as api from "@/services/api";
import { useAppStore } from "@/stores/app-store";
import { useChatStore } from "@/stores/chat-store";
import { Onboarding } from "./onboarding";

vi.mock("@/services/api", () => ({
  isDemoMode: vi.fn(() => false),
  isDesktopRuntime: vi.fn(() => false),
  setPreference: vi.fn().mockResolvedValue(undefined),
  listProxies: vi.fn().mockResolvedValue([]),
  testServerConnection: vi.fn(),
  createServer: vi.fn(),
  setServerSecret: vi.fn().mockResolvedValue(undefined),
  saveProvider: vi.fn(),
  updateServer: vi.fn(),
  connectServer: vi.fn().mockResolvedValue(undefined),
  openSettingsWindow: vi.fn(),
}));

describe("Onboarding finish flow", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.listProxies).mockResolvedValue([]);
    vi.mocked(api.setServerSecret).mockResolvedValue(undefined);
    vi.mocked(api.connectServer).mockResolvedValue(undefined);
    vi.mocked(api.setPreference).mockResolvedValue(undefined);
    vi.mocked(api.createServer).mockImplementation(async (server) => ({
      ...server,
      id: "server-new",
    }));

    useAppStore.setState({
      onboardingOpen: true,
      onboardingStep: 2,
      defaultTargetLang: "zh-CN",
      defaultTranslationEnabled: true,
    });
    useChatStore.setState({
      servers: [],
      providers: [],
      providerHealth: {},
      conversations: [],
      activeServerId: null,
      activeConversationId: null,
      lastConversationByServer: {},
    });
  });

  it("creates the full server config, then stores only the requested secrets", async () => {
    render(<Onboarding />);

    fireEvent.change(screen.getByLabelText(/Server Password/), {
      target: { value: "server-pass" },
    });
    fireEvent.change(screen.getByLabelText(/SASL 密码/), {
      target: { value: "sasl-pass" },
    });
    fireEvent.click(screen.getByRole("button", { name: /继续/ }));

    const autoJoin = await screen.findByLabelText(/自动加入频道/);
    fireEvent.change(autoJoin, {
      target: { value: "rust, #Linux\n#rust debian" },
    });
    fireEvent.change(screen.getByLabelText(/连接编码/), {
      target: { value: "GBK" },
    });
    fireEvent.click(screen.getByRole("button", { name: /完成并连接/ }));

    await waitFor(() => expect(api.createServer).toHaveBeenCalledTimes(1));
    const config = vi.mocked(api.createServer).mock.calls[0][0];
    expect(config).toMatchObject({
      name: "Libera.Chat",
      host: "irc.libera.chat",
      port: 6697,
      tls: true,
      nick: "shimeng",
      altNicks: ["shimeng_", "shimeng__"],
      username: "shimeng",
      realname: "Nexus IRC",
      authMethod: "sasl_plain",
      saslAccount: "shimeng",
      saslMechanism: "PLAIN",
      hasNickPassword: false,
      hasServerPassword: true,
      autoConnect: false,
      clientCertPath: null,
      proxyId: null,
      autoJoinChannels: ["#rust", "#Linux", "#debian"],
      encoding: "GBK",
    });

    expect(api.setServerSecret).toHaveBeenNthCalledWith(
      1,
      "server-new",
      "server_password",
      "server-pass",
    );
    expect(api.setServerSecret).toHaveBeenNthCalledWith(
      2,
      "server-new",
      "sasl_password",
      "sasl-pass",
    );
    expect(api.setServerSecret).toHaveBeenCalledTimes(2);
    expect(api.connectServer).toHaveBeenCalledWith("server-new");
  });
});
