# Deployment & Live Updates

This guide covers CI/CD with Capawesome Cloud and over-the-air (OTA) live updates. For quick reference, see [AGENTS.md](../AGENTS.md#live-updates--cicd).

## Live Updates

The app uses Capawesome Cloud for OTA updates, allowing binary-compatible JS/HTML/CSS changes to be pushed directly to users without app store review. Do not use Live Updates for native dependency, Capacitor plugin, permission, or plugin configuration changes.

### How It Works

1. User opens app → syncs with Capawesome Cloud in background
2. If update available → downloads new bundle
3. User closes and reopens app → new version is active

### Configuration

Located in `capacitor.config.ts`:

```typescript
LiveUpdate: {
  appId: "your-app-id",
  autoUpdateStrategy: "background",
  readyTimeout: 10000,
  publicKey: "-----BEGIN PUBLIC KEY-----...",
}
```

### The `useLiveUpdate` Hook

Called in `App.tsx` after successful render:

- Calls `ready()` to signal the app loaded successfully
- Enables automatic rollback protection
- Syncs with update server in background

Local device test builds share the store build number, so they listen on the same versioned production channel. Build their web assets with `VITE_DISABLE_LIVE_UPDATE_SYNC=true` so a test install does not download the production bundle and switch to it on the next cold start. `ready()` still runs. Never set this for store or CI builds.

If a bad update crashes the app before `ready()` is called, the plugin automatically rolls back to the previous working version.

### Versioned Channels

Zaparoo App 1.11.2 and newer use Capawesome versioned channels. Each native build listens on `production-<build-number>`:

- Android sets `capawesome_live_update_default_channel` to `production-` + `versionCode` in `android/app/build.gradle`.
- iOS sets `CapawesomeLiveUpdateDefaultChannel` to `production-$(CURRENT_PROJECT_VERSION)` in `ios/App/App/Info.plist`.

The old shared `production` channel is only for older installed apps. Never deploy 1.11.2+ web bundles to shared `production`.

### OTA Display Versions

A live update can present a patch version newer than the installed native binary without changing the store release identity. For example, an OTA displayed as 1.13.1 can still target the 1.13.0 build 29 binary:

- Keep `package.json`, `package-lock.json`, Android `versionName`/`versionCode`, and iOS `MARKETING_VERSION`/`CURRENT_PROJECT_VERSION` unchanged at 1.13.0 and 29.
- Keep the versioned channel tied to the native build: `production-29`.
- Use the technical release key tied to that native version and OTA sequence: `live:1.13.0-ota.1`.
- Add a separate entry in `WHATS_NEW_ANNOUNCEMENTS` for the displayed OTA version, such as `version: "1.13.1"`, and map only the live release key to it.
- Keep the native release key, such as `native:1.13.0+29`, mapped to the original native announcement.

The About screen derives its visible OTA version from the announcement mapped to `VITE_RELEASE_KEY`. Without a mapped live release key, it continues to show the native package version.

For later OTAs on the same native build, increment the OTA sequence (`ota.2`, `ota.3`, and so on), add the matching announcement mapping, and update the release validation guard. Do not reuse a release key for different bundle contents.

The displayed version can be any bump, not just a patch. 1.15.0 shipped as a live update on the 1.14.1 build 30 binary: channel `production-30`, release key `live:1.14.1-ota.2`. 2.0.0 ships the same way as the third live update on that binary: channel `production-30`, release key `live:1.14.1-ota.3`. `live:1.14.1-ota.1` stays mapped to the 1.14.1 announcement and `live:1.14.1-ota.2` to 1.15.0. The 2.0.0 store release (native `2.0.0+31`, channel `production-31`, release key `live:2.0.0-ota.1`) reuses the 2.0.0 announcement so people who already received 2.0.0 over the air do not see it again. 2.0.1 (native `2.0.1+32`, channel `production-32`, release key `live:2.0.1-ota.1`) adds iPad support to the iOS target and reuses the same announcement. 2.0.2 (native `2.0.2+33`, channel `production-33`, release key `live:2.0.2-ota.1`) fixes the iOS launch storyboard name that blocked the 2.0.1 upload and reuses the same announcement. 2.0.3 ships as a live update on all four of those binaries: release keys `live:1.14.1-ota.4` (`production-30`), `live:2.0.0-ota.2` (`production-31`), `live:2.0.1-ota.2` (`production-32`) and `live:2.0.2-ota.2` (`production-33`), each built and uploaded separately because the key is baked into the bundle. The next store release must use a version above 2.0.3. 2.1.0 is a live update on the same four builds: channels `production-30` to `production-33`, release keys `live:1.14.1-ota.6`, `live:2.0.0-ota.4`, `live:2.0.1-ota.4` and `live:2.0.2-ota.4`. Those builds have no Bluetooth plugin, so `isBluetoothTransportSupported()` keeps Bluetooth off there.

### Moving Builds 30 to 33 to Self-Hosted Updates

This branch is the 2.1.0 live update plus `src/lib/liveUpdate.ts`, which stops Capawesome Cloud sync on these builds and reads the self-hosted manifest on `updates.zaparoo.org` instead. It ships with release keys `live:1.14.1-ota.7` (`production-30`), `live:2.0.0-ota.5` (`production-31`), `live:2.0.1-ota.5` (`production-32`) and `live:2.0.2-ota.5` (`production-33`), all mapped to the 2.1.0 announcement so nothing new is shown.

Publish from the main checkout (it holds `.env`, `src/firebase.json` and `live-update-private.pem`), one channel at a time, self-hosted first so the manifest already names the release when the Cloud bundle starts checking it:

```bash
LIVE_UPDATE_CHANNEL=production-30 VITE_RELEASE_KEY=live:1.14.1-ota.7 npm run live-update
LIVE_UPDATE_CHANNEL=production-30 VITE_RELEASE_KEY=live:1.14.1-ota.7 npm run live-update:cloud
```

The app skips a manifest whose release key matches the running bundle, so installs that got the bundle from Cloud do not download it again.

### Pushing a Live Update

```bash
LIVE_UPDATE_CHANNEL="production-27" VITE_RELEASE_KEY="live:1.11.2-ota.1" npm run live-update
```

This command:

1. Requires `LIVE_UPDATE_CHANNEL` so the bundle goes to the matching native build channel
2. Requires `VITE_RELEASE_KEY` so the app can identify the applied web bundle for the “What’s new” dialog
3. Builds the web assets (`npm run build:web`)
4. Signs the bundle with `live-update-private.pem`
5. Uploads to Capawesome Cloud with `releaseKey` as a custom property

### Listing Deployed Updates

```bash
npx @capawesome/cli apps:channels:list --app-id e96c260c-3271-4895-bff0-de9f8ca4d05a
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
6. After Capacitor upgrades, confirm GitHub Actions and Capawesome Cloud use a Node.js version supported by `@capacitor/cli`. Capacitor 8 requires Node 22+.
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

13. Confirm the tag's GitHub release artifacts complete, then start the iOS and Android builds for the tag in Capawesome Cloud and confirm they complete. Tags do not start Capawesome Cloud builds.
14. Create the protected live update channel for the new build number, `production-<build>`, before the build reaches users. A build whose channel does not exist never receives a live update:

```bash
npx @capawesome/cli apps:channels:create --app-id e96c260c-3271-4895-bff0-de9f8ca4d05a --name production-<build> --protected
```

15. Submit/release from App Store Connect and Google Play Console.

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

The app will reject any update that doesn't match the public key signature.

---

## CI/CD with Capawesome Cloud

The app uses Capawesome Cloud for building iOS and Android binaries.

### Configuration Files

- `capawesome.config.json` — Build commands and app configuration. It injects GitHub Packages auth via `NPM_TOKEN`.

### Build Process

1. Start an iOS or Android build for the release tag in Capawesome Cloud
2. Capawesome Cloud runs the build commands from `capawesome.config.json`
3. Builds iOS (IPA) and Android (AAB)
4. Artifacts available for download or auto-submission to stores

### Triggering a Build

Pushing a `v*.*.*` tag does not start Capawesome Cloud builds. It only runs the GitHub "Build and release web app" workflow, which builds the web and Core bundles and attaches them to a GitHub release. Start the iOS and Android builds manually in Capawesome Cloud and select the release tag.

### Build Runtime

GitHub Actions use Node 22 because Capacitor 8's CLI requires Node 22 or newer. If Capawesome Cloud builds fail with a Node version error, set the `NODE_VERSION` environment variable to `22` in the selected Capawesome Cloud environment.

### Required Secrets in Capawesome Cloud

| Secret                      | Purpose                                     |
| --------------------------- | ------------------------------------------- |
| `NPM_TOKEN`                 | GitHub Packages auth for private NFC plugin |
| `FIREBASE_CREDS`            | Web Firebase config (`src/firebase.json`)   |
| `GOOGLE_SERVICES_JSON`      | Android Firebase config                     |
| `GOOGLE_SERVICE_INFO_PLIST` | iOS Firebase config (base64 encoded)        |
| `VITE_GOOGLE_STORE_API`     | RevenueCat Android API key                  |
| `VITE_APPLE_STORE_API`      | RevenueCat iOS API key                      |
| `VITE_ROLLBAR_ACCESS_TOKEN` | Error tracking                              |
| `LIVE_UPDATE_PRIVATE_KEY`   | Live update bundle signing                  |

### Environment Variables in Builds

Secrets are injected as environment variables during build. Access them in code via:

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

Monitor in Capawesome Cloud dashboard:

- Download counts
- Success/failure rates
- Active version distribution

### Error Tracking

Rollbar integration captures:

- JavaScript errors post-update
- Update-related failures
- Version information with each error

Configure in `src/lib/logger.ts` with `VITE_ROLLBAR_ACCESS_TOKEN`.
