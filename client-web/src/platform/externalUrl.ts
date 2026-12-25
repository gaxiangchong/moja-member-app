import { isNative } from './index';

/**
 * Send the member to a URL that is not part of the app — a payment provider's
 * hosted page, mostly.
 *
 * On web this is a plain navigation, as before. Inside the shell a plain
 * navigation would point the app's own WebView at Xendit: the member loses the
 * app (no back, no tab bar), and when Xendit redirects to the web host at the
 * end they are left on the *website*, signed out, with the app's session
 * stranded behind them. A Custom Tab opens over the app instead, so the app is
 * still running underneath and closing the tab returns to it.
 */
export async function openExternalUrl(url: string): Promise<void> {
  if (!isNative()) {
    window.location.href = url;
    return;
  }
  const { Browser } = await import('@capacitor/browser');
  await Browser.open({ url, presentationStyle: 'fullscreen' });
}

/**
 * Close a Custom Tab we opened. Called when a deep link brings the member back
 * mid-payment: the OS hands the app the return URL but leaves the tab on top.
 * A no-op on web, and harmless when no tab is open.
 */
export async function closeExternalUrl(): Promise<void> {
  if (!isNative()) return;
  try {
    const { Browser } = await import('@capacitor/browser');
    await Browser.close();
  } catch {
    /* no tab open, or already closed by the user */
  }
}
