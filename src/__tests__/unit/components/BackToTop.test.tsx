import { render, screen, fireEvent, waitFor } from "../../../test-utils";
import { useRef } from "react";
import { afterEach, vi, describe, it, expect } from "vitest";
import { BackToTop } from "@/components/BackToTop";
import {
  measureDialogScrollbar,
  measurePageRightGap,
} from "@/components/BackToTop.geometry";

// Mock lodash debounce
vi.mock("lodash", () => ({
  debounce: <T extends (...args: unknown[]) => unknown>(
    fn: T,
    _delay: number,
  ) => {
    const debouncedFn = (...args: Parameters<T>) => fn(...args);
    debouncedFn.cancel = vi.fn();
    return debouncedFn;
  },
}));

// Mock react-i18next
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

// Test component wrapper that creates a scroll container
function TestWrapper({
  threshold,
  scrollTop = 0,
}: {
  threshold?: number;
  scrollTop?: number;
}) {
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  // Set up initial scroll position
  if (scrollContainerRef.current) {
    Object.defineProperty(scrollContainerRef.current, "scrollTop", {
      value: scrollTop,
      writable: true,
    });
  }

  return (
    <div>
      <h1 tabIndex={-1}>Page title</h1>
      <div
        ref={scrollContainerRef}
        style={{ height: "400px", overflow: "auto" }}
        data-testid="scroll-container"
      >
        <div style={{ height: "1000px" }}>Long content</div>
      </div>
      <BackToTop
        scrollContainerRef={scrollContainerRef}
        threshold={threshold}
      />
    </div>
  );
}

