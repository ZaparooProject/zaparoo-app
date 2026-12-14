import { useClientCapability } from "@/hooks/useClientCapability";
import { useConnection } from "@/hooks/useConnection";
import {
  parsedEndpointForRecord,
  useDeviceRegistry,
  type DeviceRegistrySnapshot,
} from "@/lib/devices/deviceRegistry";
import { parseDeviceEndpoint } from "@/lib/devices/endpoint";
import { ClientCapability, type ClientsCurrentResponse } from "@/lib/models";
import { useStatusStore } from "@/lib/store";

function isLoopbackHost(host: string): boolean {
  return (
    host === "localhost" || host === "::1" || /^127(\.\d{1,3}){3}$/.test(host)
  );
}

/**
 * Whether the active device's preferred route is loopback, which Core treats
 * as a local client.
 */
function selectConnectsOverLoopback(snapshot: DeviceRegistrySnapshot): boolean {
  const record = snapshot.activeRecordId
    ? snapshot.records[snapshot.activeRecordId]
    : null;
  return isLoopbackHost(parsedEndpointForRecord(record)?.host ?? "");
}

/**
 * Core only accepts device-management calls (Online settings, backups) from
 * localhost or an admin client, which is narrower than `settings.write`: an
 * unpaired remote client holds that capability on Core 2.16, as does a legacy
 * client on some Core 2.17 platforms. Core 2.17+ reports the authority as
 * `access`. Core 2.16 does not, and there only a paired admin or a loopback
 * connection passes.
 */
export function hasCoreAdminAccess(
  client: ClientsCurrentResponse | null,
  connectsOverLoopback: boolean,
): boolean {
  if (!client) return false;
  if (client.access !== undefined) {
    return client.access === "localhost" || client.access === "admin";
  }
  return client.role === "admin" || connectsOverLoopback;
}

export function useCoreAdminAccess(): boolean {
  const hasSettingsWriteCapability = useClientCapability(
    ClientCapability.SettingsWrite,
  );
  const currentClient = useStatusStore((state) => state.currentClient);
  const preferredIsLoopback = useDeviceRegistry(selectConnectsOverLoopback);
  const { activeConnection } = useConnection();
  // A fallback route may have opened instead of the preferred one, so the
  // address that opened decides when there is one.
  const opened =
    activeConnection?.link === "wifi" && activeConnection.address
      ? parseDeviceEndpoint(activeConnection.address)
      : null;
  const connectsOverLoopback = opened?.ok
    ? isLoopbackHost(opened.endpoint.host)
    : preferredIsLoopback;
  return (
    hasSettingsWriteCapability &&
    hasCoreAdminAccess(currentClient, connectsOverLoopback)
  );
}
