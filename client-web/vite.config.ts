import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

/**
 * A native build's env is baked into the APK, so a mistake here is not a
 * redeploy — it is a new Play release. Fail the build instead of shipping it.
 */
function assertNativeEnv(env: Record<string, string>): void {
  const api = env.VITE_API_BASE_URL?.trim();
  if (!api) {
    throw new Error(
      'VITE_API_BASE_URL is required for the native build. Set it in client-web/.env.native.',
    );
  }
  if (!/^https:\/\//i.test(api)) {
    throw new Error(
      `VITE_API_BASE_URL must be an https:// origin for the native build (got "${api}"). ` +
        'An APK pointing at localhost or plain http is a dead app on a phone.',
    );
  }
  if (/localhost|127\.0\.0\.1|\[::1\]/i.test(api)) {
    throw new Error(
      `VITE_API_BASE_URL points at a local host ("${api}"), which no phone can reach.`,
    );
  }
  const publicWeb = env.VITE_PUBLIC_WEB_URL?.trim();
  if (!publicWeb) {
    throw new Error(
      'VITE_PUBLIC_WEB_URL is required for the native build — referral and share ' +
        'links must point at the web host, not the in-app Capacitor origin.',
    );
  }
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  if (mode === 'native') assertNativeEnv(loadEnv(mode, process.cwd(), 'VITE_'));

  return {
    plugins: [react()],
    server: {
      port: 5193,
      strictPort: true,
    },
  };
})
