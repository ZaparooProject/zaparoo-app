import type { HistoryResponse, HistoryResponseEntry } from "@/lib/models";

const PLAYLIST_CONTROL =
  /^\*\*playlist\.(?:previous|pause|play|next|stop)\?slot=(?:primary|background)$/;
const PLAYLIST_SELECT =
  /^\*\*playlist\.goto:\d+\?slot=(primary|background)\|\|\*\*playlist\.play\?slot=\1$/;

/**
 * Core keeps every run in its scan history, including the App's own Now
 * Playing controls. Those carry no tag UID (Stop carries its script as the
 * UID), so a tag holding the same text still counts as a scan.
 */
export function isAppControlRun(entry: HistoryResponseEntry): boolean {
  if (entry.type !== "" || entry.data !== "") return false;
  if (entry.text === "**stop") return entry.uid === "**stop";
  return (
    entry.uid === "" &&
    (PLAYLIST_CONTROL.test(entry.text) || PLAYLIST_SELECT.test(entry.text))
  );
}

/** Scan history without the App's own control runs. */
export function scanHistory(response: HistoryResponse): HistoryResponse {
  return {
    ...response,
    entries: response.entries.filter((entry) => !isAppControlRun(entry)),
  };
}
