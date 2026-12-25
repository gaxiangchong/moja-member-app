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
      // MainActivity calls EdgeToEdge.enable(), and opting out of edge-to-edge
      // is deprecated for the SDK level this app targets — so the WebView
      // genuinely does extend under the system bars. Say so here rather than
      // asking the plugin to inset it, and let the CSS handle the overlap via
      // env(safe-area-inset-*), which index.html already enables with
      // viewport-fit=cover.
      //
      // Dark icons: the app background is light (#f4f8ff), and with an
      // overlaying bar there is no backgroundColor to set — it is transparent
      // over the page.
      style: 'DARK',
      overlaysWebView: true,
    },
  },
};

export default config;
