# Deployment & Live Updates

This guide covers over-the-air (OTA) live updates, store releases and local native builds.

## Live Updates

Live updates push binary-compatible JS/HTML/CSS changes to users without app store review. Bundles are self-hosted on the Zaparoo update CDN (bunny.net storage zone `zaparoo-updates`, served at `https://updates.zaparoo.org`) and applied by `@capawesome/capacitor-live-update`. Do not use Live Updates for native dependency, Capacitor plugin, permission, or plugin configuration changes.

### How It Works

1. The app starts and calls `ready()`, then fetches `https://updates.zaparoo.org/ZaparooProject/zaparoo-app/live/<channel>/manifest.json` for its versioned channel.
2. If the manifest names a bundle that is not running, not already staged and not rolled back, the app downloads the zip and stages it with `setNextBundle()`. The plugin rejects a zip whose signature does not match `publicKey`.
3. The next time the app starts, the new bundle is active.

The check also runs when the app returns to the foreground, at most once an hour. A missing manifest (HTTP 404) means the channel has no update. Network and download errors are logged as warnings and retried on the next start or resume.

### Configuration

Located in `capacitor.config.ts`:

```typescript
LiveUpdate: {
  autoUpdateStrategy: "none",
  readyTimeout: 10000,
  publicKey: "-----BEGIN PUBLIC KEY-----...",
}
```

`autoUpdateStrategy` stays `"none"` and there is no `appId`: the plugin's native automatic updates only talk to Capawesome Cloud. The update check lives in `src/lib/liveUpdate.ts`.

### The `useLiveUpdate` Hook

Called in `App.tsx` after successful render:

- Calls `ready()` to signal the app loaded successfully, which enables automatic rollback protection
- Records a rolled-back bundle so the app does not download it again
- Stops Capawesome Cloud sync on older builds (see below)
- Checks the self-hosted manifest, then again on resume at most once an hour

Local device test builds share the store build number, so they read the same versioned channel. Build their web assets with `VITE_DISABLE_LIVE_UPDATE_SYNC=true` so a test install does not download the production bundle and switch to it on the next cold start. `ready()` still runs. Never set this for store or CI builds.

If a bad update crashes the app before `ready()` is called, the plugin automatically rolls back to the previous working version.

### Builds 33 and Older

Store builds 30 to 33 (1.14.1 to 2.0.2) were built with the Capawesome Cloud `appId` and `autoUpdateStrategy: "background"`, so their native code syncs from Cloud on every start and resume. Once a bundle containing `src/lib/liveUpdate.ts` runs on them, `stopCloudAutoUpdate()` replaces the app ID with one that matches no Cloud app (`setConfig()`, kept until the native app is updated), and from then on they read the self-hosted manifest like build 34 and later. They get that bundle through one last Cloud live update per channel, published after the same bundle is on the CDN. Installs that never opened the app before Cloud was cancelled stay on their old bundle until they install a store update.

### Versioned Channels

Zaparoo App 1.11.2 and newer use versioned channels. Each native build reads `production-<build-number>`:

- Android sets `capawesome_live_update_default_channel` to `production-` + `versionCode` in `android/app/build.gradle`.
- iOS sets `CapawesomeLiveUpdateDefaultChannel` to `production-$(CURRENT_PROJECT_VERSION)` in `ios/App/App/Info.plist`.

The channel is a folder on the CDN; it does not need to be created in advance. Never publish to a channel other than the one the target native build reads.

### OTA Display Versions

A live update can present a patch version newer than the installed native binary without changing the store release identity. For example, an OTA displayed as 1.13.1 can still target the 1.13.0 build 29 binary:

- Keep `package.json`, `package-lock.json`, Android `versionName`/`versionCode`, and iOS `MARKETING_VERSION`/`CURRENT_PROJECT_VERSION` unchanged at 1.13.0 and 29.
- Keep the versioned channel tied to the native build: `production-29`.
- Use the technical release key tied to that native version and OTA sequence: `live:1.13.0-ota.1`.
- Add a separate entry in `WHATS_NEW_ANNOUNCEMENTS` for the displayed OTA version, such as `version: "1.13.1"`, and map only the live release key to it.
- Keep the native release key, such as `native:1.13.0+29`, mapped to the original native announcement.

