import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { render } from "@/test-utils";
import { PairingGuide } from "@/components/PairingGuide";
import { PAIRING_GUIDE_STEPS } from "@/lib/pairingGuide";

describe("PairingGuide", () => {
  it("renders the steps of the initial platform in order", () => {
    render(<PairingGuide initialPlatform="mister" />);
    const list = screen.getByRole("list");
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual(PAIRING_GUIDE_STEPS.mister);
  });

  it("shows the steps of the selected platform", async () => {
    const user = userEvent.setup();
    render(<PairingGuide initialPlatform="mister" />);
    await user.selectOptions(
      screen.getByRole("combobox", { name: "pairingGuide.platformLabel" }),
      "windows",
    );
    const list = screen.getByRole("list");
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual(PAIRING_GUIDE_STEPS.windows);
  });

  it("hides the intro by default", () => {
    render(<PairingGuide initialPlatform="mister" />);
    expect(screen.queryByText("pairingGuide.intro")).toBeNull();
  });

  it("shows the intro with showIntro", () => {
    render(<PairingGuide initialPlatform="mister" showIntro />);
    expect(screen.getByText("pairingGuide.intro")).toBeDefined();
  });

  it("always shows the keep-showing line", () => {
    render(<PairingGuide initialPlatform="mister" />);
    expect(screen.getByText("pairingGuide.keepShowing")).toBeDefined();
  });
});
