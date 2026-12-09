# Lector

Turn any PDF or EPUB into an audiobook, with a neural voice, entirely on your own device.

No account. No server. No per-character fees. After a one-time voice download
(~60 MB) you can put the device in aeroplane mode forever and nothing changes.

```
PDF / EPUB  ──►  text extraction  ──►  sentences  ──►  espeak-ng  ──►  Piper VITS  ──►  audio
                 pdf.js / fflate      your device      (WASM)          (ONNX, WASM)
```

## What it does

- **Reads PDFs and EPUBs aloud** with a natural neural voice (Piper), not a robotic system voice.
- **Follows along.** The sentence being spoken is highlighted; tap any sentence to jump there.
- **Chapters** are taken from the PDF outline or the EPUB navigation document, so you can skip around.
- **Two modes**, per book: stream as you listen (starts in a couple of seconds), or render the
  whole book up front for gapless offline playback.
- **Works offline**, including synthesising sentences it has never seen before.
- **176 voices in 63 languages.** Download them in-app, or side-load the files with no network at all.
- **Export** any chapter as a WAV file to play elsewhere.
- Speed 0.7×–2×, three themes, adjustable text size, lock-screen controls, resumes where you left off.

## Running it

Requires [Node.js](https://nodejs.org) 18+ (only to build and serve — it is not used at runtime).

```bash
npm install
npm start          # builds, then serves on http://localhost:4173
```

Open `http://localhost:4173`, go to **Voices**, and download one — `en_US-amy-medium`
or `en_US-ryan-high` are good starting points. Then drop in a book.

In Chrome or Edge, use **⋮ → Install page as app** (or the install icon in the address bar)
to get a real window with its own icon, no browser chrome.

### Live on GitHub Pages

This repository deploys to **https://p-haritsa.github.io/lector/** from the `gh-pages` branch.
To push a new build after changing anything:

```bash
npm run deploy
```

Pages cannot set COOP/COEP headers, which is normally fatal for WebAssembly threads. The service
worker in the build supplies them itself, so the deployed site is cross-origin isolated and runs
synthesis at full speed. Check Settings in the running app: it should report several cores.

Two repository settings have to be on, both under **Settings** on GitHub:

1. **Visibility: public.** GitHub Pages only serves private repositories on a paid plan.
2. **Pages → Source: "Deploy from a branch" → `gh-pages` / `(root)`.**

### Getting it onto an Android phone

A browser only grants offline support and fast multi-threaded synthesis to a page served from
`https://` or `localhost`. Over a plain `http://192.168.x.x` LAN address, Android will run the
app but **will not** make it work offline. Three ways round that, best first:

1. **Open the GitHub Pages URL above** and use the browser menu's *Add to Home screen*. HTTPS
   means the service worker installs, so after that first load it is self-contained — one page
   load's worth of internet, ever.
2. **Build the Android app** — see `WRAPPERS.md`. A WebView app is a secure context too, and
   gives you background audio and a normal installable APK.
3. **Trust the LAN address temporarily:** on the phone open `chrome://flags`, find
   *Insecure origins treated as secure*, add `http://192.168.x.x:4173`, relaunch. Fine for a
   try-out, not for daily use.

To serve to your LAN in the first place: `npm run preview -- --host 0.0.0.0`.

### Shipping a voice inside the app

To make Lector work with no network from the very first launch — useful for an APK, a kiosk, or
any air-gapped machine:

```bash
node tools/bundle-voice.cjs path/to/en_US-amy-medium.onnx public
npm run build
```

The model is split into parts (some hosts cap file sizes) and listed in `voice/manifest.json`.
The app offers it as "Included with this app", rejoins the parts and checks the byte count before
installing. Point the tool at a directory other than `public/` to attach a voice to one
deployment without putting 60 MB into every build.

## How it works

| Piece | What it is |
|---|---|
| `src/lib/parse/pdf.ts` | Rebuilds lines and paragraphs from pdf.js glyph runs. Finds running heads by page geometry, repairs hyphenation, reads the PDF outline for chapters. |
| `src/lib/parse/epub.ts` | Unzips the EPUB, walks the spine, strips footnotes and nav furniture, takes chapter titles from the nav document or NCX. |
| `src/lib/parse/text.ts` | Normalises typography and splits sentences, guarding abbreviations ("Dr.", "Prof.", "U.S.A.") and decimals ("$4.50"). |
| `src/lib/tts/worker.ts` | espeak-ng phonemisation then Piper VITS inference, both WASM, off the main thread. |
| `src/lib/audio/player.ts` | Joins cached sentences into ~45 s segments so playback survives a locked screen, while per-sentence offsets keep highlighting exact. |
| `public/sw.js` | Offline cache, and adds the COOP/COEP headers that unlock WASM threads even on a host that cannot set headers. |
| `src/lib/env.ts` | Detects a sandboxed frame, where downloads, service workers and threads are unavailable, so the UI stops offering them. |

Books, sentences, generated audio and voice models all live in IndexedDB.

### Speed

On a 4-core desktop, synthesis runs at about **0.15× realtime** — roughly six seconds of speech
per second of compute. A 10-hour audiobook renders in about 1.5 hours in the background, and
streaming never has to wait. Phones are slower but still comfortably faster than playback.

Threads need a cross-origin-isolated page. The service worker arranges that; if you ever see
"single-threaded" in Settings, the page is not isolated — measured at **0.53× realtime** on one
core, so streaming still outruns playback, but a whole-book render takes about three times longer.

## Tests

```bash
npm run dev &            # for the functional suite
npm run test:e2e         # 36 checks: parsing, sentence splitting, playback, seeking, persistence

npm run build
npm run serve:dist &     # a plain static host with NO special headers
npm run test:offline     # 13 checks: service worker, WASM threads, and synthesis with the network cut
```

The offline suite genuinely disconnects the browser and then makes the app speak a sentence it
has never rendered before, to prove nothing is phoning home.

`test-assets/` holds a voice model and two generated sample books for the tests. The voice is
gitignored; `node tests/make-fixtures.cjs` regenerates the sample PDF.

## Licence and credits

Lector is MIT. It stands on:

- [Piper](https://github.com/rhasspy/piper) — VITS voice models, MIT, by Michael Hansen.
- [espeak-ng](https://github.com/espeak-ng/espeak-ng) — phonemisation, GPLv3, used as a
  separately-compiled WASM binary.
- [ONNX Runtime Web](https://onnxruntime.ai) — MIT. [pdf.js](https://mozilla.github.io/pdf.js/) — Apache-2.0.

Individual voice models carry their own licences (mostly CC-BY or MIT); each voice's `MODEL_CARD`
in the Piper repository has the details. Convert books you have the right to read.
