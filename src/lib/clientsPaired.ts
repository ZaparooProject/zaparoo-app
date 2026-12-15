import type { ClientsPairedNotification } from "@/lib/models";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Read a `clients.paired` payload, or null when it is not one. */
export function parseClientsPaired(
  params: unknown,
): ClientsPairedNotification | null {
  if (!isRecord(params)) return null;
  const { clientId, clientName } = params;
  if (typeof clientId !== "string") return null;
  return {
    clientId,
    clientName: typeof clientName === "string" ? clientName : "",
  };
}