The About screen derives its visible OTA version from the announcement mapped to `VITE_RELEASE_KEY`. Without a mapped live release key, it continues to show the native package version.

For later OTAs on the same native build, increment the OTA sequence (`ota.2`, `ota.3`, and so on), add the matching announcement mapping, and update the release validation guard. Do not reuse a release key for different bundle contents.

The displayed version can be any bump, not just a patch. 1.15.0 shipped as a live update on the 1.14.1 build 30 binary: channel `production-30`, release key `live:1.14.1-ota.2`. 2.0.0 ships the same way as the third live update on that binary: channel `production-30`, release key `live:1.14.1-ota.3`. `live:1.14.1-ota.1` stays mapped to the 1.14.1 announcement and `live:1.14.1-ota.2` to 1.15.0. The 2.0.0 store release (native `2.0.0+31`, channel `production-31`, release key `live:2.0.0-ota.1`) reuses the 2.0.0 announcement so people who already received 2.0.0 over the air do not see it again. 2.0.1 (native `2.0.1+32`, channel `production-32`, release key `live:2.0.1-ota.1`) adds iPad support to the iOS target and reuses the same announcement. 2.0.2 (native `2.0.2+33`, channel `production-33`, release key `live:2.0.2-ota.1`) fixes the iOS launch storyboard name that blocked the 2.0.1 upload and reuses the same announcement. 2.0.3 ships as a live update on all four of those binaries: release keys `live:1.14.1-ota.4` (`production-30`), `live:2.0.0-ota.2` (`production-31`), `live:2.0.1-ota.2` (`production-32`) and `live:2.0.2-ota.2` (`production-33`), each built and uploaded separately because the key is baked into the bundle. The next store release must use a version above 2.0.3. 2.1.0 is a live update on the same four builds: channels `production-30` to `production-33`, release keys `live:1.14.1-ota.6`, `live:2.0.0-ota.4`, `live:2.0.1-ota.4` and `live:2.0.2-ota.4`. Those builds have no Bluetooth plugin, so `isBluetoothTransportSupported()` keeps Bluetooth off there. The same release moved those builds to self-hosted live updates with release keys `live:1.14.1-ota.7`, `live:2.0.0-ota.5`, `live:2.0.1-ota.5` and `live:2.0.2-ota.5`, still mapped to the 2.1.0 announcement (branch `release/live-update-migration`). 2.2.0 build 34 is the next store release (channel `production-34`, release key `live:2.2.0-ota.1`) and the first native build with the Bluetooth and local media plugins. Its announcement lists those two features and the changes merged after the 2.1.0 live update; everything in 2.1.0 already reached users.

### Pushing a Live Update

```bash
LIVE_UPDATE_CHANNEL="production-34" VITE_RELEASE_KEY="live:2.2.0-ota.1" npm run live-update
LIVE_UPDATE_CHANNEL="production-34" VITE_RELEASE_KEY="live:2.2.0-ota.1" npm run live-update -- --dry-run
```

`scripts/live-update.sh`:

1. Requires `LIVE_UPDATE_CHANNEL` (`production-<build>`) and `VITE_RELEASE_KEY` (`live:...`), and refuses `VITE_DISABLE_LIVE_UPDATE_SYNC=true`
2. Builds the web assets (`npm run build:web`) and zips `dist/`
3. Signs the zip with `live-update-private.pem` and checks the signature against the `publicKey` in `capacitor.config.ts`
4. Writes `manifest.json` with the bundle ID (`<release key>-<first 12 hex of the SHA-256>`), release key, URL, SHA-256, signature, time and commit
5. Uploads the zip, reads it back from the CDN and compares the SHA-256, then uploads `manifest.json`

`--dry-run` stops after step 4 and leaves the files in `live-update-out/<channel>/` (gitignored). Uploading needs the storage zone password as `BUNNY_STORAGE_PASSWORD`, from the environment or from `.env.live-update.local` in the project root (gitignored). Each native build needs its own upload, because the release key is baked into the bundle.

The CDN caches `manifest.json` for about a minute (a pull zone edge rule on `/ZaparooProject/zaparoo-app/live/*/manifest.json`), so phones see a new manifest within a minute or two. Bundle zips are never overwritten: a new build gets a new file name.

