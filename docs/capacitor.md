# Capacitor & Platform Patterns

This guide covers Capacitor platform patterns, plugin usage, and native feature implementation. For quick reference, see [AGENTS.md](../AGENTS.md#platform--capacitor).

## Platform Detection

```typescript
import { Capacitor } from "@capacitor/core";

// Check if running on native platform (iOS/Android)
if (Capacitor.isNativePlatform()) {
  // Native-only code
}

// Get specific platform
const platform = Capacitor.getPlatform(); // 'ios' | 'android' | 'web'
```

### App preview (development only)

`useAppUi()` gates UI that only exists in the native apps, so those screens can
be reviewed in a desktop browser. Settings → Advanced → App preview turns it on
in dev builds (and web builds started with `VITE_APP_PREVIEW=true`); the toggle
does not exist in a normal production build.

```typescript
const appUi = useAppUi(); // { enabled, preview, nfc, camera, accelerometer }

{appUi.nfc && <ReaderActivityControl ... />}
```

Preview reports every capability as present and simulates NFC operations
(`src/lib/nfcPreview.ts`, outcome chosen next to the toggle), which is enough to
walk through contextual reader controls' waiting, re-tap,
verification-failure and error states. Local read sessions are simulated inside `readTag`/`readRaw`, so the
home scan button holds, cancels through `cancelSession()` and times out like a
reader-mode session. Nothing behind the UI works: plugin calls still need
`Capacitor.isNativePlatform()`, and preview must never gate one.

The preview state persists through Capacitor Preferences, so it survives the reloads that dev work causes; turn it off from the same toggle.

---

## Capacitor Plugins

### Core Plugins

| Plugin                     | Purpose                                               |
| -------------------------- | ----------------------------------------------------- |
| `@capacitor/core`          | Core platform API                                     |
| `@capacitor/app`           | App lifecycle, deep linking, back button handling     |
| `@capacitor/browser`       | In-app browser for external links                     |
| `@capacitor/clipboard`     | Clipboard read/write                                  |
| `@capacitor/device`        | Device info (model, OS version, etc.)                 |
| `@capacitor/filesystem`    | File system access                                    |
| `@capacitor/haptics`       | Vibration/haptic feedback                             |
| `@capacitor/network`       | Network status detection                              |
| `@capacitor/preferences`   | Local storage (use instead of localStorage on native) |
| `@capacitor/screen-reader` | Screen reader detection                               |
| `@capacitor/share`         | Native share sheet                                    |
| `@capacitor/status-bar`    | Status bar control                                    |
| `@capacitor/text-zoom`     | Text size accessibility                               |

### Community & Third-Party Plugins

| Plugin                               | Purpose                              |
| ------------------------------------ | ------------------------------------ |
| `@capacitor-community/bluetooth-le`  | Bluetooth LE connections to Core     |
| `@capacitor-community/keep-awake`    | Screen wake lock                     |
| `@capacitor-firebase/authentication` | Firebase auth                        |
| `@capacitor-mlkit/barcode-scanning`  | Camera barcode scanning              |
| `@capawesome/capacitor-app-review`   | Native app store review prompts      |
| `@capawesome/capacitor-badge`        | App icon notification count          |
| `@capawesome/capacitor-live-update`  | OTA live updates                     |
| `capacitor-plugin-safe-area`         | Safe area insets for notched devices |
| `capacitor-zeroconf`                 | Zeroconf/Bonjour network discovery   |

`capacitor-zeroconf` is patched with `patch-package` (`patches/capacitor-zeroconf+4.0.0.patch`, applied by the `postinstall` script). Upstream acquires the Android Wi-Fi multicast lock on the first watch and only releases it in `close()`, which the app never calls because `useNetworkScan` uses `unwatch()` to keep JmDNS warm. A held multicast lock disables the Wi-Fi chip's multicast filter, so the CPU wakes for every mDNS and broadcast frame for the rest of the process lifetime. The patch takes the lock per watch, releases it when the last watch is removed, and re-registers the listener on every `watch()` call so later scans receive events again. The patch also makes the web fallback in `dist/esm/web.js` reject per call. Upstream creates one rejected promise when the module loads, and Vite bundles the fallback into the vendor chunk, so every platform logged an unhandled rejection at startup. The native part ships only with a store build. npm 12 blocks the tarball URL patch-package fetches, so regenerate the patch with:

```bash
npm_config_allow_remote=root npx patch-package capacitor-zeroconf --include '^(android/src/main/java|dist/esm/web\.js)'
sed -i 's/\r$//' patches/capacitor-zeroconf+4.0.0.patch
```

The upstream `web.js` uses CRLF line endings, which Git would rewrite in the patch. patch-package ignores trailing whitespace when it applies the patch, so the LF patch still applies.

NFC uses the app-local `ZaparooNfc` plugin (see [NFC bridge](#nfc-bridge)). Every plugin here is open source: the app installs nothing from a private package registry.

The app calls `@capacitor-community/bluetooth-le` through its raw `BluetoothLe` plugin (`src/lib/transport/ble/plugin.ts`), not its `BleClient` wrapper. `BleClient` runs every call for every peripheral through one queue, and a connect the plugin never answers would hold up every later call. `BleLink` runs its own GATT requests one at a time instead, because Android refuses a second request while one is in flight. The plugin's connect also discovers services (and on Android asks for a 512-byte MTU), so a connect that may meet a pairing prompt gets the full pairing timeout. On Android, `initialize()` asks for any missing Bluetooth permission, so a readiness check that must not prompt reads Capacitor's `checkPermissions()` for the plugin's aliases first. The plugin's manifest adds location permissions without a `maxSdkVersion`; the app manifest replaces them so Android 12 and newer never ask for location.

### NFC bridge

NFC uses the app-local `ZaparooNfc` plugin. Its JS contract is `src/lib/nativeNfc.ts`, and `src/lib/nfc.ts` owns sessions on top of it.

- Android bridge: `android/app/src/main/java/dev/wizzo/tapto/ZaparooNfcPlugin.java`
- iOS bridge: `ios/App/App/ZaparooNfcPlugin.swift`
- NDEF record helpers: `src/lib/ndef.ts`

On Android the adapter stays in reader mode whenever the activity is resumed, and tags are reported only while a scan session is open. Turning reader mode off as a session ends would let Android find the tag of that same tap again and dispatch it through the manifest's intent filters, starting a second copy of the app; with it on, a tag tapped while the app is open outside a session is ignored. Tags that arrive through the intent filters while the app is in the background or closed, including the one that launched it, are reported as `nfcTagScanned` too, and the launch tag is kept until a listener is added and marked `launchedApp`. `usePassiveNfcListener` runs a `launchedApp` tag once Core connects, or after 10 seconds without it, because a fresh activity never saw the app go to the background. The last tag seen stays current for `write`, `format`, `erase`, `makeReadOnly` and `connect`/`transceive`/`close`, and tag I/O runs on one background thread in call order. A format leaves the same tag handle without NDEF, so the write after it needs the tag presented again. MIFARE Classic cards often format correctly and then fail the NDEF check Android runs on the same tap, so `format` resolves on an I/O error that is not a lost tag, and the next tap confirms whether the format took.

On iOS a session is one `NFCTagReaderSession` polling ISO 14443 and ISO 15693. Each tag is connected and its NDEF message read before it is reported, and it stays connected until the session ends. `transceive` sends MIFARE commands (or APDUs to ISO 7816 tags) on that tag; `connect` and `close` do nothing. After a write the session polls again half a second later, so a tag still held is reported again and `writeTag()` can verify what it wrote. The app ending a session, the user cancelling and the system timeout all report `scanSessionCanceled`; other invalidations report `scanSessionError` with the system's message. iOS cannot format tags, has no NFC settings screen and does not report the antenna position, so those calls reject.

Changes to this bridge require native Android and iOS builds; they cannot ship as a web-only live update.

### Shake detection bridge

Shake-to-launch uses the app-local `ShakeDetector` plugin instead of a third-party package, because the previous plugin registered the Android accelerometer at game rate in `load()` and never released it.

- TypeScript adapter: `src/lib/shakeDetector.ts` (test mock in `src/lib/__mocks__/shakeDetector.ts`)
- Android bridge: `android/app/src/main/java/dev/wizzo/tapto/ShakeDetectorPlugin.java` (Square Seismic at about 15 Hz)
- iOS bridge: `ios/App/App/ShakeDetectorPlugin.swift` (CoreMotion accelerometer at about 15 Hz with a port of Seismic's detection window, so continuous shaking behaves the same as Android; while detection is on it also consumes the system shake gesture so iOS does not show its shake-to-undo alert)

`useShakeDetection` calls `start()` after subscribing and `stop()` on cleanup, so detection only runs while shake-to-launch is enabled and a Core is connected. Both platforms also stop sampling when the app leaves the foreground and restart it on return if JS still wants it. `isAvailable()` checks for an accelerometer without starting it. Changes to this bridge require native Android and iOS builds.

### Local media bridge

The app-local `LocalMedia` plugin plays media files from folders the user picks, instead of sending them to a Core. The contract is `src/lib/localMedia.ts`.

Android (`android/app/src/main/java/dev/wizzo/tapto/`):

- `LocalMediaPlugin.java`: folders, scanning and the playback bridge.
- `LocalMediaPlaybackService.java`: a media3 `MediaSessionService` that owns the one ExoPlayer and `MediaSession`. It is declared with `foregroundServiceType="mediaPlayback"` and is not exported.
- `LocalMediaPlayerActivity.java`: full-screen video with a media3 `PlayerView`.
- `LocalMediaImageActivity.java`: full-screen images with pinch, pan and double-tap zoom.

Folders use the Storage Access Framework. Android has no built-in folder, so every folder is `"linked"`. `addFolder()` opens `ACTION_OPEN_DOCUMENT_TREE`, takes a persisted read permission on the tree URI and stores `{ id, name, uri }` in the `LocalMedia` SharedPreferences. `removeFolder()` releases the permission and drops that folder's files from the index. A folder is `available` while the permission is still held and its root document can be queried. The app needs no storage permissions and does not use MediaStore.

`scan()` walks each available tree with `DocumentsContract` child-document queries on a single background thread, skips names that start with `.`, and keeps files whose lowercase extension is in the list. Paths are display names joined with `/` from the tree root, and `uri` is the document's `content://` URI. The result is written to `local-media-index.json` in the app files directory, which `getIndex()` reads. `showImage()` opens the image activity, which decodes the file off the main thread with `ImageDecoder` on API 28+, which handles HEIC and animated images and applies EXIF rotation itself, or `BitmapFactory` below that. AVIF needs Android 12 (API 31) or later. Decoding is sized to about twice the screen. http(s) images are downloaded first, up to 50 MB. A tap toggles the close button and system bars, except with TalkBack on.

The plugin and the video activity each drive the player through their own `MediaController`, so commands from the notification, lock screen or headset buttons reach JS as `playbackState` events. Events fire on every status change and once a second while playing. Audio keeps playing in the background with the media notification. Media3 moves the service in and out of the foreground. Media-session notifications do not need `POST_NOTIFICATIONS`, which the manifest still removes. Video opens the player activity over the app; leaving the app pauses it, and back or close stops it. `stop()` clears the player and unbinds, which lets the service drop the notification and stop. Controllers from other packages cannot load URIs into the session. `media3-exoplayer-hls` lets http(s) `.m3u8` streams play. If audio outlives the activity, the plugin reconnects on load.

iOS (`ios/App/App/LocalMediaPlugin.swift`, registered in `AppViewController.swift`):

The built-in folder is the app's Documents directory (id `"app"`, kind `"app"`, named "Zaparoo"). It is excluded from iCloud backup and cannot be removed. `UIFileSharingEnabled` and `LSSupportsOpeningDocumentsInPlace` in `Info.plist` let users add files through the Files app (On My iPhone → Zaparoo) or Finder. Linked folders come from `UIDocumentPickerViewController(forOpeningContentTypes: [.folder])` and are stored as bookmarks with a UUID id in `Application Support/LocalMedia/folders.json`. Stale bookmarks are refreshed when they resolve, and a folder is `available` while its bookmark resolves and the folder is reachable. Cancelling the picker resolves `{}`. Picking the app folder returns it instead of linking it again.

`scan()` walks the app folder and each linked folder on a serial background queue, opening the folder's security scope and wrapping the walk in a metadata-only `NSFileCoordinator` read. It skips hidden names and symlinks. `uri` is the file URL. iCloud Drive files that are not downloaded are indexed under their real name and URL. Newer iOS lists them by name, and size falls back to `totalFileSizeKey`. Older iOS lists them as hidden `.Name.ext.icloud` stubs, so the walk reads the stub's property list for the name and size and uses the real URL's resource values when they resolve. The index is written atomically to `Application Support/LocalMedia/index.json`, which is excluded from backup together with `folders.json`. The scan reads file modification dates, so `PrivacyInfo.xcprivacy` declares `NSPrivacyAccessedAPICategoryFileTimestamp` (`C617.1`, `3B52.1`).

`play()` and `showImage()` first bring a file local on a background queue with the linked folder's security scope open. If the item is ubiquitous and not current, the plugin calls `startDownloadingUbiquitousItem(at:)`, and a coordinated `NSFileCoordinator` read then waits until the file is on disk. This also covers other file providers. If the wait passes 60 seconds, the coordinator is cancelled, the scope is closed and the call rejects ("Could not open the file" for `play()`, "Could not open the image" for `showImage()`). A `play()` that finishes downloading after a newer `play()` or `stop()` resolves without doing anything, and so does a `showImage()` that finishes after a newer `showImage()`. Playback and images do not supersede each other.

`showImage({ uri, title })` presents a full-screen `QLPreviewController` with the title, pinch zoom, Done and share. It resolves once the viewer is presented and rejects if the file cannot be downloaded or previewed. `uri` can also be an http(s) URL. The plugin downloads it with an ephemeral `URLSession` (60-second resource timeout, 50 MB cap) into `Caches/LocalMediaImages`, naming the file with an image extension from the URL path or the response MIME type so QuickLook can preview it. The copy is deleted when the viewer is dismissed or the image is replaced, and the folder is cleared when the plugin loads. Showing another image while one is open replaces it in the same viewer. The linked folder's security scope stays open until the viewer is dismissed. The viewer does not touch playback, so audio keeps playing.

Playback uses one `AVPlayer` in the plugin with the `.playback` audio session, and `UIBackgroundModes` `audio` keeps it running in the background. For a linked-folder file, the folder's security scope stays open until the item is replaced or stopped. The plugin sets `MPNowPlayingInfoCenter` info (title, subtitle as artist, duration, elapsed time, rate) and handles the `MPRemoteCommandCenter` play, pause, toggle, stop and seek commands, which reach JS as `playbackState` events. Events fire on every status change and about once a second while playing. Video presents a full-screen `AVPlayerViewController` on the same player, with Picture in Picture off. Closing it stops playback, and iOS pauses video when the app leaves the foreground. Interrupted playback resumes when the system allows it. http(s) URLs, including HLS, play directly.

Changes to this bridge require native builds and cannot ship as a live update.

### Online authentication MFA bridge

Native Firebase remains the source of truth for Zaparoo Online sessions. The local `MfaAuthentication` plugin retains Firebase's non-serializable multi-factor resolver and completes TOTP challenges for email/password, Google, and Apple sign-in.

- TypeScript adapter: `src/lib/mfaAuthentication.ts`
- Android bridge: `android/app/src/main/java/dev/wizzo/tapto/MfaAuthenticationPlugin.java`
- iOS bridge: `ios/App/App/MfaAuthenticationPlugin.swift`
- Web fallback: `src/lib/mfaAuthentication.web.ts`

On native platforms, Google authorization and iOS Apple authorization use `@capacitor-firebase/authentication` with `skipNativeAuth: true`, then pass the temporary credential to the local bridge. Android Apple authorization runs inside the local bridge because Firebase owns that provider flow and must expose its MFA resolver directly. Resolvers stay in memory and are cleared after success, cancellation, or a new sign-in attempt.

Changes to this bridge require native Android and iOS builds; they cannot ship as a web-only live update.

---

## Feature Availability Checks

Always check feature availability before use. Hooks handle this pattern:

- `useNfcAvailabilityCheck()` - Checks NFC support at startup
- `useCameraAvailabilityCheck()` - Checks camera/barcode scanner
- `useAccelerometerAvailabilityCheck()` - Checks shake detection

Results are cached in `preferencesStore`:

```typescript
const nfcAvailable = usePreferencesStore((state) => state.nfcAvailable);
const cameraAvailable = usePreferencesStore((state) => state.cameraAvailable);
const accelerometerAvailable = usePreferencesStore(
  (state) => state.accelerometerAvailable,
);
```

### Implementing Feature Checks

```typescript
// Example: Check if NFC is available
import { Nfc } from "@/lib/nativeNfc";
import { Capacitor } from "@capacitor/core";

async function checkNfcAvailability(): Promise<boolean> {
  if (!Capacitor.isNativePlatform()) {
    return false;
  }

  try {
    const { nfc } = await Nfc.isSupported();
    if (!nfc) return false;

    const { isEnabled } = await Nfc.isEnabled();
    return isEnabled;
  } catch {
    return false;
  }
}
```

---

## NFC Session Management

Use the `withNfcSession()` helper from `src/lib/nfc.ts` for proper cleanup:

```typescript
import { withNfcSession } from "@/lib/nfc";

// Listeners are automatically cleaned up
const result = await withNfcSession<ScanResult>(async (event) => {
  // Handle tag scan
  const tag = event.nfcTag;
  return { uid: tag.id, data: tag.message };
});
```

### Key NFC Patterns

1. **Register all listeners before starting scan** - prevents race conditions
2. **Store listener handles for cleanup** - ensures proper resource management
3. **Distinguish user cancellation from errors** - check `error.message.includes("cancelled")`
4. **Stop sessions properly** - call `Nfc.stopScanSession()`, do NOT call `removeAllListeners()`

### NFC Write Pattern

```typescript
import { Nfc } from "@/lib/nativeNfc";
import { createNdefTextRecord } from "@/lib/ndef";

async function writeToTag(message: string): Promise<void> {
  // Create NDEF message
  const records = [createNdefTextRecord(message)];

  // Start write session
  await Nfc.startScanSession();

  try {
    // Wait for tag and write
    await new Promise<void>((resolve, reject) => {
      Nfc.addListener("nfcTagScanned", async ({ nfcTag }) => {
        try {
          await Nfc.write({ message: { records } });
          resolve();
        } catch (error) {
          reject(error);
        } finally {
          await Nfc.stopScanSession();
        }
      });

      Nfc.addListener("scanSessionCanceled", () => {
        reject(new Error("User cancelled"));
      });
    });
  } catch (error) {
    await Nfc.stopScanSession();
    throw error;
  }
}
```

---

## Haptic Feedback

Use the `useHaptics` hook for consistent haptic feedback:

```typescript
import { useHaptics } from "@/hooks/useHaptics";

function MyComponent() {
  const { impact, notification, vibrate } = useHaptics();

  const handlePress = () => {
    impact("light"); // "light" | "medium" | "heavy"
  };

  const handleSuccess = () => {
    notification("success"); // "success" | "warning" | "error"
  };

  const handleLongVibration = () => {
    vibrate(300); // duration in ms
  };
}
```

The hook:

- Respects user's haptics preference (`hapticsEnabled` in preferencesStore)
- Gracefully handles unsupported platforms
- No-ops on web

### Haptic Intent Pattern

Components use semantic `intent` props for appropriate haptic intensity:

```tsx
<Button
  intent="primary"    // Medium impact
  onClick={handleSave}
/>

<Button
  intent="destructive" // Heavy impact
  onClick={handleDelete}
/>
```

---

## Storage

### Capacitor Preferences (Recommended)

Use Capacitor Preferences instead of localStorage for native platforms:

```typescript
import { Preferences } from "@capacitor/preferences";

// Set value
await Preferences.set({
  key: "myKey",
  value: JSON.stringify(data),
});

// Get value
const { value } = await Preferences.get({ key: "myKey" });
const data = value ? JSON.parse(value) : defaultValue;

// Remove value
await Preferences.remove({ key: "myKey" });

// Clear all
await Preferences.clear();
```

### Preferences Store

For app settings, use `preferencesStore` which handles persistence automatically:

```typescript
import { usePreferencesStore } from "@/lib/preferencesStore";

// Read preference
const launchOnScan = usePreferencesStore((state) => state.launchOnScan);

// Update preference (automatically persisted)
const setLaunchOnScan = usePreferencesStore((state) => state.setLaunchOnScan);
setLaunchOnScan(true);
```

---

## Safe Area Handling

For notched devices (iPhone, Android with display cutouts):

```typescript
import { useStatusStore } from "@/lib/store";

// Get safe area insets
const safeInsets = useStatusStore((state) => state.safeInsets);

// Use in styles
<div style={{ paddingTop: safeInsets.top, paddingBottom: safeInsets.bottom }}>
  {content}
</div>
```

Safe area insets are populated on app initialization: from `capacitor-plugin-safe-area` on iOS, from CSS `env(safe-area-inset-*)` on web, and from `var(--safe-area-inset-*, env(safe-area-inset-*, 0px))` on Android. Capacitor's `SystemBars` plugin keeps these values accurate when the keyboard opens or the device rotates. The `capacitor-plugin-safe-area` raw window insets ignore the keyboard, which left a gap above it. Android WebView before 140 reports wrong `env()` values, so `SystemBars` injects the `--safe-area-inset-*` variables on Android 15 and newer. When a variable is unset, the `env()` value applies.

System bar icons follow the resolved app appearance. `App.tsx` reads `resolvedTheme` from the theme provider and sets both `StatusBar` and Capacitor's core `SystemBars` plugin to `Dark` (light icons) for the dark theme and `Light` (dark icons) for the light theme, again whenever the appearance changes. `capacitor.config.ts` still starts `SystemBars` as `DARK` until the app has resolved its theme. `SystemBars` re-applies its own style on every Android configuration change (rotation, fold, theme), so setting only `StatusBar` is not enough. On Android the theme in `styles.xml` disables the system bar contrast scrim and sets the window background that shows behind the navigation buttons; that native value is not theme-aware and does not change with the app appearance.

---

## App Lifecycle

### Back Button Handling (Android)

```typescript
import { App } from "@capacitor/app";

// Register back button handler
App.addListener("backButton", ({ canGoBack }) => {
  if (canGoBack) {
    window.history.back();
  } else {
    App.exitApp();
  }
});
```

Use `useBackButtonHandler` hook for consistent handling.

### App State Changes

```typescript
import { App } from "@capacitor/app";

App.addListener("appStateChange", ({ isActive }) => {
  if (isActive) {
    // App came to foreground
    refreshData();
  } else {
    // App went to background
    pauseOperations();
  }
});
```

### Deep Links

```typescript
import { App } from "@capacitor/app";

App.addListener("appUrlOpen", ({ url }) => {
  // Handle deep link
  const path = new URL(url).pathname;
  router.navigate(path);
});
```

---

## Network Status

```typescript
import { Network } from "@capacitor/network";

// Get current status
const status = await Network.getStatus();
console.log(status.connected); // boolean
console.log(status.connectionType); // "wifi" | "cellular" | "none" | "unknown"

// Listen for changes
Network.addListener("networkStatusChange", (status) => {
  if (!status.connected) {
    showOfflineMessage();
  }
});
```

---

## Keep Awake

Prevent the screen from sleeping only while it is needed. The display is the largest power draw on a phone, so pass a condition rather than holding the screen on for as long as a page is mounted:

```typescript
import { useKeepAwake } from "@/hooks/useKeepAwake";

function LongOperationScreen({ busy }: { busy: boolean }) {
  useKeepAwake(busy); // Screen stays on while busy is true and mounted

  return <div>Processing...</div>;
}
```

The Zap page uses `useKeepAwake(connected && keepScreenAwake)`: it acts as an always-ready reader while a Core is connected, and the "Keep screen on" reader setting lets users turn that off.

Or manually:

```typescript
import { KeepAwake } from "@capacitor-community/keep-awake";

await KeepAwake.keepAwake();
// ... do long operation ...
await KeepAwake.allowSleep();
```

---

## Barcode Scanning

```typescript
import { BarcodeScanner } from "@capacitor-mlkit/barcode-scanning";

async function scanBarcode() {
  // Check permission
  const { camera } = await BarcodeScanner.checkPermissions();
  if (camera !== "granted") {
    await BarcodeScanner.requestPermissions();
  }

  // Scan
  const { barcodes } = await BarcodeScanner.scan();
  return barcodes[0]?.rawValue;
}
```

Use `useCameraAvailabilityCheck()` to check if barcode scanning is available.

---

## Screen Reader Detection

```typescript
import { useScreenReaderEnabled } from "@/hooks/useScreenReaderEnabled";

function AccessibleComponent() {
  const isScreenReaderEnabled = useScreenReaderEnabled();

  if (isScreenReaderEnabled) {
    // Provide alternative UI or additional descriptions
    return <AccessibleVersion />;
  }

  return <StandardVersion />;
}
```

---

## Text Zoom

Support system text size preferences:

```typescript
import { usePreferencesStore } from "@/lib/preferencesStore";

const textZoomLevel = usePreferencesStore((state) => state.textZoomLevel);
// Applied via Capacitor TextZoom plugin on native
```

Use `useTextZoom()` hook to apply text zoom settings.

---

## Testing Capacitor Plugins

Mock Capacitor plugins in tests:

```typescript
// In test file or __mocks__/
vi.mock("@capacitor/preferences", () => ({
  Preferences: {
    get: vi.fn().mockResolvedValue({ value: null }),
    set: vi.fn().mockResolvedValue(undefined),
    remove: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock("@/lib/nativeNfc", () => ({
  Nfc: {
    isSupported: vi.fn().mockResolvedValue({ nfc: true }),
    isEnabled: vi.fn().mockResolvedValue({ isEnabled: true }),
    startScanSession: vi.fn().mockResolvedValue(undefined),
    stopScanSession: vi.fn().mockResolvedValue(undefined),
    addListener: vi.fn().mockReturnValue({ remove: vi.fn() }),
  },
}));
```

Common mocks are provided in `src/__mocks__/`.
