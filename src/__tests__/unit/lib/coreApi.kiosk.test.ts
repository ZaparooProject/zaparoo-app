import { beforeEach, describe, expect, it, vi } from "vitest";
import { CoreAPI } from "@/lib/coreApi";
import { RequestCancelledError } from "@/lib/errors";

describe("CoreAPI kiosk methods", () => {
  let mockSend: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    CoreAPI.reset();
    mockSend = vi.fn();
    CoreAPI.setWsInstance({
      isConnected: true,
      send: mockSend as (data: string) => void,
    });
  });

  it.each([
    ["kiosk", () => CoreAPI.kiosk()],
    ["kiosk.unlock", () => CoreAPI.unlockKiosk()],
    ["kiosk.lock", () => CoreAPI.lockKiosk()],
  ])("should send %s without params", (method, send) => {
    void send().catch(() => undefined);

    const request = JSON.parse(mockSend.mock.calls[0]![0] as string) as {
      method: string;
      params?: unknown;
    };
    expect(request.method).toBe(method);
    expect(request.params).toBeUndefined();
  });

  const answer = async (result: unknown) => {
    const { id } = JSON.parse(mockSend.mock.calls[0]![0] as string) as {
      id: string;
    };
    await CoreAPI.processReceived(
      new MessageEvent("message", {
        data: JSON.stringify({ jsonrpc: "2.0", id, result }),
      }),
    );
  };

  it.each([
    ["kiosk", () => CoreAPI.kiosk()],
    ["kiosk.unlock", () => CoreAPI.unlockKiosk()],
    ["kiosk.lock", () => CoreAPI.lockKiosk()],
  ])("should return the lock state from %s", async (_method, send) => {
    const response = send();
    await answer({ state: "locked" });

    await expect(response).resolves.toEqual({ state: "locked" });
  });

  it.each([
    ["kiosk", () => CoreAPI.kiosk()],
    ["kiosk.unlock", () => CoreAPI.unlockKiosk()],
    ["kiosk.lock", () => CoreAPI.lockKiosk()],
  ])("should reject a cancelled %s", async (_method, send) => {
    const outcome = send().catch((error: unknown) => error);
    await answer({ cancelled: true });

    expect(await outcome).toBeInstanceOf(RequestCancelledError);
  });
});
