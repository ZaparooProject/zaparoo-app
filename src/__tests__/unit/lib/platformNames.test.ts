import { describe, expect, it } from "vitest";
import { platformDisplayName } from "@/lib/platformNames";

describe("platformDisplayName", () => {
  it.each([
    ["mister", "MiSTer"],
    ["linux", "Linux"],
    ["mac", "macOS"],
    ["LibreELEC", "LibreELEC"],
    [" rocknix ", "ROCKNIX"],
  ])("names %s as %s", (id, name) => {
    expect(platformDisplayName(id)).toBe(name);
  });

  it("shows an unknown platform as Core sent it", () => {
    expect(platformDisplayName("newplatform")).toBe("newplatform");
    expect(platformDisplayName("__proto__")).toBe("__proto__");
  });
});
