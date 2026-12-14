import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { ImagePlusIcon, RotateCcwIcon, XIcon } from "lucide-react";
import { CoreAPI, CoreApiError } from "@/lib/coreApi";
import { logger } from "@/lib/logger";
import {
  libraryTagDisplayLabel,
  libraryTagVocabulary,
} from "@/lib/libraryTagLabels";
import {
  EDITABLE_MEDIA_IMAGE_KINDS,
  type EditableMediaImageKind,
  type MediaBrowseEntry,
  type MediaMeta,
  type MediaMetaPatch,
  type MediaMetaResponse,
} from "@/lib/models";
import {
  isMediaImageUploadError,
  prepareMediaImage,
  uploadMediaImage,
  type MediaImageErrorReason,
} from "@/lib/mediaImageUpload";
import { SlideModal } from "@/components/SlideModal";
import { Button } from "@/components/wui/Button";
import { ModalActionBar } from "@/components/wui/ModalActionBar";
import { Select } from "@/components/wui/Select";
import { TextInput } from "@/components/wui/TextInput";
import { useConnection } from "@/hooks/useConnection";
import { useStatusStore } from "@/lib/store";
import { LibraryArtwork } from "@/components/library/LibraryArtwork";

const NAME_MAX_LENGTH = 255;
const DESCRIPTION_MAX_LENGTH = 10_000;
const YEAR_MIN = 1950;
const YEAR_MAX = 2099;

type ListTagType = "genre" | "players";
type TextField = "name" | "description" | "developer" | "publisher" | "year";

interface EditForm {
  name: string;
  description: string;
  developer: string;
  publisher: string;
  year: string;
  genre: string[];
  players: string[];
}

/** Best effort: Core drops an idle upload after ten minutes anyway. */
function cancelUpload(uploadId: string) {
  void CoreAPI.uploadsCancel(uploadId).catch(() => undefined);
}

type ImageState =
  | { status: "uploading"; progress: number; preview: string }
  | { status: "ready"; uploadId: string; preview: string }
  | { status: "error"; reason: MediaImageErrorReason };

function titleTags(meta: MediaMeta, type: string) {
  return meta.title.tags.filter((tag) => tag.type === type);
}

function singleTagValue(meta: MediaMeta, type: string): string {
  const tag = titleTags(meta, type)[0];
  // Core keeps a company's typed name as the label of its slug.
  return tag?.label?.trim() || tag?.tag || "";
}

function formFromMeta(meta: MediaMeta): EditForm {
  return {
    name: meta.title.name,
    description:
      meta.title.properties["property:description"]?.text ??
      meta.properties["property:description"]?.text ??
      "",
    developer: singleTagValue(meta, "developer"),
    publisher: singleTagValue(meta, "publisher"),
    year: singleTagValue(meta, "year"),
    genre: titleTags(meta, "genre").map((tag) => tag.tag),
    players: titleTags(meta, "players").map((tag) => tag.tag),
  };
}

function sameValues(a: readonly string[], b: readonly string[]) {
  return a.length === b.length && a.every((value) => b.includes(value));
}

function singleValueList(value: string): string[] {
  const trimmed = value.trim();
  return trimmed ? [trimmed] : [];
}

function validYear(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed === "") return true;
  if (!/^\d{4}$/.test(trimmed)) return false;
  const year = Number(trimmed);
  return year >= YEAR_MIN && year <= YEAR_MAX;
}

/** The fields the form changed, as a media.meta.update patch. */
function changedFields(initial: EditForm, form: EditForm): MediaMetaPatch {
  const patch: MediaMetaPatch = {};
  if (form.name.trim() !== initial.name.trim()) patch.name = form.name.trim();
  if (form.description.trim() !== initial.description.trim()) {
    patch.description = form.description.trim();
  }
  const tags: NonNullable<MediaMetaPatch["tags"]> = {};
  for (const type of ["developer", "publisher", "year"] as const) {
    if (form[type].trim() !== initial[type].trim()) {
      tags[type] = singleValueList(form[type]);
    }
  }
  for (const type of ["genre", "players"] as const) {
    if (!sameValues(form[type], initial[type])) tags[type] = form[type];
  }
  if (Object.keys(tags).length > 0) patch.tags = tags;
  return patch;
}

