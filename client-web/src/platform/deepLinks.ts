import { isNative } from './index';
import { closeExternalUrl } from './externalUrl';

/**
 * URLs the OS hands to the app instead of the browser: Android App Links for
 * our own hostname. Two cases matter —
 *   - a payment return (`?shopPayment=…`, `?walletTopup=…`), which arrives while
 *     the Custom Tab is still on top, so the tab has to be closed;
 *   - a referral invite (`?ref=CODE`) opened by someone who has the app.
 *
 * The handler is given the parsed URL; the app replays its own query-parameter
 * handling from it, so a deep link and a cold start from the same URL take
 * exactly the same path.
 */
export async function startDeepLinks(
  handler: (url: URL) => void,
): Promise<() => void> {
  if (!isNative()) return () => {};
  try {
    const { App } = await import('@capacitor/app');
    const sub = await App.addListener('appUrlOpen', ({ url }) => {
      let parsed: URL | null = null;
      try {
        parsed = new URL(url);
      } catch {
        return;
      }
      // Payment returns land here with the tab still covering the app.
      void closeExternalUrl();
      handler(parsed);
    });
    return () => {
      void sub.remove();
    };
  } catch {
    return () => {};
  }
}

/**
 * Fires when the app comes back to the foreground, whichever way — including
 * the member tapping "done" in a payment Custom Tab, or swiping it away, which
 * produces no deep link at all. The app already polls for a pending payment on
 * `visibilitychange`/`focus`; this is the native equivalent for devices where
 * the WebView does not reliably fire those under a Custom Tab.
 */
export async function onAppResume(handler: () => void): Promise<() => void> {
  if (!isNative()) return () => {};
  try {
    const { App } = await import('@capacitor/app');
    const sub = await App.addListener('resume', handler);
    return () => {
      void sub.remove();
    };
  } catch {
    return () => {};
  }
}
