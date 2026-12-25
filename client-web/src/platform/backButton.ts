import { useEffect } from 'react';
import { isNative } from './index';

/**
 * Android's hardware/gesture back.
 *
 * `client-web` has no router — every screen is React state — so there is no
 * history for the system to walk. Without a handler, back closes the app from
 * wherever the member is, including half-way through checkout.
 *
 * Rather than lift every screen's state into one place, screens register a
 * handler while they have something to go back to. Back runs them from the
 * most recently registered down, and the first one to return `true` consumes
 * the press. If none does, the app is at a top-level tab and `onExhausted`
 * decides what happens (go to the home tab, then exit).
 */

/** Return true if the press was consumed. */
export type BackHandler = () => boolean;

type Registered = { handler: BackHandler; priority: number; seq: number };

const handlers: Registered[] = [];
let seq = 0;

/**
 * Higher priority runs first; within one priority the most recently
 * registered wins. Mount order alone is not enough — a modal opened over the
 * shop flow mounts *after* it, but so does any screen pushed inside the flow,
 * so overlays say so explicitly.
 */
export const BACK_PRIORITY = { screen: 50, overlay: 100 } as const;

export function pushBackHandler(
  handler: BackHandler,
  priority: number = BACK_PRIORITY.screen,
): () => void {
  const entry: Registered = { handler, priority, seq: (seq += 1) };
  handlers.push(entry);
  return () => {
    const i = handlers.indexOf(entry);
    if (i >= 0) handlers.splice(i, 1);
  };
}

/**
 * Runs the registered handlers. Exported so the resolution order can be
 * exercised directly; `startBackButton` is the only caller in the app.
 */
export function dispatchBack(): boolean {
  const ordered = [...handlers].sort(
    (a, b) => b.priority - a.priority || b.seq - a.seq,
  );
  for (const entry of ordered) {
    try {
      if (entry.handler()) return true;
    } catch {
      /* a broken handler must not trap the member in the app */
    }
  }
  return false;
}

/**
 * Registers a back handler for as long as `active` is true. Handlers added
 * later win, which matches how the UI stacks: an overlay opened on top of the
 * shop flow gets the back press before the shop flow does.
 */
export function useBackHandler(
  active: boolean,
  handler: BackHandler,
  priority: number = BACK_PRIORITY.screen,
): void {
  useEffect(() => {
    if (!active) return;
    return pushBackHandler(handler, priority);
  }, [active, handler, priority]);
}

/**
 * Subscribes to the platform back button. `onExhausted` is called when no
 * screen consumed the press.
 */
export async function startBackButton(
  onExhausted: () => void,
): Promise<() => void> {
  if (!isNative()) return () => {};
  try {
    const { App } = await import('@capacitor/app');
    const sub = await App.addListener('backButton', () => {
      if (!dispatchBack()) onExhausted();
    });
    return () => {
      void sub.remove();
    };
  } catch {
    return () => {};
  }
}

/** Quit the app. Only ever called from the home tab, after a confirmation. */
export async function exitApp(): Promise<void> {
  if (!isNative()) return;
  try {
    const { App } = await import('@capacitor/app');
    await App.exitApp();
  } catch {
    /* ignore */
  }
}