function saveErrorKey(error: unknown): string {
  const category = error instanceof CoreApiError ? error.category : undefined;
  switch (category) {
    case "busy":
      return "library.edit.busyError";
    case "invalid_params":
      return "library.edit.invalidError";
    default:
      return "library.edit.saveError";
  }
}

function imageErrorKey(reason: MediaImageErrorReason): string {
  switch (reason) {
    case "needs-pairing":
      return "library.edit.needsPairing";
    case "unsupported-image":
      return "library.edit.unsupportedImage";
    default:
      return "library.edit.uploadError";
  }
}

function imageKindLabelKey(kind: EditableMediaImageKind): string {
  return kind === "image"
    ? "library.imageTypes.cover"
    : `library.imageTypes.${kind}`;
}

function ResetButton(props: {
  label: string;
  busy: boolean;
  disabled: boolean;
  onReset: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Button
      label={t("library.edit.reset")}
      aria-label={t("library.edit.resetField", { field: props.label })}
      icon={<RotateCcwIcon size={16} />}
      variant="text"
      size="sm"
      disabled={props.disabled || props.busy}
      disabledAppearance={props.busy ? "busy" : "unavailable"}
      onClick={props.onReset}
    />
  );
}

function TagListField(props: {
  type: ListTagType;
  label: string;
  values: string[];
  valueLabel: (value: string) => string;
  disabled: boolean;
  onChange: (values: string[]) => void;
  reset?: ReactNode;
}) {
  const { t } = useTranslation();
  const options = useMemo(() => libraryTagVocabulary(props.type), [props.type]);
  const remaining = options.filter((value) => !props.values.includes(value));
  return (
    <fieldset className="flex flex-col gap-2">
      <div className="flex min-h-8 items-center justify-between gap-2">
        <legend className="text-sm font-medium">{props.label}</legend>
        {props.reset}
      </div>
      {props.values.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {props.values.map((value) => (
            <li key={value}>
              <Button
                label={props.valueLabel(value)}
                aria-label={t("library.edit.removeValue", {
                  value: props.valueLabel(value),
                })}
                icon={<XIcon size={16} />}
                variant="outline"
                size="sm"
                disabled={props.disabled}
                onClick={() =>
                  props.onChange(props.values.filter((item) => item !== value))
                }
              />
            </li>
          ))}
        </ul>
      )}
      <Select
        aria-label={t(`library.edit.add.${props.type}`)}
        value=""
        disabled={props.disabled || remaining.length === 0}
        onChange={(event) => {
          const value = event.target.value;
          if (value) props.onChange([...props.values, value]);
        }}
      >
        <option value="">{t(`library.edit.add.${props.type}`)}</option>
        {remaining.map((value) => (
          <option key={value} value={value}>
            {props.valueLabel(value)}
          </option>
        ))}
      </Select>
    </fieldset>
  );
}

