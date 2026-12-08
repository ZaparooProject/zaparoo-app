import { useCallback, useEffect, useRef, useState } from "react";
import {
  CoreAPI,
  CoreApiError,
  isHeldInputUnsupportedError,
} from "@/lib/coreApi";
import {
  useLiveCoreControls,
  type LiveCoreTarget,
} from "@/hooks/useLiveCoreControls";

// Matches Core's DefaultInputDelay between a tap's key down and key up, so a
// quick press still lasts long enough for frame-polled programs to see it.
const MIN_HOLD_MS = 40;

type HeldKey = {
  pointers: Set<number>;
  target: LiveCoreTarget;
  session: number;
  generation: number;
  pressedAt: number | null;
  tapped: boolean;
};

function holdName(keys: string): string {
  return /^\{(.+)\}$/.exec(keys)?.[1] ?? keys;
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Sends Controls remote input to the live Core. With held input, each key goes
 * down when its first pointer presses and up when its last pointer lifts, so
 * several keys can be held at once. Taps and holds share one queue to keep
 * Core's order.
 */
export function useHeldRemoteInput(options: {
  heldInputAvailable: boolean;
  onError: (error: unknown) => void;
  /** Runs after the live Core changed and pending input was dropped. */
  onInvalidated?: () => void;
}) {
  const { heldInputAvailable, onError, onInvalidated } = options;
  const [heldKeys, setHeldKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const queueRef = useRef<Promise<void>>(Promise.resolve());
  const heldRef = useRef(new Map<string, HeldKey>());
  const pointerKeysRef = useRef(new Map<number, string>());
  const generationRef = useRef(0);
  // Bumped only when the live Core changes. Unmounting keeps the session, so
  // the releases sent on the way out still reach the Core that holds the keys.
  const sessionRef = useRef(0);
  const unsupportedRef = useRef(false);
  const latestRef = useRef({ onError, onInvalidated });

  useEffect(() => {
    latestRef.current = { onError, onInvalidated };
  }, [onError, onInvalidated]);

  const publish = useCallback(() => {
    setHeldKeys((current) =>
      current.size === 0 && heldRef.current.size === 0
        ? current
        : new Set(heldRef.current.keys()),
    );
  }, []);

  // Core releases everything a connection holds when it rejects an input
  // request or the socket closes, so local state is dropped without sending
  // releases.
  const forgetHeldKeys = useCallback(() => {
    generationRef.current += 1;
    heldRef.current.clear();
    pointerKeysRef.current.clear();
    publish();
  }, [publish]);

  const handleInvalidated = useCallback(() => {
    // Nothing queued for the old Core may reach the new one, and the new
    // socket may reach a Core that can hold keys.
    sessionRef.current += 1;
    queueRef.current = Promise.resolve();
    unsupportedRef.current = false;
    forgetHeldKeys();
    latestRef.current.onInvalidated?.();
  }, [forgetHeldKeys]);

  const controls = useLiveCoreControls(handleInvalidated);
  const controlsRef = useRef(controls);
  useEffect(() => {
    controlsRef.current = controls;
  }, [controls]);

  const enqueue = useCallback(
    (
      session: number,
      getKeys: () => Promise<string | null> | string | null,
    ) => {
      const run = queueRef.current.then(async () => {
        if (session !== sessionRef.current) return;
        const keys = await getKeys();
        if (keys !== null && session === sessionRef.current) {
          await CoreAPI.inputKeyboard({ keys });
        }
      });
      queueRef.current = run.catch(() => undefined);
      return run;
    },
    [],
  );

  const reportError = useCallback(
    (target: LiveCoreTarget, error: unknown) => {
      if (!controlsRef.current.isCurrentTarget(target)) return;
      // Without a reply from Core (a timeout), the request may still have been
      // applied, so held keys stay tracked and their releases still go out.
      // Core ignores a release for a key it is not holding.
      if (error instanceof CoreApiError) forgetHeldKeys();
      latestRef.current.onError(error);
    },
    [forgetHeldKeys],
  );

  const sendTapTo = useCallback(
    (target: LiveCoreTarget, keys: string, session = sessionRef.current) => {
      enqueue(session, () => keys).catch((error: unknown) => {
        reportError(target, error);
      });
    },
    [enqueue, reportError],
  );

  const sendTap = useCallback(
    (keys: string) => {
      const target = controlsRef.current.captureTarget();
      if (target) sendTapTo(target, keys);
    },
    [sendTapTo],
  );

  const press = useCallback(
    (keys: string, pointerId: number) => {
      const target = controlsRef.current.captureTarget();
      if (!target) return;
      if (!heldInputAvailable || unsupportedRef.current) {
        sendTapTo(target, keys);
        return;
      }

      pointerKeysRef.current.set(pointerId, keys);
      const existing = heldRef.current.get(keys);
      if (existing) {
        existing.pointers.add(pointerId);
        return;
      }

      const held: HeldKey = {
        pointers: new Set([pointerId]),
        target,
        session: sessionRef.current,
        generation: generationRef.current,
        pressedAt: null,
        tapped: false,
      };
      heldRef.current.set(keys, held);
      publish();

      // Handlers attach to the request itself so they settle before a release
      // queued behind it reads `pressedAt`, `tapped` or the generation.
      enqueue(held.session, () =>
        held.generation === generationRef.current
          ? `{press:${holdName(keys)}}`
          : null,
      ).then(
        () => {
          held.pressedAt = Date.now();
        },
        (error: unknown) => {
          if (!isHeldInputUnsupportedError(error)) {
            reportError(target, error);
            return;
          }

          unsupportedRef.current = true;
          held.tapped = true;
          if (heldRef.current.get(keys) === held) {
            heldRef.current.delete(keys);
            held.pointers.forEach((id) => pointerKeysRef.current.delete(id));
            publish();
          }
          sendTapTo(target, keys, held.session);
        },
      );
    },
    [enqueue, heldInputAvailable, publish, reportError, sendTapTo],
  );

  const release = useCallback(
    (pointerId: number) => {
      const keys = pointerKeysRef.current.get(pointerId);
      if (keys === undefined) return;
      pointerKeysRef.current.delete(pointerId);

      const held = heldRef.current.get(keys);
      if (!held) return;
      held.pointers.delete(pointerId);
      if (held.pointers.size > 0) return;

      heldRef.current.delete(keys);
      publish();

      enqueue(held.session, async () => {
        if (held.tapped || held.generation !== generationRef.current) {
          return null;
        }
        if (held.pressedAt !== null) {
          const remaining = held.pressedAt + MIN_HOLD_MS - Date.now();
          if (remaining > 0) await wait(remaining);
        }
        return held.generation === generationRef.current
          ? `{release:${holdName(keys)}}`
          : null;
      }).catch((error: unknown) => {
        reportError(held.target, error);
      });
    },
    [enqueue, publish, reportError],
  );

  const releaseAll = useCallback(() => {
    [...pointerKeysRef.current.keys()].forEach(release);
  }, [release]);

  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") releaseAll();
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      releaseAll();
    };
  }, [releaseAll]);

  return { controls, heldKeys, sendTap, press, release, releaseAll };
}
