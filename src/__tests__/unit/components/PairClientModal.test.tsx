import { StrictMode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@/test-utils";
import userEvent from "@testing-library/user-event";
import { PairClientModal } from "@/components/PairClientModal";
import { CoreAPI, CoreApiError } from "@/lib/coreApi";
import { RequestCancelledError } from "@/lib/errors";
import { useStatusStore } from "@/lib/store";

const close = vi.fn();

function mockStart(pin = "123456", ttlSeconds = 300) {
  const expiresAt = Math.floor(Date.now() / 1000) + ttlSeconds;
  return vi
    .spyOn(CoreAPI, "clientsPairStart")
    .mockResolvedValue({ pin, expiresAt });
}

describe("PairClientModal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    useStatusStore.setState({ clientsPairedEvent: null });
  });

  it("starts once under StrictMode without a busy error or a spurious cancel", async () => {
    mockStart();
    const cancel = vi
      .spyOn(CoreAPI, "clientsPairCancel")
      .mockResolvedValue(undefined);
    render(
      <StrictMode>
        <PairClientModal isOpen={true} close={close} />
      </StrictMode>,
    );

    expect(await screen.findByText("123 456")).toBeInTheDocument();
    expect(CoreAPI.clientsPairStart).toHaveBeenCalledTimes(1);
    expect(cancel).not.toHaveBeenCalled();
  });

  it("shows the PIN and a countdown", async () => {
    mockStart();
    render(<PairClientModal isOpen={true} close={close} />);

    expect(await screen.findByText("123 456")).toBeInTheDocument();
    expect(screen.getByText(/^pairClient\.expiresIn$/)).toBeInTheDocument();
    expect(close).not.toHaveBeenCalled();
  });

  it("names the PIN for screen readers", async () => {
    mockStart();
    render(<PairClientModal isOpen={true} close={close} />);

    const pin = await screen.findByText("123 456");
    expect(pin.parentElement).toHaveTextContent("pairClient.pinLabel 123 456");
  });

  it("shows the expired state and gets a new PIN on demand", async () => {
    mockStart("123456", 1);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<PairClientModal isOpen={true} close={close} />);

    await screen.findByText("123 456");
    mockStart("654321", 300);
    // The async advance yields between timers, so the countdown interval is
    // registered before the clock passes the PIN's expiry.
    await act(() => vi.advanceTimersByTimeAsync(2000));

    expect(await screen.findByText("pairClient.expired")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "pairClient.newPin" }));
    expect(await screen.findByText("654 321")).toBeInTheDocument();
  });

  it("ignores a paired event received before the PIN started", async () => {
    mockStart();
    useStatusStore.setState({
      clientsPairedEvent: {
        clientId: "old",
        clientName: "Old Phone",
        receivedAt: Date.now() - 60000,
      },
    });
    render(<PairClientModal isOpen={true} close={close} />);

    expect(await screen.findByText("123 456")).toBeInTheDocument();
    expect(screen.queryByText(/^pairClient\.paired/)).not.toBeInTheDocument();
  });

  it("switches to paired when a later paired event arrives, and closing keeps it", async () => {
    mockStart();
    const { rerender } = render(
      <PairClientModal isOpen={true} close={close} />,
    );
    await screen.findByText("123 456");

    act(() => {
      useStatusStore.setState({
        clientsPairedEvent: {
          clientId: "new",
          clientName: "Pixel",
          receivedAt: Date.now(),
        },
      });
    });

    expect(screen.getByText("pairClient.paired")).toHaveTextContent(
      "pairClient.paired",
    );
    expect(screen.getByText("pairClient.done")).toBeInTheDocument();

    const cancel = vi
      .spyOn(CoreAPI, "clientsPairCancel")
      .mockResolvedValue(undefined);
    await userEvent
      .setup({ advanceTimers: vi.advanceTimersByTime })
      .click(screen.getByRole("button", { name: "pairClient.done" }));
    expect(close).toHaveBeenCalledTimes(1);
    rerender(<PairClientModal isOpen={false} close={close} />);
    expect(cancel).not.toHaveBeenCalled();
  });

  it("gives back a PIN that resolves after the modal unmounts", async () => {
    let resolveStart!: (value: { pin: string; expiresAt: number }) => void;
    vi.spyOn(CoreAPI, "clientsPairStart").mockReturnValue(
      new Promise((resolve) => {
        resolveStart = resolve;
      }),
    );
    const cancel = vi
      .spyOn(CoreAPI, "clientsPairCancel")
      .mockResolvedValue(undefined);
    const { unmount } = render(<PairClientModal isOpen={true} close={close} />);

    unmount();
    await act(async () => {
      resolveStart({
        pin: "123456",
        expiresAt: Math.floor(Date.now() / 1000) + 300,
      });
    });

    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("shows the retry state when the start request is dropped as stale", async () => {
    vi.spyOn(CoreAPI, "clientsPairStart").mockRejectedValue(
      new RequestCancelledError("Pairing start request was cancelled"),
    );
    render(<PairClientModal isOpen={true} close={close} />);

    expect(
      await screen.findByText("pairClient.startFailed"),
    ).toBeInTheDocument();
  });

  it("cancels exactly once when closed while a PIN is showing", async () => {
    mockStart();
    const cancel = vi
      .spyOn(CoreAPI, "clientsPairCancel")
      .mockResolvedValue(undefined);
    const { rerender } = render(
      <PairClientModal isOpen={true} close={close} />,
    );
    await screen.findByText("123 456");

    rerender(<PairClientModal isOpen={false} close={close} />);

    await waitFor(() => expect(cancel).toHaveBeenCalledTimes(1));
  });

  it("cancels a PIN that resolves after the modal closed", async () => {
    let resolveStart!: (value: { pin: string; expiresAt: number }) => void;
    vi.spyOn(CoreAPI, "clientsPairStart").mockReturnValue(
      new Promise((resolve) => {
        resolveStart = resolve;
      }),
    );
    const cancel = vi
      .spyOn(CoreAPI, "clientsPairCancel")
      .mockResolvedValue(undefined);
    const { rerender } = render(
      <PairClientModal isOpen={true} close={close} />,
    );

    rerender(<PairClientModal isOpen={false} close={close} />);
    await act(async () => {
      resolveStart({
        pin: "123456",
        expiresAt: Math.floor(Date.now() / 1000) + 300,
      });
    });

    expect(cancel).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("123 456")).not.toBeInTheDocument();
  });

  it("sends one start and one cancel when reopened and closed while pending", async () => {
    let resolveStart!: (value: { pin: string; expiresAt: number }) => void;
    const start = vi.spyOn(CoreAPI, "clientsPairStart").mockReturnValue(
      new Promise((resolve) => {
        resolveStart = resolve;
      }),
    );
    const cancel = vi
      .spyOn(CoreAPI, "clientsPairCancel")
      .mockResolvedValue(undefined);
    const { rerender } = render(
      <PairClientModal isOpen={true} close={close} />,
    );

    rerender(<PairClientModal isOpen={false} close={close} />);
    rerender(<PairClientModal isOpen={true} close={close} />);
    rerender(<PairClientModal isOpen={false} close={close} />);

    await act(async () => {
      resolveStart({
        pin: "123456",
        expiresAt: Math.floor(Date.now() / 1000) + 300,
      });
    });

    expect(start).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("shows notLocal without a retry for a forbidden error", async () => {
    vi.spyOn(CoreAPI, "clientsPairStart").mockRejectedValue(
      new CoreApiError("method is only available from localhost", -32000, {
        category: "forbidden",
      }),
    );
    render(<PairClientModal isOpen={true} close={close} />);

    expect(await screen.findByText("pairClient.notLocal")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "scan.retry" }),
    ).not.toBeInTheDocument();
  });

  it("shows startFailed with a retry that starts again", async () => {
    vi.spyOn(CoreAPI, "clientsPairStart").mockRejectedValue(new Error("boom"));
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<PairClientModal isOpen={true} close={close} />);

    expect(
      await screen.findByText("pairClient.startFailed"),
    ).toBeInTheDocument();
    mockStart();
    await user.click(screen.getByRole("button", { name: "scan.retry" }));
    expect(await screen.findByText("123 456")).toBeInTheDocument();
  });
});
