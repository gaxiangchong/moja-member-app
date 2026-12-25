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

const handlers: BackHandler[] = [];

export function pushBackHandler(handler: BackHandler): () => void {
  handlers.push(handler);
  return () => {
    const i = handlers.lastIndexOf(handler);
    if (i >= 0) handlers.splice(i, 1);
  };
}

/** Exported for tests; the subscription below is the only production caller. */
export function dispatchBack(): boolean {
  for (let i = handlers.length - 1; i >= 0; i -= 1) {
    try {
      if (handlers[i]()) return true;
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
export function useBackHandler(active: boolean, handler: BackHandler): void {
  useEffect(() => {
    if (!active) return;
    return pushBackHandler(handler);
    // The handler is re-registered whenever it changes, keeping the stack
    // order stable relative to other screens.
  }, [active, handler]);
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
