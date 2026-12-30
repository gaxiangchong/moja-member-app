import { isNative, platformName } from './index';

export type PushPermission = 'granted' | 'denied' | 'prompt' | 'unsupported';

/** Query parameters the server put on the notification, replayed on tap. */
export type PushTapData = Record<string, string>;

/**
 * Push notifications, which exist only inside the native shell.
 *
 * The web app is deliberately left out: it already has the service worker and
 * an open tab, and asking a browser for notification permission on top of the
 * install prompt is the kind of thing that gets a site muted. Every function
 * here is a no-op on web.
 *
 * Nothing throws. A member who refuses notifications, or an install with no
 * Google Play Services, must still be able to use the app.
 */

/**
 * Whether the member has already answered, without asking. Android 12 and
 * below have no notification permission at all and report `granted`.
 */
export async function pushPermission(): Promise<PushPermission> {
  if (!isNative()) return 'unsupported';
  try {
    const { PushNotifications } = await import('@capacitor/push-notifications');
    const { receive } = await PushNotifications.checkPermissions();
    return receive === 'granted' || receive === 'denied' ? receive : 'prompt';
  } catch {
    return 'unsupported';
  }
}

/**
 * Asks for permission if it has not been answered, then registers with FCM.
 *
 * Returns the permission as it now stands. The registration token does not
 * come back from here — FCM delivers it asynchronously to the `registration`
 * listener, so `startPushRegistration` is what hands it to the caller.
 */
export async function requestPushPermission(): Promise<PushPermission> {
  if (!isNative()) return 'unsupported';
  try {
    const { PushNotifications } = await import('@capacitor/push-notifications');
    const current = await PushNotifications.checkPermissions();
    const result =
      current.receive === 'prompt' ||
      current.receive === 'prompt-with-rationale'
        ? await PushNotifications.requestPermissions()
        : current;
    if (result.receive !== 'granted') {
      return result.receive === 'denied' ? 'denied' : 'prompt';
    }
    await PushNotifications.register();
    return 'granted';
  } catch {
    return 'unsupported';
  }
}

/**
 * Listens for the FCM registration token and for notification taps.
 *
 * `onToken` fires after `requestPushPermission` registers, and again whenever
 * FCM rotates the token — which it does on its own schedule, so the caller
 * must treat every call as the current token and re-register it with the API.
 *
 * `onTap` fires when the member taps a notification, including one that
 * arrived while the app was closed. The payload is whatever `data` the server
 * attached.
 *
 * Returns a disposer. Safe to call on web, where it does nothing.
 */
export async function startPushRegistration(handlers: {
  onToken: (token: string) => void;
  onTap: (data: PushTapData) => void;
}): Promise<() => void> {
  if (!isNative()) return () => {};
  try {
    const { PushNotifications } = await import('@capacitor/push-notifications');
    const subs = await Promise.all([
      PushNotifications.addListener('registration', ({ value }) => {
        if (value) handlers.onToken(value);
      }),
      PushNotifications.addListener('registrationError', () => {
        // No Play Services, or FCM is unreachable. Nothing to do: the member
        // still gets the email, and the app still works.
      }),
      PushNotifications.addListener(
        'pushNotificationActionPerformed',
        ({ notification }) => {
          handlers.onTap(toStringMap(notification.data));
        },
      ),
    ]);
    return () => {
      for (const sub of subs) void sub.remove();
    };
  } catch {
    return () => {};
  }
}

/**
 * Clears notifications already in the tray. Called on sign-out, so the next
 * member on a shared phone does not see the previous one's orders.
 */
export async function clearDeliveredPushes(): Promise<void> {
  if (!isNative()) return;
  try {
    const { PushNotifications } = await import('@capacitor/push-notifications');
    await PushNotifications.removeAllDeliveredNotifications();
  } catch {
    /* nothing to clear */
  }
}

/**
 * The installed build, as Android itself reports it — `1.0 (1)`, matching
 * `versionName (versionCode)` in the Gradle config. Read from the package
 * rather than from a build-time constant so support is told what is actually
 * on the phone, which is the whole point of recording it.
 */
export async function appVersionLabel(): Promise<string | null> {
  if (!isNative()) return null;
  try {
    const { App } = await import('@capacitor/app');
    const { version, build } = await App.getInfo();
    if (!version) return null;
    return build ? `${version} (${build})` : version;
  } catch {
    return null;
  }
}

/** The platform string the API records against the token. */
export function pushPlatform(): 'android' | 'ios' | 'web' {
  const name = platformName();
  return name === 'android' || name === 'ios' ? name : 'web';
}

/** FCM data payloads are string-valued, but the plugin types them as unknown. */
function toStringMap(data: unknown): PushTapData {
  if (!data || typeof data !== 'object') return {};
  const out: PushTapData = {};
  for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
    if (typeof value === 'string') out[key] = value;
    else if (typeof value === 'number' || typeof value === 'boolean') {
      out[key] = String(value);
    }
  }
  return out;
}