### Listing Deployed Updates

```bash
curl -s https://updates.zaparoo.org/ZaparooProject/zaparoo-app/live/production-34/manifest.json | jq 'del(.signature)'
```

---

## When to Use Live Updates vs Store Release

### Live Update (instant, no review)

Use for:

- UI bug fixes
- JavaScript logic fixes
- New features using existing native plugins
- Translation updates
- Styling changes
- Route/navigation changes

### Store Release (requires app store review)

Required for:

- Adding/updating Capacitor plugins
- Native code changes (Swift/Kotlin)
- New iOS/Android permissions
- Capacitor version upgrades
- Plugin configuration changes in `capacitor.config.ts`

### Store Release Checklist

1. Choose the release version and next store build number.
2. Bump version files in lockstep:
   - `package.json` (`version`)
   - `package-lock.json` (top-level and root package `version`)
   - `android/app/build.gradle` (`versionCode`, `versionName`)
   - `ios/App/App.xcodeproj/project.pbxproj` (`MARKETING_VERSION`, `CURRENT_PROJECT_VERSION`)
3. Increment both platform build numbers on every store release. Android `versionCode` and iOS `CURRENT_PROJECT_VERSION` must match so versioned live update channels line up.
4. Confirm `src/lib/whatsNew.ts` has announcement `releaseKeys` for both the native version/build and first OTA release, e.g. `native:1.11.2+27` and `live:1.11.2-ota.1`.
5. Confirm the release guard in `src/__tests__/validation/release-config.test.ts` covers the version/channel invariants.
6. After Capacitor upgrades, confirm GitHub Actions and the local build machines use a Node.js version supported by `@capacitor/cli`. Capacitor 8 requires Node 22+.
7. Check About page credits in `src/routes/settings.about.tsx`:
   - translation credits
   - active Patreon CSV export names
   - Patreon tier coloring (`#F1C40D` Sponsor styling for active pledges of US$25/month or more; all lower pledges use the default white text)
8. Run validation:
   - `npm run typecheck`
   - `npm run format:check`
   - `npm run lint`
   - `npm run test -- --run`
9. Run `npm run sync` when native Live Update config changes and inspect generated native config diffs.
10. Optionally run `npm run build:web` for a web-only production build. Run `npm run build` only when ready for Capacitor sync/native file updates.
11. Commit the release prep changes.
12. Create and push the version tag:

```bash
git tag v1.11.2
git push origin v1.11.2
```

13. Confirm the tag's GitHub release artifacts complete, then build the Android bundle and iOS archive from the tag (see [Native Builds](#native-builds)).
14. Submit/release from App Store Connect and Google Play Console. The new build's live update channel needs no setup; publish to `production-<build>` when its first live update is ready.

### Failed Release Tags

`v1.11.0`, `v1.11.1`, and `v1.12.0` are abandoned failed tags. Do not submit or promote builds from those tags.

`v1.14.0` can never be used again. Pushing it published an immutable GitHub release, and that release was later deleted, so GitHub permanently reserves the tag name. The release shipped as 1.14.1 instead. Once a version tag's release workflow has run, fix problems in a new patch version rather than deleting and recreating the tag.

`v2.0.1` build 32 never reached App Store Connect. The upload was rejected with error 90476 because `UILaunchStoryboardName` was `LaunchScreen.storyboard` instead of `LaunchScreen`, which Apple only checks once an app supports iPad multitasking. The next store builds for both platforms are 2.0.2 build 33.

`v1.13.0` shipped only on Android outside France. iOS and French Android users went from 1.11.2 straight to 1.14.1, so the 1.14.1 What's New announcement repeats the 1.13.0 items.

---

## Code Signing

Live updates are signed with a private key to prevent unauthorized code injection.

| File                      | Location                  | Purpose                    |
| ------------------------- | ------------------------- | -------------------------- |
| `live-update-private.pem` | Project root (gitignored) | Signs update bundles       |
| Public key                | `capacitor.config.ts`     | Verifies updates on device |

The app will reject any update that doesn't match the public key signature. The signature is SHA-256 with RSA over the zip file, which is what `openssl dgst -sha256 -sign` produces.

---

## Native Builds

