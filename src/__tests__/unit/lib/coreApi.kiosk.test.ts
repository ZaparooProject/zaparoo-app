import { beforeEach, describe, expect, it, vi } from "vitest";
import { CoreAPI } from "@/lib/coreApi";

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
});
