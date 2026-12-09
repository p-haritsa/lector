# Native wrappers

The app is already a complete offline application; these wrappers exist to solve two specific
problems the browser cannot:

- **Android:** a WebView app is a secure context, so the service worker, offline mode and WASM
  threads all work without hosting anything over HTTPS. You also get proper background audio,
  a launcher icon, and the ability to open a PDF with Lector from the Files app.
- **Windows:** a real `.exe` with no browser involved, and no Node needed on the target machine.

Both wrap the same `dist/` output — there is no second codebase to maintain.

---

## Android — Capacitor

Needs Android Studio (which brings the SDK and JDK). On the machine with Android Studio:

```bash
npm install @capacitor/core @capacitor/cli @capacitor/android
npx cap init Lector com.yourname.lector --web-dir=dist
npm run build
npx cap add android
npx cap sync
npx cap open android        # builds and runs from Android Studio
```

Create `capacitor.config.ts` next to `package.json`:

```ts
import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.yourname.lector',
  appName: 'Lector',
  webDir: 'dist',
  android: {
    // Large voice models and audio caches need room.
    webContentsDebuggingEnabled: false,
  },
  server: {
    androidScheme: 'https',   // makes the WebView a secure context
  },
};
export default config;
```

Then two edits in `android/app/src/main/AndroidManifest.xml`:

```xml
<!-- keep audio playing when the screen is off -->
<uses-permission android:name="android.permission.FOREGROUND_SERVICE" />
<uses-permission android:name="android.permission.WAKE_LOCK" />

<!-- let Lector appear in "Open with" for books -->
<activity ...>
  <intent-filter>
    <action android:name="android.intent.action.VIEW" />
    <category android:name="android.intent.category.DEFAULT" />
    <data android:mimeType="application/pdf" />
    <data android:mimeType="application/epub+zip" />
  </intent-filter>
</activity>
```

To build an installable APK without opening the IDE:

```bash
cd android && ./gradlew assembleRelease
# android/app/build/outputs/apk/release/app-release-unsigned.apk  -> sign it, then install
```

**Shipping a voice inside the APK.** To make the app work with zero network from first launch,
drop `voice.onnx` and `voice.onnx.json` into `public/bundled-voice/` before `npm run build`, and
the app can import them on first run instead of downloading. It adds ~60 MB to the APK.

---

## Windows — Tauri

Tauri produces a ~5 MB installer that uses the WebView2 runtime already on Windows 10/11.
(Electron also works and is simpler, but ships a whole Chromium — ~150 MB.)

Needs Rust and the Visual Studio C++ build tools, then:

```bash
npm install -D @tauri-apps/cli
npx tauri init          # frontend dist: ../dist      dev server: http://localhost:5173
npm run build
npx tauri build         # -> src-tauri/target/release/bundle/msi/Lector_1.0.0_x64_en-US.msi
```

One thing matters in `src-tauri/tauri.conf.json` — the custom protocol must send the isolation
headers, or synthesis drops to a single thread:

```json
{
  "app": {
    "security": {
      "csp": null,
      "headers": {
        "Cross-Origin-Opener-Policy": "same-origin",
        "Cross-Origin-Embedder-Policy": "credentialless"
      }
    },
    "windows": [{ "title": "Lector", "width": 1100, "height": 800, "resizable": true }]
  },
  "bundle": { "active": true, "targets": ["msi", "nsis"] }
}
```

Check it worked: open Settings in the running app — it should say "Using N of M cores", not
"single-threaded".

---

## What stays the same

Nothing in `src/` needs to change for either wrapper. The paths the app uses (`/piper/`, `/ort/`)
are root-relative and resolve correctly under `capacitor://`, `tauri://` and plain HTTP alike.
IndexedDB storage, the voice catalogue and the service worker all behave identically; inside a
native wrapper the service worker simply becomes redundant rather than wrong.
