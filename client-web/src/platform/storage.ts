import { Preferences } from '@capacitor/preferences';
import { isNative } from './index';

/**
 * Durable key/value storage for the session token.
 *
 * On web this is `localStorage`, exactly as before. On native it is
 * `Preferences` (Android `SharedPreferences`), because WebView storage is not
 * durable: Android can clear it under storage pressure and "clear app data"
 * wipes it, either of which logs the member out with no explanation.
 *
 * The native API is async, so reads are async here. `api.ts` keeps the token
 * in memory and hydrates it once at startup rather than making every caller
 * await a read — see `hydrateToken()`.
 */

export async function readPersisted(key: string): Promise<string | null> {
  if (!isNative()) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }
  try {
    const { value } = await Preferences.get({ key });
    return value ?? null;
  } catch {
    return null;
  }
}

export async function writePersisted(key: string, value: string): Promise<void> {
  if (!isNative()) {
    try {
      localStorage.setItem(key, value);
    } catch {
      /* private mode or quota — degrade silently, as before */
    }
    return;
  }
  try {
    await Preferences.set({ key, value });
  } catch {
    /* nothing useful to do; the member stays signed in for this session */
  }
}

export async function removePersisted(key: string): Promise<void> {
  if (!isNative()) {
    try {
      localStorage.removeItem(key);
    } catch {
      /* ignore */
    }
    return;
  }
  try {
    await Preferences.remove({ key });
  } catch {
    /* ignore */
  }
}
