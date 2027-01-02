import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { SlideModal } from "@/components/SlideModal";
import { Button } from "@/components/wui/Button";
import { ModalActionBar } from "@/components/wui/ModalActionBar";
import { LibraryMediaEditModal } from "@/components/library/LibraryMediaEditModal";
import { useActiveDeviceKey } from "@/hooks/useActiveDeviceKey";
import { useCoreFeature } from "@/hooks/useCoreFeature";
import { useDeviceSheetController } from "@/hooks/useDeviceSheetController";
import { useSelectDevice } from "@/hooks/useSelectDevice";
import { CoreAPI } from "@/lib/coreApi";
import {
  useDeviceRegistry,
  type DeviceRecord,
  type DeviceRegistrySnapshot,
} from "@/lib/devices/deviceRegistry";
import { evictEditedArtwork } from "@/lib/editedMedia";
import {
  LIBRARY_QUERY_KEYS,
  refreshLibraryMediaQueries,
} from "@/lib/libraryMedia";
import type { MediaBrowseEntry, MediaMetaResponse } from "@/lib/models";
import { type EditQueueItem, useStatusStore } from "@/lib/store";

const normalizedId = (id: string | undefined) =>
  id?.trim().toLowerCase() || undefined;

/** Core's own ID for a saved device; unknown until Core has reported it. */
const coreDeviceId = (record: DeviceRecord | undefined) =>
  normalizedId(record?.discoveryId) ?? normalizedId(record?.ble?.deviceId);

const selectRecords = (state: DeviceRegistrySnapshot) => state.records;
const selectHydrated = (state: DeviceRegistrySnapshot) => state.hydrated;

/** Opens the editor on the game an edit link names, on the link's device. */
export function LinkedGameEditor() {
  const request = useStatusStore((state) => state.editQueue);
  const hydrated = useDeviceRegistry(selectHydrated);
  if (!request || !hydrated) return null;
  return <LinkedGame key={JSON.stringify(request)} request={request} />;
}

function LinkedGame({ request }: { request: EditQueueItem }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const setEditQueue = useStatusStore((state) => state.setEditQueue);
  const connected = useStatusStore((state) => state.connected);
  const coreVersionPending = useStatusStore(
    (state) => state.coreVersionPending,
  );
  // A Core whose version could not be read is given the chance to answer.
  const editFeature = useCoreFeature("mediaMetaEdit");
  const {
    isOpen: choosing,
    setOpen: setChoosing,
    picks = 0,
  } = useDeviceSheetController();
  const { selectRecord } = useSelectDevice();
  const records = useDeviceRegistry(selectRecords);
  const deviceKey = useActiveDeviceKey();

  const wantedId = normalizedId(request.deviceId);
  const activeId = coreDeviceId(records[deviceKey]);
  const savedRecordId = wantedId
    ? Object.values(records).find((record) => coreDeviceId(record) === wantedId)
        ?.recordId
    : undefined;
  // A device picked by hand is taken at the user's word until Core reports
  // an ID that says otherwise.
  const [pickedKey, setPickedKey] = useState<string | null>(null);
  const [switching, setSwitching] = useState(false);
  const onDevice =
    deviceKey !== "" &&
    !switching &&
    (!wantedId ||
      activeId === wantedId ||
      (activeId === undefined && pickedKey === deviceKey));

  const triedRecordRef = useRef<string | null>(null);
  useEffect(() => {
    if (!savedRecordId || savedRecordId === deviceKey) return;
    // Once: a device the user then picks instead is theirs to pick.
    if (triedRecordRef.current === savedRecordId) return;
    triedRecordRef.current = savedRecordId;

    setSwitching(true);
    void selectRecord(savedRecordId).finally(() => setSwitching(false));
  }, [deviceKey, savedRecordId, selectRecord]);

  const seenPicksRef = useRef(picks);
  useEffect(() => {
    if (seenPicksRef.current === picks) return;
    seenPicksRef.current = picks;
    setPickedKey(deviceKey);
  }, [picks, deviceKey]);

  const supported = editFeature.available;
  const ready = onDevice && connected && !coreVersionPending && supported;
  // Under the shared prefix, so an import that ends refreshes it as well.
  const queryKey = [
    LIBRARY_QUERY_KEYS.meta,
    deviceKey,
    "linked",
    request.media,
  ];
  const game = useQuery({
    queryKey,
    queryFn: ({ signal }) => CoreAPI.mediaMeta(request.media, signal),
    enabled: ready,
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
  });

  const close = () => setEditQueue(null);
  // A dropped connection must not close the editor over unsaved changes.
  const media = onDevice ? game.data?.media : undefined;

  if (media) {
    const entry: MediaBrowseEntry = {
      mediaId: request.media.mediaId,
      name: media.title.name,
      path: media.path,
      type: "media",
      systemId: media.title.system.id,
    };
    const updated = (response: MediaMetaResponse, imagesChanged: boolean) => {
      queryClient.setQueryData(queryKey, response);
      void refreshLibraryMediaQueries(queryClient, deviceKey);
      if (!imagesChanged) return;
      void evictEditedArtwork(deviceKey, response, null).then(() =>
        queryClient.invalidateQueries({
          queryKey: [LIBRARY_QUERY_KEYS.image, deviceKey],
        }),
      );
    };
    return (
      <LibraryMediaEditModal
        isOpen
        close={close}
        entry={entry}
        systemId={media.title.system.id}
        deviceKey={deviceKey}
        metadata={media}
        onUpdated={updated}
      />
    );
  }

  const outdated = onDevice && connected && !coreVersionPending && !supported;
  const failed = ready && game.isError;
  const message = failed
    ? t("deepLinks.editGameMissing")
    : outdated
      ? t("features.requiresCoreVersion", {
          version: editFeature.requiredVersion,
        })
      : !onDevice && !switching
        ? t("deepLinks.editOtherDevice")
        : ready
          ? t("deepLinks.editLoading")
          : t("deepLinks.editConnecting");

  return (
    <SlideModal
      // The device sheet stands in for this one while it is open.
      isOpen={!choosing}
      close={close}
      title={t("library.edit.title")}
      fixedHeight="auto"
      footer={
        <ModalActionBar
          secondaryAction={
            <Button
              variant="secondary"
              label={t("nav.cancel")}
              onClick={close}
            />
          }
          primaryAction={
            failed ? (
              <Button
                label={t("scan.retry")}
                intent="primary"
                onClick={() => void game.refetch()}
              />
            ) : (
              <Button
                label={t("deepLinks.editChooseDevice")}
                intent="primary"
                onClick={() => setChoosing(true)}
              />
            )
          }
        />
      }
    >
      <p
        role={failed || outdated ? "alert" : "status"}
        className="text-muted-foreground py-4 text-sm"
      >
        {message}
      </p>
    </SlideModal>
  );
}
