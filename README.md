# Lector

Turn any PDF or EPUB into an audiobook, with a neural voice, entirely on your own device.

No account. No server. No per-character fees. After a one-time voice download you can put the
device in aeroplane mode forever and nothing changes.

```
PDF / EPUB ─► text extraction ─► sentences ─► espeak-ng ─┬─► Kokoro-82M ──► audio
               pdf.js / fflate    your device   (WASM)    │   (ONNX, GPU or WASM)
                                  phonemes only           └─► Piper VITS ──► audio
                                                              (ONNX, WASM)
```

espeak-ng only turns text into phonemes — it expands "Dr." and "1927" and never produces any
sound. All the speaking is done by the neural model.

## What it does

- **Reads PDFs and EPUBs aloud** with a neural voice, not a robotic system voice. Two engines:
  **Kokoro-82M** for naturalness, **Piper** for speed — see [Engines](#engines).
- **Follows along.** The sentence being spoken is highlighted; tap any sentence to jump there.
- **Chapters** are taken from the PDF outline or the EPUB navigation document, so you can skip around.
- **Two modes**, per book: stream as you listen (starts in a couple of seconds), or render the
  whole book up front for gapless offline playback.
- **Works offline**, including synthesising sentences it has never seen before.
- **54 natural voices and 176 lightweight ones**, across 63 languages. Download in-app, or
  side-load the files with no network at all.
- **Hear a voice before downloading it.** Every voice has a Listen button; the natural voices'
  samples ship with the app, so previewing costs nothing and works offline.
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
| `src/lib/tts/worker.ts` | espeak-ng phonemisation, then inference on whichever engine the voice belongs to, off the main thread. Tries WebGPU for Kokoro and falls back to WASM. |
| `src/lib/tts/kokoro.ts` | The Kokoro catalogue and the phoneme-to-token vocabulary, generated from the model card so the grades are not invented. |
| `src/lib/tts/preview.ts` | Voice samples: bundled clips for Kokoro, streamed from the Piper index for Piper. |
| `src/lib/audio/player.ts` | Joins cached sentences into ~45 s segments so playback survives a locked screen, while per-sentence offsets keep highlighting exact. |
| `public/sw.js` | Offline cache, and adds the COOP/COEP headers that unlock WASM threads even on a host that cannot set headers. |
| `src/lib/env.ts` | Detects a sandboxed frame, where downloads, service workers and threads are unavailable, so the UI stops offering them. |

Books, sentences, generated audio and voice models all live in IndexedDB. Model bytes are stored
as Blobs, not ArrayBuffers: IndexedDB aborts on ArrayBuffer values over about 127 MB, which
Kokoro's model exceeds and Piper's "high" voices come within 13 MB of.

### Engines

| | Kokoro-82M | Piper |
|---|---|---|
| Sounds like | a person reading | a clear but flat narrator |
| Download | 82 MB once, then 0.5 MB per voice | 60–120 MB per voice |
| Voices from that | 54 | 1 |
| Licence | Apache-2.0 | MIT |
| Phonemes from | espeak-ng (the same WASM both use) | espeak-ng |

Both engines share one phonemiser, which is why adding Kokoro cost no extra download. Every
phoneme espeak-ng emits for `en-us` and `en-gb-x-rp` is in Kokoro's vocabulary — verified by
diffing the two inventories — so the mapping is a plain lookup with no substitutions.

Kokoro was trained with its own phonemiser (misaki), not espeak-ng, and that shows up outside
English. Measured phoneme coverage: English, Spanish, Italian, Portuguese and Hindi 100%, French
96%, Japanese 93%, Mandarin 82%. Mandarin loses its tone markers entirely, so those voices are
labelled in the UI rather than quietly shipped as working.

### Speed

All figures measured in a real browser on a 4-core cloud container, which is slower than a
desktop and probably faster than a phone. The app measures itself too — Settings shows the rate
it is actually achieving on your device, and the reader warns you if it falls behind playback.

| Engine | Rate | What that means |
|---|---|---|
| Piper, 4 threads | **0.15x realtime** | ~7 s of speech per second of compute; a 10-hour book renders in ~1.5 h |
| Kokoro q8f16, 4 threads | **~2x realtime** | slower than listening, so a long book wants pre-rendering |
| Kokoro fp16, 4 threads | 1.36x realtime | faster, but **returns silence for some sentences** — not shipped |

Under 1x means synthesis outruns listening. Kokoro does not clear that bar, which is why Piper is
kept: on a phone it is the engine that still streams. A phone is several times slower again — one
measured **8.6x** with Kokoro, which is 4.5 h for a 500-sentence chapter.

Threads need a cross-origin-isolated page. The service worker arranges that; if Settings ever
says "single-threaded", the page is not isolated and everything is several times slower. Thread
count past two buys little here: 1/2/4/6/8 threads measured 2.48/2.08/2.35/2.22/2.21x.

Three measurements that shaped the build:

- **The fp16 build is faster and silently wrong.** It was shipped first because it is ~1.4x
  quicker than the quantised builds. It also returns a waveform of all zeros for certain inputs:
  5 of 32 ordinary sentences came back as perfectly silent audio, of the correct length, with a
  correct 24 kHz header, on both voices tested, reproducibly. Every check at the time passed it,
  because none of them listened. q8f16 and the int8 build render all 32 correctly, so the default
  is **q8f16** — which also halves the download, 82 MB against 156 MB.
- **An earlier note here claimed the quantised builds were "worse than 10x realtime" in WASM.
  That was wrong.** It came from a benchmark that varied `numThreads` within one page, and ONNX
  Runtime initialises its WASM runtime once per page, so every row after the first silently ran
  at the first row's thread count. Measured properly, one configuration per page load, q8f16 is
  ~2x realtime against fp16's 1.36x.
- **No GPU, for now.** ONNX Runtime has a WebGPU backend, but the default `onnxruntime-web`
  bundle does not register it, and the `onnxruntime-web/webgpu` entry point — which costs 9 MB
  more WASM — then fails on current Chrome because ORT 1.18 calls `requestAdapterInfo()`, a
  WebGPU method that has since been removed from the standard. Shipping that would have added
  9 MB for a path that cannot work. A newer ONNX Runtime fixes it but moves its asset layout, so
  it is a separate piece of work.

Kokoro pads every clip with about 0.4 s of near-silence at each end. Left alone that becomes a
dead gap between every sentence, so the worker trims it and the player inserts its own short
pause instead.

## Tests

```bash
npm run dev &                              # for the functional suites
BASE=http://localhost:5173 npm run test:e2e   # 36 checks: parsing, splitting, playback, seeking, persistence
npm run test:kokoro                        # 19 checks: the Kokoro engine end to end

npm run build
npm run serve:dist &     # a plain static host with NO special headers
npm run test:offline     # 14 checks: service worker, WASM threads, and synthesis with the network cut
npm run test:layout      # 25 checks: the Voices tab at 320-1100px, with voices installed
```

`test:kokoro` downloads the 82 MB model once, so it is the slow one. It checks the things that
would be easy to get quietly wrong: that every espeak-ng phoneme maps to a Kokoro token, that the
model is stored once rather than per voice and as a Blob rather than an ArrayBuffer, that
switching voice reuses the loaded model instead of re-sending 82 MB, that a two-word sentence
does not come out as a second of silence, and that deleting the last Kokoro voice reclaims the
shared model.

The offline suite genuinely disconnects the browser and then makes the app speak a sentence it
has never rendered before, to prove nothing is phoning home.

`test-assets/` holds a voice model and two generated sample books for the tests. The voice is
gitignored; `node tests/make-fixtures.cjs` regenerates the sample PDF.

## Licence and credits

Lector is MIT. It stands on:

- [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M) — the natural voices, Apache-2.0, by
  hexgrad. ONNX builds from
  [onnx-community](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX).
- [Piper](https://github.com/rhasspy/piper) — VITS voice models, MIT, by Michael Hansen.
- [espeak-ng](https://github.com/espeak-ng/espeak-ng) — phonemisation, GPLv3, used as a
  separately-compiled WASM binary.
- [ONNX Runtime Web](https://onnxruntime.ai) — MIT. [pdf.js](https://mozilla.github.io/pdf.js/) — Apache-2.0.

Individual Piper voices carry their own licences (mostly CC-BY or MIT); each voice's `MODEL_CARD`
in the Piper repository has the details. The Kokoro voice grades quoted in the app are the model
card's own estimates of training-data quality, not measurements of ours. Convert books you have
the right to read.