function ImageRow(props: {
  kind: EditableMediaImageKind;
  entry: MediaBrowseEntry;
  systemId: string;
  deviceKey: string;
  state: ImageState | undefined;
  disabled: boolean;
  canUpload: boolean;
  onPick: (file: File) => void;
  onPair: () => void;
  reset?: ReactNode;
}) {
  const { t } = useTranslation();
  const inputRef = useRef<HTMLInputElement>(null);
  const errorId = useId();
  const label = t(imageKindLabelKey(props.kind));
  const state = props.state;
  const preview = state && state.status !== "error" ? state.preview : null;
  const uploading = state?.status === "uploading";

  return (
    <li className="flex flex-col gap-2">
      <div className="flex items-center gap-3">
        {preview ? (
          <img
            src={preview}
            alt=""
            className="h-16 w-16 shrink-0 rounded-md object-contain"
          />
        ) : (
          <LibraryArtwork
            entry={props.entry}
            systemId={props.systemId}
            deviceKey={props.deviceKey}
            maxSize={128}
            priority="thumbnail"
            imageTypes={[props.kind]}
            className="h-16 w-16 shrink-0 rounded-md object-contain"
          />
        )}
        <span className="min-w-0 flex-1 font-medium">{label}</span>
        {props.reset}
        {props.canUpload && (
          <>
            <Button
              label={
                uploading
                  ? t("library.edit.uploading", {
                      percent: Math.round(state.progress * 100),
                    })
                  : t("library.edit.chooseImage")
              }
              aria-label={
                uploading
                  ? undefined
                  : t("library.edit.chooseImageFor", { kind: label })
              }
              icon={<ImagePlusIcon size={16} />}
              variant="outline"
              size="sm"
              disabled={props.disabled || uploading}
              disabledAppearance={uploading ? "busy" : "unavailable"}
              onClick={() => inputRef.current?.click()}
            />
            <input
              ref={inputRef}
              type="file"
              accept="image/*"
              className="hidden"
              tabIndex={-1}
              aria-hidden="true"
              data-testid={`media-image-input-${props.kind}`}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) props.onPick(file);
              }}
            />
          </>
        )}
      </div>
      {state?.status === "error" && (
        <div className="flex flex-wrap items-center gap-2">
          <p id={errorId} role="alert" className="text-error text-sm">
            {t(imageErrorKey(state.reason))}
          </p>
          {state.reason === "needs-pairing" && (
            <Button
              label={t("library.edit.pairAction")}
              variant="text"
              size="sm"
              onClick={props.onPair}
            />
          )}
        </div>
      )}
    </li>
  );
}

/**
 * Edits one game's name, description, tags and images on Core. Text and tag
 * edits apply to the title; images apply to the file `metadata.path` names.
 */