Store builds are made locally: Android on Linux, iOS on a Mac with Xcode. Pushing a `v*.*.*` tag only runs the GitHub "Build and release web app" workflow, which builds the web and Core bundles and attaches them to a GitHub release.

### Local Files

These are gitignored and must be present before a store build:

| File                                     | Purpose                                                |
| ---------------------------------------- | ------------------------------------------------------ |
| `.env`                                   | `VITE_*` build values (RevenueCat keys, Rollbar token) |
| `src/firebase.json`                      | Web Firebase config                                    |
| `android/app/google-services.json`       | Android Firebase config                                |
| `ios/App/App/GoogleService-Info.plist`   | iOS Firebase config                                    |
| `android/keystore.properties`            | Android upload key (see below)                         |
| `~/.npmrc` auth for `npm.pkg.github.com` | Installs the `@capawesome-team` packages (`NPM_TOKEN`) |

GitHub Actions use Node 22 because Capacitor 8's CLI requires Node 22 or newer; use Node 22+ locally too.

### Android

`android/keystore.properties` points at the Play upload keystore. Paths are relative to `android/`:

```properties
storeFile=/path/to/upload-keystore.jks
storePassword=...
keyAlias=...
keyPassword=...
```

Without this file the release bundle is built unsigned. Build with JDK 21:

```bash
npm run build
cd android && JAVA_HOME=/path/to/jdk-21 ./gradlew bundleRelease
```

The bundle is `android/app/build/outputs/bundle/release/app-release.aab`. Check its signer with `./gradlew :app:signingReport` (the `release` variant must show `Config: release`), then upload it in Google Play Console.

### iOS

On the Mac, after `npm ci` (`npm run build` runs `cap sync`, which installs the pods):

```bash
npm run build
cd ios/App
xcodebuild -workspace App.xcworkspace -scheme App -configuration Release \
  -destination 'generic/platform=iOS' -archivePath build/App.xcarchive \
  -allowProvisioningUpdates archive
xcodebuild -exportArchive -archivePath build/App.xcarchive \
  -exportOptionsPlist ExportOptions.plist -exportPath build/export \
  -allowProvisioningUpdates
```

`ios/App/ExportOptions.plist` exports for App Store Connect with automatic signing for the project's team. Xcode must be signed in to an Apple ID on that team (Xcode > Settings > Accounts). Upload `build/export/App.ipa` with Xcode's Organizer or Transporter, or add `<key>destination</key><string>upload</string>` to the export options to upload during export.

### Environment Variables in Builds

`VITE_*` values come from `.env` at build time. Access them in code via:

```typescript
const apiKey = import.meta.env.VITE_APPLE_STORE_API;
```

---

## Build Variants

### Development Builds

```bash
npm run build:server  # Build with dev server URL enabled
npm run dev:server    # Start dev server mode
```

Requires `DEV_SERVER_IP` in `.env` file.

### Production Builds

```bash
npm run build        # Full production build with Capacitor sync
npm run build:web    # Web assets only (no Capacitor sync)
npm run build:core   # Build for embedded Core mode
```

### Syncing with Native Projects

```bash
npm run sync         # Sync web app with mobile platforms
npx cap open ios  # Open iOS project in Xcode
npx cap open android  # Open Android project in Android Studio
```

---

## Rollback Strategy

### Automatic Rollback

The live update plugin automatically rolls back if:

- App crashes before `ready()` is called
- Update fails to download completely
- Signature verification fails

### Manual Rollback

If a bad update gets past automatic protection:

1. Push a new live update with the fix
2. Or push a new live update with the previous version's code

There's no "rollback to previous version" command - you always push forward.

---

## Monitoring Updates

### Update Success Tracking

There is no update dashboard. Bundle downloads show in the bunny.net pull zone statistics for `updates.zaparoo.org`, and the release key of the running bundle is attached to Rollbar reports. A check that gets an error response or an invalid manifest, or a download that fails (including its signature check), is reported to Rollbar as a warning, `LiveUpdate: Update check failed`. A phone that can't reach the update server at all is not reported; it tries again on the next start or resume.

### Error Tracking

Rollbar integration captures:

- JavaScript errors post-update
- Update-related failures
- Version information with each error

Configure in `src/lib/logger.ts` with `VITE_ROLLBAR_ACCESS_TOKEN`.
