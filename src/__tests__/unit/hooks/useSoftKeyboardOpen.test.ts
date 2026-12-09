import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useSoftKeyboardOpen } from "@/hooks/useSoftKeyboardOpen";

function setViewportHeight(height: number) {
  Object.defineProperty(window, "innerHeight", {
    configurable: true,
    value: height,
  });
  window.dispatchEvent(new Event("resize"));
}

describe("useSoftKeyboardOpen", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    setViewportHeight(800);
    vi.useRealTimers();
  });

  it("is open while a field has focus and the keyboard takes the screen", () => {
    vi.useFakeTimers();
    setViewportHeight(800);
    const input = document.createElement("input");
    document.body.append(input);
    const { result } = renderHook(() => useSoftKeyboardOpen());

    act(() => {
      input.focus();
      vi.runAllTimers();
      setViewportHeight(500);
    });
    expect(result.current).toBe(true);

    act(() => setViewportHeight(800));
    expect(result.current).toBe(false);
  });

  it("stays closed when the viewport shrinks without a field in focus", () => {
    setViewportHeight(800);
    const { result } = renderHook(() => useSoftKeyboardOpen());

    act(() => setViewportHeight(500));

    expect(result.current).toBe(false);
  });

  it("stays closed for a hardware keyboard that leaves the viewport alone", () => {
    vi.useFakeTimers();
    setViewportHeight(800);
    const input = document.createElement("input");
    document.body.append(input);
    const { result } = renderHook(() => useSoftKeyboardOpen());

    act(() => {
      input.focus();
      vi.runAllTimers();
    });

    expect(result.current).toBe(false);
  });
});
