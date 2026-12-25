import type { CapacitorConfig } from '@capacitor/cli';

/**
 * Capacitor wraps the built `dist/` bundle in an Android WebView — the same
 * React app that runs on the member web host, installed from Play.
 *
 * `hostname` is the origin the WebView reports for locally served files. It is
 * deliberately our own domain, not Capacitor's default `localhost`, because
 * that origin has to be a registrable one for three separate reasons:
 *   - the API CORS allowlist (`CLIENT_WEB_ORIGIN`),
 *   - Xendit Components, which rejects a non-registered HTTPS origin,
 *   - Android App Links, which match on a real domain.
 * Changing it later means re-registering with Xendit and re-publishing
 * assetlinks.json, so treat it as fixed.
 *
 * `appId` is permanent once the first build reaches Play — it cannot be
 * changed afterwards without shipping a different app.
 */
const config: CapacitorConfig = {
  appId: 'com.mojamaison.member',
  appName: 'Moja Member',
  webDir: 'dist',
  android: {
    // Vite emits a plain SPA; let the WebView treat unknown paths as the shell.
    allowMixedContent: false,
  },
  server: {
    androidScheme: 'https',
    hostname: 'app.mojamaison.com',
  },
  plugins: {
    SplashScreen: {
      // Auto-hide until the app itself calls SplashScreen.hide() after first
      // render (Phase B). With launchAutoHide false and no such call, the
      // splash never dismisses and the app looks frozen on launch.
      launchAutoHide: true,
      launchFadeOutDuration: 200,
      backgroundColor: '#ffffff',
      androidSplashResourceName: 'splash',
      androidScaleType: 'CENTER_CROP',
      showSpinner: false,
    },
    StatusBar: {
      style: 'LIGHT',
      backgroundColor: '#00348d',
      overlaysWebView: false,
    },
  },
};

export default config;
