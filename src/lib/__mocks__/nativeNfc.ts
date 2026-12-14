import { vi } from "vitest";

// Store event listeners for simulating NFC events in tests
type NfcEventCallback = (event?: unknown) => void;
const listeners: Map<string, NfcEventCallback[]> = new Map();

export const NFC_PLUGIN = "ZaparooNfc";

export const Nfc = {
  isSupported: vi.fn().mockResolvedValue({ nfc: true }),
  isAvailable: vi.fn().mockResolvedValue({ nfc: true }),
  isEnabled: vi.fn().mockResolvedValue({ isEnabled: true }),
  openSettings: vi.fn().mockResolvedValue(undefined),
  addListener: vi
    .fn()
    .mockImplementation(
      async (eventName: string, callback: NfcEventCallback) => {
        const eventListeners = listeners.get(eventName) || [];
        eventListeners.push(callback);
        listeners.set(eventName, eventListeners);

        return {
          remove: vi.fn().mockImplementation(async () => {
            const current = listeners.get(eventName) || [];
            const index = current.indexOf(callback);
            if (index > -1) {
              current.splice(index, 1);
            }
          }),
        };
      },
    ),
  removeAllListeners: vi.fn().mockImplementation(async () => {
    listeners.clear();
  }),
  startScanSession: vi.fn().mockResolvedValue(undefined),
  stopScanSession: vi.fn().mockResolvedValue(undefined),
  write: vi.fn().mockResolvedValue(undefined),
  format: vi.fn().mockResolvedValue(undefined),
  erase: vi.fn().mockResolvedValue(undefined),
  close: vi.fn().mockResolvedValue(undefined),
  makeReadOnly: vi.fn().mockResolvedValue(undefined),
  // connect/transceive reject by default so write verification takes the
  // "unverified skip" path unless a test opts in to a readable tag.
  connect: vi
    .fn()
    .mockRejectedValue(new Error("connect not supported in mock")),
  transceive: vi
    .fn()
    .mockRejectedValue(new Error("transceive not supported in mock")),
  setAlertMessage: vi.fn().mockResolvedValue(undefined),
};

export enum TypeNameFormat {
  Empty = 0,
  WellKnown = 1,
  MimeMedia = 2,
  AbsoluteUri = 3,
  External = 4,
  Unknown = 5,
  Unchanged = 6,
}

export enum RecordTypeDefinition {
  Text = "T",
  Uri = "U",
  SmartPoster = "Sp",
}

/**
 * Simulate an NFC tag being scanned.
 * Call this after startScanSession is called to simulate a tag read.
 */
export function __simulateTagScanned(tag: NfcTag): void {
  const callbacks = listeners.get("nfcTagScanned") || [];
  const event: NfcTagScannedEvent = { nfcTag: tag };
  callbacks.forEach((cb) => cb(event));
}

/**
 * Simulate the NFC scan session being canceled.
 */
export function __simulateScanCanceled(): void {
  const callbacks = listeners.get("scanSessionCanceled") || [];
  callbacks.forEach((cb) => cb());
}

/**
 * Simulate an NFC scan session error.
 */
export function __simulateScanError(error: { message: string }): void {
  const callbacks = listeners.get("scanSessionError") || [];
  callbacks.forEach((cb) => cb(error));
}

/**
 * Create a mock NFC tag for testing.
 */
export function __createMockNfcTag(uid: string, text: string): NfcTag {
  // Convert hex UID to number array
  const uidBytes: number[] = [];
  for (let i = 0; i < uid.length; i += 2) {
    uidBytes.push(parseInt(uid.substring(i, i + 2), 16));
  }

  // Convert text to payload with NDEF text record format
  const textBytes = [2, ...Array.from("en").map((c) => c.charCodeAt(0))];
  for (let i = 0; i < text.length; i++) {
    textBytes.push(text.charCodeAt(i));
  }

  return {
    id: uidBytes,
    techTypes: [NfcTagTechType.Ndef],
    message: {
      records: [
        {
          id: [],
          payload: textBytes,
          tnf: 1,
          type: [84], // 'T' for text
        },
      ],
    },
  };
}

/**
 * Reset the mock state between tests.
 */
export function __resetNfcMock(): void {
  listeners.clear();
  vi.mocked(Nfc.addListener).mockClear();
  vi.mocked(Nfc.startScanSession).mockClear();
  vi.mocked(Nfc.stopScanSession).mockClear();
  vi.mocked(Nfc.write).mockClear();
  vi.mocked(Nfc.format).mockClear();
  vi.mocked(Nfc.erase).mockClear();
  vi.mocked(Nfc.close).mockClear();
  vi.mocked(Nfc.setAlertMessage).mockClear();
  vi.mocked(Nfc.connect)
    .mockReset()
    .mockRejectedValue(new Error("connect not supported in mock"));
  vi.mocked(Nfc.transceive)
    .mockReset()
    .mockRejectedValue(new Error("transceive not supported in mock"));
}

// Enum exports for tests that import enums
export enum NfcTagTechType {
  NfcA = "NFC_A",
  NfcB = "NFC_B",
  NfcF = "NFC_F",
  NfcV = "NFC_V",
  IsoDep = "ISO_DEP",
  Ndef = "NDEF",
  MifareClassic = "MIFARE_CLASSIC",
  MifareDesfire = "MIFARE_DESFIRE",
  MifarePlus = "MIFARE_PLUS",
  MifareUltralight = "MIFARE_ULTRALIGHT",
  NdefFormatable = "NDEF_FORMATABLE",
}

// Type exports for tests that import types
export type NfcTag = {
  id: number[];
  techTypes?: NfcTagTechType[];
  message?: {
    records: Array<{
      id?: number[];
      payload?: number[];
      tnf?: number;
      type?: number[];
    }>;
  };
};

export type NfcTagScannedEvent = {
  nfcTag: NfcTag;
};
