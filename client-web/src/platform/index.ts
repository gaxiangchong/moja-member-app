import { Capacitor } from '@capacitor/core';

/**
 * The only native-aware code in the app. Everything here must work unchanged
 * in a browser tab: the web build imports the same modules and takes the web
 * branch, so nothing below may assume a Capacitor runtime exists.
 *
 * Checks are written against the platform *capability* (`isNative`), never
 * against Android specifically, so adding iOS later is additive.
 */

/** True inside the Capacitor shell (Android or iOS), false in a browser. */
export function isNative(): boolean {
  return Capacitor.isNativePlatform();
}

/** 'android' | 'ios' | 'web'. */
export function platformName(): string {
  return Capacitor.getPlatform();
}

/**
 * The web host, for links other people have to be able to open. Inside the
 * shell `window.location.origin` is the Capacitor origin — a real domain, but
 * one that serves the app from local files, so a link to it is meaningless to
 * anyone who does not have the app installed.
 */
export function publicWebOrigin(): string {
  const configured = import.meta.env.VITE_PUBLIC_WEB_URL?.trim();
  if (configured) return configured.replace(/\/+$/, '');
  if (typeof window !== 'undefined') return window.location.origin;
  return '';
}

/**
 * A page that lives on the website, not in the app bundle — the Terms and the
 * Privacy Policy.
 *
 * In a browser these stay relative, exactly as before. Inside the shell a
 * relative link resolves against the Capacitor origin, which serves only the
 * bundled assets, so `/privacy` would simply fail to load: no page, and a dead
 * legal link is both a bad look to a member and a routine Play review
 * rejection. Pointed at the public web host, it opens in a Custom Tab over the
 * app, which is also where the published policy actually is.
 */
export function legalPageUrl(path: '/terms' | '/privacy'): string {
  if (!isNative()) return path;
  return `${publicWebOrigin()}${path}`;
}

/**
 * Native chrome that has to be told the app is ready. The splash screen is
 * configured to auto-hide as a safety net (a crash before first paint would
 * otherwise leave it up forever); hiding it explicitly once React has painted
 * avoids the gap between the splash going and the UI arriving.
 *
 * The status bar's colour and style come from `capacitor.config.ts`, which the
 * plugin applies at launch — there is nothing to do here for it.
 */
export async function hideSplashScreen(): Promise<void> {
  if (!isNative()) return;
  try {
    const { SplashScreen } = await import('@capacitor/splash-screen');
    await SplashScreen.hide();
  } catch {
    /* the auto-hide timeout covers us */
  }
}
