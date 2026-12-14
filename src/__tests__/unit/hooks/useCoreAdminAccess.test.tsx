import { type ReactNode } from "react";
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { seedActiveDevice } from "../../../test-utils";
import { useCoreAdminAccess } from "@/hooks/useCoreAdminAccess";
import {
  ConnectionContext,
  type ConnectionContextValue,
} from "@/hooks/useConnection";
import { ClientCapability } from "@/lib/models";
import { useStatusStore } from "@/lib/store";

function wrapperFor(
  activeConnection: ConnectionContextValue["activeConnection"],
) {
  const value: ConnectionContextValue = {
    activeConnection,
    isConnected: activeConnection !== null,
    hasData: true,
    showConnecting: false,
    showReconnecting: false,
    openPairingModal: () => undefined,
  };
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <ConnectionContext.Provider value={value}>
        {children}
      </ConnectionContext.Provider>
    );
  }
  return Wrapper;
}

function openedAt(address: string): ConnectionContextValue["activeConnection"] {
  return {
    deviceId: "device",
    address,
    type: "websocket",
    link: "wifi",
    state: "connected",
    hasData: true,
    lastDataTimestamp: Date.now(),
    hasConnectedBefore: true,
  };
}

describe("useCoreAdminAccess", () => {
  beforeEach(() => {
    // Core 2.16 reports no `access`, so locality decides for a non-admin.
    useStatusStore.setState({
      connected: true,
      currentClient: {
        paired: false,
        role: null,
        capabilities: [ClientCapability.SettingsWrite],
      },
    });
  });

  it("allows a legacy client that fell back to a localhost route", async () => {
    await seedActiveDevice({ address: "192.168.1.100" });

    const { result } = renderHook(() => useCoreAdminAccess(), {
      wrapper: wrapperFor(openedAt("ws://localhost:7497")),
    });

    expect(result.current).toBe(true);
  });

  it("refuses a legacy client that opened over the LAN", async () => {
    await seedActiveDevice({ address: "localhost" });

    const { result } = renderHook(() => useCoreAdminAccess(), {
      wrapper: wrapperFor(openedAt("ws://192.168.1.100:7497")),
    });

    expect(result.current).toBe(false);
  });

  it("uses the saved route before a connection has opened", async () => {
    await seedActiveDevice({ address: "localhost" });

    const { result } = renderHook(() => useCoreAdminAccess(), {
      wrapper: wrapperFor(null),
    });

    expect(result.current).toBe(true);
  });
});
