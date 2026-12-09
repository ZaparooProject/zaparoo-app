import { describe, expect, it } from "vitest";
import { scanHistory } from "@/lib/scanHistory";
import type { HistoryResponseEntry } from "@/lib/models";

const entry = (
  overrides: Partial<HistoryResponseEntry>,
): HistoryResponseEntry => ({
  time: "2026-12-09T14:03:55+08:00",
  type: "",
  uid: "",
  text: "",
  data: "",
  success: true,
  ...overrides,
});

describe("scanHistory", () => {
  it("drops the App's own Now Playing controls", () => {
    const { entries } = scanHistory({
      entries: [
        entry({ text: "**stop" }),
        entry({ text: "**playlist.next?slot=background" }),
        entry({ text: "**playlist.stop?slot=primary" }),
        entry({
          text: "**playlist.goto:56?slot=background||**playlist.play?slot=background",
        }),
      ],
    });

    expect(entries).toEqual([]);
  });

  it("keeps tags and launches, even with the same script", () => {
    const kept = [
      entry({ uid: "04aabbccdd", text: "**stop" }),
      // A camera code passes its text as the UID.
      entry({ uid: "**stop", text: "**stop" }),
      entry({ uid: "04aabbccdd", text: "**playlist.next?slot=background" }),
      entry({ text: "/media/fat/games/NES/Game.nes" }),
      entry({ text: "**playlist.goto:2?slot=primary||**launch.random:snes" }),
    ];

    expect(scanHistory({ entries: kept }).entries).toEqual(kept);
  });
});
