import { describe, expect, it } from "vitest";
import { parseClientsPaired } from "@/lib/clientsPaired";

describe("parseClientsPaired", () => {
  it("accepts a valid payload", () => {
    expect(
      parseClientsPaired({ clientId: "client-1", clientName: "Pixel" }),
    ).toEqual({ clientId: "client-1", clientName: "Pixel" });
  });

  it("defaults a missing name to empty", () => {
    expect(parseClientsPaired({ clientId: "client-1" })).toEqual({
      clientId: "client-1",
      clientName: "",
    });
  });

  it("returns null for a non-object", () => {
    expect(parseClientsPaired("nope")).toBeNull();
    expect(parseClientsPaired(null)).toBeNull();
    expect(parseClientsPaired(["client-1"])).toBeNull();
  });

  it("returns null without a clientId", () => {
    expect(parseClientsPaired({ clientName: "Pixel" })).toBeNull();
  });
});
