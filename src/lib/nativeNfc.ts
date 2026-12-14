/**
 * The app's own NFC plugin (`ZaparooNfc`), implemented in
 * `android/app/src/main/java/dev/wizzo/tapto/ZaparooNfcPlugin.java` and
 * `ios/App/App/ZaparooNfcPlugin.swift`. Byte values cross the bridge as
 * arrays of numbers from 0 to 255.
 */

import { registerPlugin, type PluginListenerHandle } from "@capacitor/core";

export enum NfcTagTechType {
  NfcA = "NFC_A",
  NfcB = "NFC_B",
  NfcF = "NFC_F",
  NfcV = "NFC_V",
  IsoDep = "ISO_DEP",
  Iso7816 = "ISO_7816",
  Ndef = "NDEF",
  MifareClassic = "MIFARE_CLASSIC",
  MifareDesfire = "MIFARE_DESFIRE",
  MifarePlus = "MIFARE_PLUS",
  MifareUltralight = "MIFARE_ULTRALIGHT",
  NfcBarcode = "NFC_BARCODE",
  NdefFormatable = "NDEF_FORMATABLE",
}

/** The NDEF Type Name Format of a record. */
export enum TypeNameFormat {
  Empty = 0,
  WellKnown = 1,
  MimeMedia = 2,
  AbsoluteUri = 3,
  External = 4,
  Unknown = 5,
  Unchanged = 6,
}

/** Well-known NDEF record types. */
export enum RecordTypeDefinition {
  Text = "T",
  Uri = "U",
  SmartPoster = "Sp",
}

export interface NdefRecord {
  id?: number[];
  payload?: number[];
  tnf: TypeNameFormat;
  type?: number[];
}

export interface NdefMessage {
  records: NdefRecord[];
}

export interface NfcTag {
  /** The tag's UID. */
  id?: number[];
  techTypes?: NfcTagTechType[];
  /** The NDEF message on the tag, when it holds one. */
  message?: NdefMessage;
  /** Bytes NDEF can hold, for an NDEF tag. */
  maxSize?: number;
  isWritable?: boolean;
  canMakeReadOnly?: boolean;
  /** NFC-A. */
  atqa?: number[];
  sak?: number[];
  /** ISO-DEP over NFC-A. */
  historicalBytes?: number[];
  /** ISO-DEP over NFC-B. */
  hiLayerResponse?: number[];
  /** NFC-B. */
  applicationData?: number[];
  protocolInfo?: number[];
  /** NFC-F. */
  manufacturer?: number[];
  systemCode?: number[];
  /** NFC-V (ISO 15693). */
  dsfId?: number[];
  responseFlags?: number[];
  /** ISO 15693 IC manufacturer code. */
  manufacturerCode?: number;
}

export interface NfcTagScannedEvent {
  nfcTag: NfcTag;
  /**
   * Android only. The tap started the app's activity, so it happened outside
   * the app.
   */
  launchedApp?: boolean;
}

export interface ScanSessionErrorEvent {
  message: string;
}

export interface NfcAntenna {
  /** Millimetres from the left edge, screen facing the user. */
  locationX: number;
  /** Millimetres from the top edge, screen facing the user. */
  locationY: number;
}

export interface GetAntennaInfoResult {
  availableAntennas: NfcAntenna[];
  /** Millimetres. */
  deviceWidth: number;
  /** Millimetres. */
  deviceHeight: number;
  isDeviceFoldable: boolean;
}

export interface ZaparooNfcPlugin {
  /**
   * Whether the phone has NFC hardware the app can use (`nfc`) and host card
   * emulation (`hce`, Android only).
   */
  isAvailable(): Promise<{ nfc: boolean; hce: boolean }>;
  /** Same as isAvailable, under the name the session code checks with. */
  isSupported(): Promise<{ nfc: boolean; hce: boolean }>;
  /** Whether NFC is switched on. Always true on iOS. */
  isEnabled(): Promise<{ isEnabled: boolean }>;
  /** Android: opens the NFC settings screen. */
  openSettings(): Promise<void>;
  /** Android 14 and newer: where the NFC antennas are. */
  getAntennaInfo(): Promise<GetAntennaInfoResult>;
  /**
   * Starts reading tags. Each tag found is reported with `nfcTagScanned` and
   * stays connected for the calls below until the next tag or the end of
   * the session. iOS shows its scan sheet with `alertMessage`.
   */
  startScanSession(options?: { alertMessage?: string }): Promise<void>;
  /** Ends the session. iOS closes its sheet showing `errorMessage`, if set. */
  stopScanSession(options?: { errorMessage?: string }): Promise<void>;
  /** iOS: changes the text on the scan sheet. */
  setAlertMessage(options: { message: string }): Promise<void>;
  /** Writes an NDEF message to the current tag. */
  write(options: { message: NdefMessage }): Promise<void>;
  /** Android: formats the current tag for NDEF with an empty message. */
  format(): Promise<void>;
  /** Overwrites the current tag's NDEF message with an empty record. */
  erase(): Promise<void>;
  /** Locks the current tag's NDEF data permanently. */
  makeReadOnly(): Promise<void>;
  /** Android: opens a technology of the current tag for transceive. */
  connect(options: { techType: NfcTagTechType }): Promise<void>;
  /** Android: closes the technology connect opened. */
  close(): Promise<void>;
  /**
   * Sends raw bytes to the current tag and returns its answer. Android uses
   * the technology connect opened; iOS sends MIFARE commands when
   * `techType` is MifareUltralight.
   */
  transceive(options: {
    techType?: NfcTagTechType;
    data: number[];
  }): Promise<{ response: number[] }>;
  addListener(
    eventName: "nfcTagScanned",
    listener: (event: NfcTagScannedEvent) => void,
  ): Promise<PluginListenerHandle>;
  /** The user or the system ended the session without an error. */
  addListener(
    eventName: "scanSessionCanceled",
    listener: () => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: "scanSessionError",
    listener: (event: ScanSessionErrorEvent) => void,
  ): Promise<PluginListenerHandle>;
  removeAllListeners(): Promise<void>;
}

/**
 * The name the native plugins register with the bridge (`jsName` on iOS,
 * `@CapacitorPlugin(name)` on Android).
 */
export const NFC_PLUGIN = "ZaparooNfc";

export const Nfc = registerPlugin<ZaparooNfcPlugin>(NFC_PLUGIN);
