import { useEffect, useState } from "react";

/** The viewport loses at least this much height to an on-screen keyboard. */
const KEYBOARD_MIN_HEIGHT_PX = 150;

function isTextEntry(element: Element | null): boolean {
  if (!(element instanceof HTMLElement)) return false;
  if (element.isContentEditable) return true;
  if (element instanceof HTMLTextAreaElement) return !element.readOnly;
  if (element instanceof HTMLInputElement) {
    return (
      !element.readOnly &&
      ![
        "button",
        "checkbox",
        "color",
        "file",
        "hidden",
        "image",
        "radio",
        "range",
        "reset",
        "submit",
      ].includes(element.type)
    );
  }
  return false;
}

/**
 * Whether a phone's on-screen keyboard is up: a text field has focus and the
 * visible viewport has shrunk well below its full height. A hardware keyboard
 * leaves the viewport alone, so it never counts.
 */
export function useSoftKeyboardOpen(): boolean {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const viewport = window.visualViewport;
    // Full height depends on orientation, so it is kept per width. Rotating
    // with the keyboard up still compares against that orientation's full
    // height once it has been seen.
    const fullHeights = new Map<number, number>();
    const currentHeight = () => viewport?.height ?? window.innerHeight;
    fullHeights.set(window.innerWidth, currentHeight());

    const update = () => {
      const height = currentHeight();
      const width = window.innerWidth;
      const typing = isTextEntry(document.activeElement);
      const known = fullHeights.get(width);
      // A first look at an orientation mid-typing may be keyboard-shortened.
      if (known === undefined || height > known) {
        fullHeights.set(width, height);
      }
      const fullHeight = fullHeights.get(width)!;
      setOpen(typing && fullHeight - height >= KEYBOARD_MIN_HEIGHT_PX);
    };
    // Focus moving between fields passes through the body; look once it lands.
    let pending: ReturnType<typeof setTimeout> | undefined;
    const updateAfterFocus = () => {
      clearTimeout(pending);
      pending = setTimeout(update, 0);
    };

    const target: EventTarget = viewport ?? window;
    target.addEventListener("resize", update);
    document.addEventListener("focusin", updateAfterFocus);
    document.addEventListener("focusout", updateAfterFocus);
    return () => {
      clearTimeout(pending);
      target.removeEventListener("resize", update);
      document.removeEventListener("focusin", updateAfterFocus);
      document.removeEventListener("focusout", updateAfterFocus);
    };
  }, []);

  return open;
}
