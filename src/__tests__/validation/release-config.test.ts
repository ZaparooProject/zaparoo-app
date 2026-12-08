import { describe, expect, it } from "vitest";
import { readFileSync } from "fs";
import { resolve } from "path";
import { WHATS_NEW_ANNOUNCEMENTS } from "@/lib/whatsNew";

type PackageJson = {
  version: string;
  scripts: Record<string, string>;
};

const root = resolve(__dirname, "../../..");

function readProjectFile(path: string): string {
  return readFileSync(resolve(root, path), "utf-8");
}

function readPackageJson(): PackageJson {
  return JSON.parse(readProjectFile("package.json")) as PackageJson;
}

function requireMatch(source: string, pattern: RegExp, label: string): string {
  const match = source.match(pattern);
  if (!match?.[1]) {
    throw new Error(`Missing ${label}`);
  }
  return match[1];
}

describe("release configuration", () => {
  it("should keep app version surfaces aligned", () => {
    const packageJson = readPackageJson();
    const androidGradle = readProjectFile("android/app/build.gradle");
    const xcodeProject = readProjectFile(
      "ios/App/App.xcodeproj/project.pbxproj",
    );

    const androidVersionName = requireMatch(
      androidGradle,
      /versionName\s+"([^"]+)"/,
      "Android versionName",
    );
    const androidVersionCode = Number(
      requireMatch(androidGradle, /versionCode\s+(\d+)/, "Android versionCode"),
    );
    const iosMarketingVersions = [
      ...xcodeProject.matchAll(/MARKETING_VERSION = ([^;]+);/g),
    ].map((match) => match[1]);
    const iosBuildNumbers = [
      ...xcodeProject.matchAll(/CURRENT_PROJECT_VERSION = (\d+);/g),
    ].map((match) => Number(match[1]));

    expect(androidVersionName).toBe(packageJson.version);
    expect(new Set(iosMarketingVersions)).toEqual(
      new Set([packageJson.version]),
    );
    expect(new Set(iosBuildNumbers)).toEqual(new Set([androidVersionCode]));
    expect(androidVersionCode).toBe(34);
  });

  it("should use versioned live update channels", () => {
    const androidGradle = readProjectFile("android/app/build.gradle");
    const iosInfoPlist = readProjectFile("ios/App/App/Info.plist");
    const capacitorConfig = readProjectFile("capacitor.config.ts");
    const packageJson = readPackageJson();
    const publishScript = readProjectFile("scripts/live-update.sh");

    expect(androidGradle).toContain(
      'resValue "string", "capawesome_live_update_default_channel", "production-" + defaultConfig.versionCode',
    );
    expect(iosInfoPlist).toContain("CapawesomeLiveUpdateDefaultChannel");
    expect(iosInfoPlist).toContain("production-$(CURRENT_PROJECT_VERSION)");
    expect(capacitorConfig).not.toContain('defaultChannel: "production"');
    expect(packageJson.scripts["live-update"]).toBe(
      "bash scripts/live-update.sh",
    );
    expect(publishScript).toContain("^production-[0-9]+$");
  });

  it("should always publish live updates with update checks on", () => {
    const publishScript = readProjectFile("scripts/live-update.sh");
    const liveUpdateHook = readProjectFile("src/hooks/useLiveUpdate.ts");
    // The publish script looks for this log message to catch a bundle built
    // with checks off; it must match the hook.
    const disabledMessage = "LiveUpdate: Sync disabled for this build";

    expect(publishScript).toContain(
      "VITE_DISABLE_LIVE_UPDATE_SYNC=false npm run build:web",
    );
    expect(publishScript).toContain(disabledMessage);
    expect(liveUpdateHook).toContain(disabledMessage);
  });

  it("should check self-hosted live updates only from JS", () => {
    const capacitorConfig = readProjectFile("capacitor.config.ts");

    // The native background strategy syncs from Capawesome Cloud only.
    expect(capacitorConfig).toContain('autoUpdateStrategy: "none"');
    expect(capacitorConfig).not.toMatch(/LiveUpdate: \{[^}]*\bappId:/);
    expect(capacitorConfig).toContain("readyTimeout: 10000");
    expect(capacitorConfig).toContain("-----BEGIN PUBLIC KEY-----");
  });

  it("should use RevenueCat-compatible Android activity launch mode", () => {
    const androidManifest = readProjectFile(
      "android/app/src/main/AndroidManifest.xml",
    );

    const mainActivity = requireMatch(
      androidManifest,
      /(<activity\b(?=[^>]*android:name="\.MainActivity")[^>]*>)/,
      "MainActivity manifest element",
    );

    expect(mainActivity).toContain('android:launchMode="singleTop"');
    expect(mainActivity).not.toContain('android:launchMode="singleTask"');
  });

  it("should target iPhone and iPad with every iPad orientation", () => {
    const xcodeProject = readProjectFile(
      "ios/App/App.xcodeproj/project.pbxproj",
    );
    const iosInfoPlist = readProjectFile("ios/App/App/Info.plist");
    const deviceFamilies = [
      ...xcodeProject.matchAll(/TARGETED_DEVICE_FAMILY = ([^;]+);/g),
    ].map((match) => match[1]);
    const ipadOrientations = requireMatch(
      iosInfoPlist,
      /<key>UISupportedInterfaceOrientations~ipad<\/key>\s*<array>([\s\S]*?)<\/array>/,
      "iPad orientations",
    );

    expect(deviceFamilies.length).toBeGreaterThan(0);
    expect(new Set(deviceFamilies)).toEqual(new Set(['"1,2"']));
    for (const orientation of [
      "Portrait",
      "PortraitUpsideDown",
      "LandscapeLeft",
      "LandscapeRight",
    ]) {
      expect(ipadOrientations).toContain(
        `<string>UIInterfaceOrientation${orientation}</string>`,
      );
    }
  });

  it("should name an iOS launch storyboard that exists in the bundle", () => {
    const iosInfoPlist = readProjectFile("ios/App/App/Info.plist");
    const xcodeProject = readProjectFile(
      "ios/App/App.xcodeproj/project.pbxproj",
    );
    const launchStoryboard = requireMatch(
      iosInfoPlist,
      /<key>UILaunchStoryboardName<\/key>\s*<string>([^<]+)<\/string>/,
      "UILaunchStoryboardName",
    );

    // App Store Connect rejects iPad multitasking builds (error 90476) when
    // this is not the storyboard's name without its extension.
    expect(launchStoryboard).toBe("LaunchScreen");
    expect(
      readProjectFile(`ios/App/App/Base.lproj/${launchStoryboard}.storyboard`),
    ).toContain('launchScreen="YES"');
    expect(xcodeProject).toContain(
      `/* ${launchStoryboard}.storyboard in Resources */`,
    );
    expect(iosInfoPlist).not.toContain("UIRequiresFullScreen");
  });

  it("should enable the iOS In-App Purchase capability", () => {
    const xcodeProject = readProjectFile(
      "ios/App/App.xcodeproj/project.pbxproj",
    );

    expect(xcodeProject).toMatch(
      /com\.apple\.InAppPurchase = \{\s+enabled = 1;/,
    );
  });

  it("should keep purchase previews out of release workflow builds", () => {
    const releaseWorkflow = readProjectFile(".github/workflows/build.yaml");

    expect(releaseWorkflow).toMatch(/^\s*run:\s*npm run build\s*$/m);
    expect(releaseWorkflow).toMatch(/^\s*run:\s*npm run build:core\s*$/m);
    expect(releaseWorkflow).not.toContain("VITE_PURCHASE_PREVIEW");
  });

  it("should have What's New release keys for native and live-update builds", () => {
    const packageJson = readPackageJson();
    const androidGradle = readProjectFile("android/app/build.gradle");
    const androidVersionCode = requireMatch(
      androidGradle,
      /versionCode\s+(\d+)/,
      "Android versionCode",
    );
    const nativeReleaseKey = `native:${packageJson.version}+${androidVersionCode}`;
    const liveReleaseKey = `live:${packageJson.version}-ota.1`;

    expect(
      WHATS_NEW_ANNOUNCEMENTS.some((announcement) =>
        announcement.releaseKeys.includes(nativeReleaseKey),
      ),
    ).toBe(true);
    expect(
      WHATS_NEW_ANNOUNCEMENTS.some((announcement) =>
        announcement.releaseKeys.includes(liveReleaseKey),
      ),
    ).toBe(true);
  });

  it("should map the current live update and never reuse a release key", () => {
    const releaseKeys = WHATS_NEW_ANNOUNCEMENTS.flatMap(
      (announcement) => announcement.releaseKeys,
    );
    const currentLiveUpdate = WHATS_NEW_ANNOUNCEMENTS.find((announcement) =>
      announcement.releaseKeys.includes("live:1.14.1-ota.3"),
    );

    expect(new Set(releaseKeys).size).toBe(releaseKeys.length);
    expect(currentLiveUpdate?.version).toBe("2.0.0");
  });

  it("should map the 2.0.3 and 2.1.0 live updates and the 2.2.0 store release", () => {
    const versionFor = (releaseKey: string) =>
      WHATS_NEW_ANNOUNCEMENTS.find((announcement) =>
        announcement.releaseKeys.includes(releaseKey),
      )?.version;

    for (const releaseKey of [
      "live:1.14.1-ota.4",
      "live:2.0.0-ota.2",
      "live:2.0.1-ota.2",
      "live:2.0.2-ota.2",
      "live:1.14.1-ota.5",
      "live:2.0.0-ota.3",
      "live:2.0.1-ota.3",
      "live:2.0.2-ota.3",
    ]) {
      expect(versionFor(releaseKey)).toBe("2.0.3");
    }
    for (const releaseKey of [
      "live:1.14.1-ota.6",
      "live:2.0.0-ota.4",
      "live:2.0.1-ota.4",
      "live:2.0.2-ota.4",
      "live:1.14.1-ota.7",
      "live:2.0.0-ota.5",
      "live:2.0.1-ota.5",
      "live:2.0.2-ota.5",
    ]) {
      expect(versionFor(releaseKey)).toBe("2.1.0");
    }
    for (const releaseKey of ["native:2.2.0+34", "live:2.2.0-ota.1"]) {
      expect(versionFor(releaseKey)).toBe("2.2.0");
    }
    for (const releaseKey of [
      "native:2.0.0+31",
      "native:2.0.1+32",
      "native:2.0.2+33",
    ]) {
      expect(versionFor(releaseKey)).toBe("2.0.0");
    }
  });
});
