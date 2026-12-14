/**
 * Integration Test: colour schemes
 *
 * Picking a scheme on the Accessibility page recolours the whole app through
 * the theme provider, fixes its light/dark appearance and is persisted.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { render, screen } from "../../test-utils";
import { ThemeProvider } from "@/components/theme-provider";
import { usePreferencesStore } from "@/lib/preferencesStore";
import { deriveColorScheme } from "@/lib/colorSchemes";

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    Link: ({ children, to }: { children: React.ReactNode; to: string }) => (
      <a href={to}>{children}</a>
    ),
    createFileRoute: () => (options: unknown) => ({ options }),
    useRouter: () => ({ navigate: vi.fn() }),
  };
});

vi.mock("@/hooks/usePageHeadingFocus", () => ({
  usePageHeadingFocus: vi.fn(),
}));

import { AccessibilitySettings } from "@/routes/settings.accessibility";

const root = document.documentElement;

function renderPage() {
  return render(
    <ThemeProvider>
      <AccessibilitySettings />
    </ThemeProvider>,
  );
}

describe("colour schemes", () => {
  beforeEach(() => {
    usePreferencesStore.setState({
      _hasHydrated: true,
      appearance: "light",
      colorScheme: "zaparoo",
    });
  });

  afterEach(() => {
    root.removeAttribute("style");
    root.classList.remove("dark", "light");
  });

  it("recolours the app and fixes its appearance when a scheme is picked", async () => {
    const user = userEvent.setup();
    renderPage();

    expect(root).toHaveClass("light");
    expect(
      screen.getByRole("radiogroup", {
        name: "settings.accessibility.appearance",
      }),
    ).toBeInTheDocument();

    await user.selectOptions(
      screen.getByLabelText("settings.accessibility.colorScheme"),
      "nord",
    );

    const nord = deriveColorScheme("nord")!;
    expect(usePreferencesStore.getState().colorScheme).toBe("nord");
    expect(root).toHaveClass("dark");
    expect(root).not.toHaveClass("light");
    expect(root.style.getPropertyValue("--surface-base")).toBe(
      nord.tokens["--surface-base"],
    );
    expect(root.style.getPropertyValue("--interaction")).toBe(
      nord.tokens["--interaction"],
    );
    // The scheme decides light or dark, so the Appearance choice goes away.
    expect(
      screen.queryByRole("radiogroup", {
        name: "settings.accessibility.appearance",
      }),
    ).not.toBeInTheDocument();
  });

  it("restores the Zaparoo look and the Appearance choice", async () => {
    const user = userEvent.setup();
    usePreferencesStore.setState({ colorScheme: "solarized-light" });
    renderPage();

    expect(root.style.getPropertyValue("--surface-base")).toBe(
      deriveColorScheme("solarized-light")!.tokens["--surface-base"],
    );

    await user.selectOptions(
      screen.getByLabelText("settings.accessibility.colorScheme"),
      "zaparoo",
    );

    expect(root.style.getPropertyValue("--surface-base")).toBe("");
    expect(root).toHaveClass("light");
    expect(
      screen.getByRole("radiogroup", {
        name: "settings.accessibility.appearance",
      }),
    ).toBeInTheDocument();
  });

  it("lists every scheme by name", () => {
    renderPage();
    expect(
      screen.getByRole("option", {
        name: "settings.accessibility.colorSchemes.game-boy",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("option", {
        name: "settings.accessibility.colorSchemes.zaparoo",
      }),
    ).toBeInTheDocument();
  });
});