export function LibraryMediaEditModal(props: {
  isOpen: boolean;
  close: () => void;
  entry: MediaBrowseEntry;
  systemId: string;
  deviceKey: string;
  metadata: MediaMeta;
  onUpdated: (response: MediaMetaResponse, imagesChanged: boolean) => void;
}) {
  const { t } = useTranslation();
  const { openPairingModal } = useConnection();
  // Core only takes uploads from local, API-key and paired clients. An
  // unknown access level is left to Core to refuse.
  const canUpload = useStatusStore(
    (state) => state.currentClient?.access !== "legacy",
  );
  const { metadata, onUpdated } = props;
  const [initial, setInitial] = useState(() => formFromMeta(metadata));
  const [form, setForm] = useState(initial);
  // Core rescrapes a reset field in the background and the details query
  // refetches when it finishes. Take the new values into every field the
  // user has not changed here, so the editor shows what Core now has.
  const [seenMetadata, setSeenMetadata] = useState(metadata);
  if (metadata !== seenMetadata) {
    setSeenMetadata(metadata);
    const next = formFromMeta(metadata);
    const untouched = (key: keyof EditForm) => {
      const value = form[key];
      const base = initial[key];
      return Array.isArray(value) && Array.isArray(base)
        ? sameValues(value, base)
        : value === base;
    };
    const adopted = Object.fromEntries(
      (Object.keys(next) as (keyof EditForm)[])
        .filter(untouched)
        .map((key) => [key, next[key]]),
    ) as Partial<EditForm>;
    setInitial({ ...initial, ...adopted });
    setForm({ ...form, ...adopted });
  }
  const [images, setImages] = useState<
    Partial<Record<EditableMediaImageKind, ImageState>>
  >({});
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showValidation, setShowValidation] = useState(false);
  const uploadControllers = useRef(
    new Map<EditableMediaImageKind, AbortController>(),
  );
  const previews = useRef(new Map<EditableMediaImageKind, string>());
  // Finished uploads Save has not used yet. Core keeps them, and only a few
  // at once, until they are used, cancelled or left idle.
  const heldUploads = useRef(new Map<EditableMediaImageKind, string>());
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    const controllers = uploadControllers.current;
    const urls = previews.current;
    const held = heldUploads.current;
    return () => {
      mountedRef.current = false;
      for (const controller of controllers.values()) controller.abort();
      controllers.clear();
      for (const uploadId of held.values()) cancelUpload(uploadId);
      held.clear();
      for (const url of urls.values()) URL.revokeObjectURL(url);
      urls.clear();
    };
  }, []);

  const releasePreview = (kind: EditableMediaImageKind, url?: string) => {
    const current = previews.current.get(kind);
    if (!current || (url !== undefined && current !== url)) return;
    URL.revokeObjectURL(current);
    previews.current.delete(kind);
  };

  /** Drops a kind's picked image: its upload, Core's copy and its preview. */
  const discardImage = (kind: EditableMediaImageKind) => {
    uploadControllers.current.get(kind)?.abort();
    const uploadId = heldUploads.current.get(kind);
    if (uploadId) {
      heldUploads.current.delete(kind);
      cancelUpload(uploadId);
    }
    releasePreview(kind);
  };

  const userEdited = useMemo(
    () =>
      new Set([
        ...(metadata.title.userEdited ?? []),
        ...(metadata.userEdited ?? []),
      ]),
    [metadata],
  );
  const mediaRef = { system: metadata.title.system.id, path: metadata.path };

  const nameError =
    form.name.trim() === "" ? t("library.edit.nameRequired") : undefined;
  const yearError = validYear(form.year)
    ? undefined
    : t("library.edit.yearInvalid", { min: YEAR_MIN, max: YEAR_MAX });
  const patch = changedFields(initial, form);
  const readyImages = Object.entries(images).flatMap(([kind, state]) =>
    state?.status === "ready"
      ? [[kind as EditableMediaImageKind, state.uploadId] as const]
      : [],
  );
  if (readyImages.length > 0) {
    patch.images = Object.fromEntries(
      readyImages.map(([kind, uploadId]) => [
        kind,
        { kind: "upload" as const, uploadId },
      ]),
    );
  }
  const uploading = Object.values(images).some(
    (state) => state?.status === "uploading",
  );
  const hasChanges = Object.keys(patch).length > 0;
  const busy = saving || resetting !== null;

  const update = (media: MediaMetaPatch) =>
    CoreAPI.mediaMetaUpdate({ ...mediaRef, media });

  const save = async () => {
    if (busy || uploading || !hasChanges) return;
    if (nameError || yearError) {
      setShowValidation(true);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const response = await update(patch);
      // Core used the saved uploads up, so there is nothing left to cancel.
      for (const [kind] of readyImages) heldUploads.current.delete(kind);
      onUpdated(response, patch.images !== undefined);
      // A save that outlived a cancelled editor must not close a newer one.
      if (mountedRef.current) props.close();
    } catch (saveError) {
      if (mountedRef.current) setError(t(saveErrorKey(saveError)));
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  };

  const resetField = async (
    key: string,
    media: MediaMetaPatch,
    apply: (next: EditForm) => Partial<EditForm>,
  ) => {
    if (busy) return;
    setResetting(key);
    setError(null);
    try {
      const response = await update(media);
      onUpdated(response, media.images !== undefined);
      if (!mountedRef.current) return;
      const next = formFromMeta(response.media);
      const changes = apply(next);
      setInitial((current) => ({ ...current, ...changes }));
      setForm((current) => ({ ...current, ...changes }));
    } catch (resetError) {
      if (mountedRef.current) setError(t(saveErrorKey(resetError)));
    } finally {
      if (mountedRef.current) setResetting(null);
    }
  };

  const resetText = (field: TextField) => {
    const media: MediaMetaPatch =
      field === "name" || field === "description"
        ? { [field]: null }
        : { tags: { [field]: null } };
    void resetField(field, media, (next) => ({ [field]: next[field] }));
  };

  const resetList = (type: ListTagType) => {
    void resetField(type, { tags: { [type]: null } }, (next) => ({
      [type]: next[type],
    }));
  };

  const resetImage = (kind: EditableMediaImageKind) => {
    discardImage(kind);
    setImages((current) => {
      const next = { ...current };
      delete next[kind];
      return next;
    });
    void resetField(`images.${kind}`, { images: { [kind]: null } }, () => ({}));
  };

  const pickImage = async (kind: EditableMediaImageKind, file: File) => {
    discardImage(kind);
    const controller = new AbortController();
    uploadControllers.current.set(kind, controller);
    const preview = URL.createObjectURL(file);
    previews.current.set(kind, preview);
    const setState = (state: ImageState) => {
      if (!controller.signal.aborted && mountedRef.current) {
        setImages((current) => ({ ...current, [kind]: state }));
      }
    };
    setState({ status: "uploading", progress: 0, preview });
    try {
      const bytes = await prepareMediaImage(file);
      const uploadId = await uploadMediaImage(bytes, {
        signal: controller.signal,
        onProgress: (progress) =>
          setState({ status: "uploading", progress, preview }),
      });
      if (controller.signal.aborted || !mountedRef.current) {
        cancelUpload(uploadId);
        return;
      }
      heldUploads.current.set(kind, uploadId);
      setState({ status: "ready", uploadId, preview });
    } catch (uploadError) {
      if (controller.signal.aborted) return;
      releasePreview(kind, preview);
      const reason = isMediaImageUploadError(uploadError)
        ? uploadError.reason
        : "upload-failed";
      // Pairing and unreadable images are the user's to fix, not faults.
      if (reason === "upload-failed") {
        logger.error("Failed to upload media image", uploadError, {
          category: "api",
          action: "uploadMediaImage",
          severity: "warning",
        });
      }
      setState({ status: "error", reason });
    } finally {
      if (uploadControllers.current.get(kind) === controller) {
        uploadControllers.current.delete(kind);
      }
    }
  };

  const textReset = (field: TextField, label: string) =>
    userEdited.has(
      field === "name" || field === "description" ? field : `tags.${field}`,
    ) ? (
      <ResetButton
        label={label}
        busy={resetting === field}
        disabled={busy}
        onReset={() => resetText(field)}
      />
    ) : undefined;

  const playersLabel = (value: string) => {
    const count = Number(value);
    return Number.isInteger(count) && count > 0
      ? t("library.playerCount", { count })
      : libraryTagDisplayLabel({ tag: value, type: "players" }, t);
  };
  const genreLabel = (value: string) =>
    libraryTagDisplayLabel({ tag: value, type: "genre" }, t);

  const fieldLabel = (field: TextField) => t(`library.edit.fields.${field}`);
  // TextInput owns its label, so Reset sits over the end of the label line,
  // centred on it the way DescriptionField lays out its header.
  const labelledInput = (field: TextField, input: ReactNode) => (
    <div className="relative">
      {input}
      <div className="absolute -top-3.5 right-0">
        {textReset(field, fieldLabel(field))}
      </div>
    </div>
  );

  const saveOnEnter = (event: KeyboardEvent<HTMLInputElement>) => {
    // Enter that confirms an IME candidate is not a request to save.
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    void save();
  };

  return (
    <SlideModal
      isOpen={props.isOpen}
      close={props.close}
      title={t("library.edit.title")}
      footer={
        <ModalActionBar
          secondaryAction={
            <Button
              label={t("nav.cancel")}
              variant="secondary"
              onClick={props.close}
            />
          }
          primaryAction={
            <Button
              label={t("save")}
              variant="fill"
              intent="primary"
              disabled={busy || uploading || !hasChanges}
              disabledAppearance={saving || uploading ? "busy" : "unavailable"}
              onClick={() => void save()}
            />
          }
        />
      }
    >
      {/* Not a <form>: its Reset, remove and image buttons would submit it,
          and Enter in a field would press the first of them. Enter in a
          one-line field saves instead. */}
      <div className="flex flex-col gap-4 py-2">
        {error && (
          <p role="alert" className="text-error text-sm">
            {error}
          </p>
        )}
        {labelledInput(
          "name",
          <TextInput
            label={fieldLabel("name")}
            onKeyDown={saveOnEnter}
            value={form.name}
            setValue={(name) => setForm((current) => ({ ...current, name }))}
            maxLength={NAME_MAX_LENGTH}
            required
            disabled={busy}
            error={showValidation ? nameError : undefined}
          />,
        )}
        <DescriptionField
          label={fieldLabel("description")}
          value={form.description}
          disabled={busy}
          reset={textReset("description", fieldLabel("description"))}
          onChange={(description) =>
            setForm((current) => ({ ...current, description }))
          }
        />
        {labelledInput(
          "developer",
          <TextInput
            label={fieldLabel("developer")}
            onKeyDown={saveOnEnter}
            value={form.developer}
            setValue={(developer) =>
              setForm((current) => ({ ...current, developer }))
            }
            maxLength={NAME_MAX_LENGTH}
            disabled={busy}
          />,
        )}
        {labelledInput(
          "publisher",
          <TextInput
            label={fieldLabel("publisher")}
            onKeyDown={saveOnEnter}
            value={form.publisher}
            setValue={(publisher) =>
              setForm((current) => ({ ...current, publisher }))
            }
            maxLength={NAME_MAX_LENGTH}
            disabled={busy}
          />,
        )}
        {labelledInput(
          "year",
          <TextInput
            label={fieldLabel("year")}
            onKeyDown={saveOnEnter}
            value={form.year}
            setValue={(year) => setForm((current) => ({ ...current, year }))}
            inputMode="numeric"
            maxLength={4}
            disabled={busy}
            error={showValidation ? yearError : undefined}
            literal
          />,
        )}
        <TagListField
          type="genre"
          label={t("library.edit.fields.genre")}
          values={form.genre}
          valueLabel={genreLabel}
          disabled={busy}
          onChange={(genre) => setForm((current) => ({ ...current, genre }))}
          reset={
            userEdited.has("tags.genre") ? (
              <ResetButton
                label={t("library.edit.fields.genre")}
                busy={resetting === "genre"}
                disabled={busy}
                onReset={() => resetList("genre")}
              />
            ) : undefined
          }
        />
        <TagListField
          type="players"
          label={t("library.edit.fields.players")}
          values={form.players}
          valueLabel={playersLabel}
          disabled={busy}
          onChange={(players) =>
            setForm((current) => ({ ...current, players }))
          }
          reset={
            userEdited.has("tags.players") ? (
              <ResetButton
                label={t("library.edit.fields.players")}
                busy={resetting === "players"}
                disabled={busy}
                onReset={() => resetList("players")}
              />
            ) : undefined
          }
        />
        <section className="flex flex-col gap-3">
          <h2 className="text-lg font-semibold">{t("library.edit.images")}</h2>
          {!canUpload && (
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-muted-foreground text-sm">
                {t("library.edit.needsPairing")}
              </p>
              <Button
                label={t("library.edit.pairAction")}
                variant="text"
                size="sm"
                onClick={openPairingModal}
              />
            </div>
          )}
          <ul className="flex flex-col gap-3">
            {EDITABLE_MEDIA_IMAGE_KINDS.map((kind) => (
              <ImageRow
                key={kind}
                kind={kind}
                entry={props.entry}
                systemId={props.systemId}
                deviceKey={props.deviceKey}
                state={images[kind]}
                disabled={busy}
                canUpload={canUpload}
                onPick={(file) => void pickImage(kind, file)}
                onPair={openPairingModal}
                reset={
                  userEdited.has(`images.${kind}`) ? (
                    <ResetButton
                      label={t(imageKindLabelKey(kind))}
                      busy={resetting === `images.${kind}`}
                      disabled={busy}
                      onReset={() => resetImage(kind)}
                    />
                  ) : undefined
                }
              />
            ))}
          </ul>
        </section>
      </div>
    </SlideModal>
  );
}

function DescriptionField(props: {
  label: string;
  value: string;
  disabled: boolean;
  reset?: ReactNode;
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <div>
      <div className="mb-2 flex min-h-8 items-center justify-between gap-2">
        <label htmlFor={id} className="block text-sm font-medium">
          {props.label}
        </label>
        {props.reset}
      </div>
      <textarea
        id={id}
        rows={5}
        maxLength={DESCRIPTION_MAX_LENGTH}
        value={props.value}
        disabled={props.disabled}
        onChange={(event) => props.onChange(event.target.value)}
        className="wui-input border-input bg-surface-inset text-foreground min-h-12 w-full rounded-md border border-solid p-3"
      />
    </div>
  );
}
