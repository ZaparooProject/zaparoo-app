import type { WriteMethod } from "@/lib/writeNfcHook";

/**
 * What a waiting write asks for: the tag at the phone, or at a reader. Kept
 * apart from the writer hook, which tests often replace wholesale.
 */
export function holdTagLabelKey(
  method: `${WriteMethod}` | null,
): "spinner.holdTag" | "spinner.holdTagReader" {
  return method === "local" ? "spinner.holdTag" : "spinner.holdTagReader";
}