describe("BackToTop", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("should render the back to top button", () => {
    render(<TestWrapper />);

    // Use hidden: true to find button inside aria-hidden container
    const button = screen.getByRole("button", {
      name: "backToTop",
      hidden: true,
    });
    expect(button).toBeInTheDocument();
  });

  it("retains pointer focus instead of moving it to the page heading", async () => {
    render(<TestWrapper />);
    const button = screen.getByRole("button", {
      name: "backToTop",
      hidden: true,
    });
    const container = screen.getByTestId("scroll-container");
    container.scrollTop = 400;
    fireEvent.scroll(container);
    await waitFor(() =>
      expect(button.parentElement).not.toHaveAttribute("inert"),
    );
    button.focus();
    fireEvent.click(button, { detail: 1 });
    expect(button).toHaveFocus();
    expect(
      screen.getByRole("heading", { name: "Page title" }),
    ).not.toHaveFocus();
  });

  it("should be hidden and inert by default when scroll position is 0", () => {
    render(<TestWrapper />);

    const button = screen.getByRole("button", {
      name: "backToTop",
      hidden: true,
    });
    expect(button.parentElement).toHaveAttribute("aria-hidden", "true");
    expect(button.parentElement).toHaveAttribute("inert");
  });

  it("should show when scrolled past threshold", async () => {
    render(<TestWrapper />);

    const container = screen.getByTestId("scroll-container");
    const button = screen.getByRole("button", {
      name: "backToTop",
      hidden: true,
    });

    // Mock scrollTop property
    Object.defineProperty(container, "scrollTop", {
      value: 400,
      writable: true,
    });

    // Trigger scroll event
    fireEvent.scroll(container);

    await waitFor(() => {
      expect(button.parentElement).toHaveAttribute("aria-hidden", "false");
      expect(button.parentElement).not.toHaveAttribute("inert");
    });
  });

  it("should use custom threshold", async () => {
    render(<TestWrapper threshold={500} />);

    const container = screen.getByTestId("scroll-container");
    const button = screen.getByRole("button", {
      name: "backToTop",
      hidden: true,
    });

    // Scroll to just below custom threshold
    Object.defineProperty(container, "scrollTop", {
      value: 300,
      writable: true,
    });

    fireEvent.scroll(container);

    await waitFor(() => {
      expect(button.parentElement).toHaveAttribute("aria-hidden", "true");
    });

    // Scroll past custom threshold
    Object.defineProperty(container, "scrollTop", {
      value: 600,
      writable: true,
    });

    fireEvent.scroll(container);

    await waitFor(() => {
      expect(button.parentElement).toHaveAttribute("aria-hidden", "false");
    });
  });

  it("should scroll to top when button is clicked", () => {
    render(<TestWrapper />);

    const container = screen.getByTestId("scroll-container");
    const button = screen.getByRole("button", {
      name: "backToTop",
      hidden: true,
    });

    // Mock scrollTo method
    const scrollToSpy = vi.fn();
    container.scrollTo = scrollToSpy;

    fireEvent.click(button);

    expect(scrollToSpy).toHaveBeenCalledWith({
      top: 0,
      behavior: "smooth",
    });
  });

  it("should avoid smooth scrolling when reduced motion is requested", () => {
    vi.spyOn(window, "matchMedia").mockReturnValue({
      matches: true,
    } as MediaQueryList);
    render(<TestWrapper />);

    const container = screen.getByTestId("scroll-container");
    const scrollToSpy = vi.fn();
    container.scrollTo = scrollToSpy;

    fireEvent.click(
      screen.getByRole("button", { name: "backToTop", hidden: true }),
    );

    expect(scrollToSpy).toHaveBeenCalledWith({
      top: 0,
      behavior: "auto",
    });
  });

  it("should jump rather than smooth scroll from far down a long list", () => {
    render(<TestWrapper />);

    const container = screen.getByTestId("scroll-container");
    Object.defineProperty(container, "clientHeight", { value: 400 });
    Object.defineProperty(container, "scrollTop", {
      value: 48000,
      writable: true,
    });
    const scrollToSpy = vi.fn();
    container.scrollTo = scrollToSpy;

    fireEvent.click(
      screen.getByRole("button", { name: "backToTop", hidden: true }),
    );

    expect(scrollToSpy).toHaveBeenCalledWith({ top: 0, behavior: "auto" });
  });

  it("should return keyboard focus to the page heading", () => {
    render(<TestWrapper />);

    const button = screen.getByRole("button", {
      name: "backToTop",
      hidden: true,
    });
    fireEvent.click(button, { detail: 0 });

    expect(screen.getByRole("heading", { name: "Page title" })).toHaveFocus();
  });

  it("should hide when scrolled back to top", async () => {
    render(<TestWrapper />);

    const container = screen.getByTestId("scroll-container");
    const button = screen.getByRole("button", {
      name: "backToTop",
      hidden: true,
    });

    // First scroll down
    Object.defineProperty(container, "scrollTop", {
      value: 400,
      writable: true,
    });
    fireEvent.scroll(container);

    await waitFor(() => {
      expect(button.parentElement).toHaveAttribute("aria-hidden", "false");
    });

    // Then scroll back to top
    Object.defineProperty(container, "scrollTop", {
      value: 0,
      writable: true,
    });
    fireEvent.scroll(container);

    await waitFor(() => {
      expect(button.parentElement).toHaveAttribute("aria-hidden", "true");
    });
  });

  it("should handle missing scroll container gracefully", () => {
    const emptyRef = { current: null };

    // Should render without throwing
    render(<BackToTop scrollContainerRef={emptyRef} />);

    // Button should still be rendered but hidden (use hidden: true to find it)
    const button = screen.getByRole("button", {
      name: "backToTop",
      hidden: true,
    });
    expect(button).toBeInTheDocument();
    expect(button.parentElement).toHaveAttribute("aria-hidden", "true");
    expect(button.parentElement).toHaveAttribute("inert");

    // Clicking should not throw even without a scroll container
    fireEvent.click(button);
    expect(button).toBeInTheDocument();
  });

  it("measures the page client edge with classic or overlay scrollbars and borders", () => {
    const container = document.createElement("div");
    vi.spyOn(container, "getBoundingClientRect").mockReturnValue(
      new DOMRect(256, 0, 844, 900),
    );
    let clientWidth = 829;
    let clientLeft = 0;
    Object.defineProperties(container, {
      clientWidth: { get: () => clientWidth },
      clientLeft: { get: () => clientLeft },
    });
    expect(measurePageRightGap(container, 1440)).toBe(355);
    clientWidth = 844;
    expect(measurePageRightGap(container, 1440)).toBe(340);
    clientLeft = 2;
    clientWidth = 827;
    expect(measurePageRightGap(container, 1440)).toBe(355);
  });

  it("clears a dialog's classic scrollbar and leaves overlay scrollbars alone", () => {
    const container = document.createElement("div");
    let clientWidth = 485;
    Object.defineProperties(container, {
      offsetWidth: { get: () => 500 },
      clientWidth: { get: () => clientWidth },
      clientLeft: { get: () => 0 },
    });
    expect(measureDialogScrollbar(container)).toBe(15);
    clientWidth = 500;
    expect(measureDialogScrollbar(container)).toBe(0);
  });

  it("keeps an equal margin above the end of a dialog's scroll area", () => {
    function DialogWrapper() {
      const ref = useRef<HTMLDivElement>(null);
      return (
        <div role="dialog" aria-label="Dialog">
          <div ref={ref} data-testid="dialog-scroll">
            Content
          </div>
          <BackToTop scrollContainerRef={ref} />
        </div>
      );
    }
    const rect = (bottom: number) =>
      ({
        bottom,
        top: 0,
        left: 0,
        right: 0,
        width: 0,
        height: bottom,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;
    vi.stubGlobal("innerHeight", 800);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        return this.dataset.testid === "dialog-scroll" ? rect(700) : rect(0);
      },
    );

    render(<DialogWrapper />);

    const button = screen.getByRole("button", {
      name: "backToTop",
      hidden: true,
    });
    const wrapper = button.parentElement as HTMLElement;
    expect(wrapper.style.bottom).toBe("calc(100px + 1rem)");
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
});
