# CLAUDE.md

> **Sync:** `CLAUDE.md`, `GEMINI.md` and `AGENTS.md` are identical copies, because different agents read different file names. Make every edit in all three.

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
npm run dev        # Vite dev server at http://localhost:5174
npm run build      # tsc -b && vite build -> dist/
npm run preview    # serve the production build
npm run typecheck  # tsc -b --noEmit
npm run copy-core  # copy ffmpeg core into public/ffmpeg/ (auto-run by predev/prebuild)
```

`npm test` runs the Playwright specs in `tests/` in Chromium against a dev server. A full
render there takes about 30-60 s, so run them only when the rule below calls for it. There is
no linter. Type-checking (`tsc`, `strict` mode) is the only static gate; it runs as part of
`build`.

**Do not systematically verify work with Playwright.** `npm run typecheck` plus reading the
code is the verification standard here. Driving the app in a browser to confirm that a change
that already type-checks does what the code plainly says it does is wasted effort, and doing
it by default is prohibited — it is not a required step at the end of a task. Reach for
Playwright only when the answer genuinely cannot come from the code: reproducing a runtime
bug that has actually been reported, or checking behaviour no static gate can see and that
matters enough to be worth the round trip. When it is used, say why it was needed. Otherwise
finish, state plainly what was verified and what was not, and leave the rest to the user.

`predev`/`prebuild` hooks run `scripts/copy-ffmpeg-core.mjs`, which copies the
single-threaded ESM ffmpeg core out of `node_modules/@ffmpeg/core/dist/esm` into
`public/ffmpeg/` (gitignored). If you run Vite directly or the core files go missing,
run `npm run copy-core` manually; without them the renderer fails to load. The ESM
build is required: `@ffmpeg/ffmpeg`'s module worker loads the core via dynamic
`import()`, so it needs the build's `export default` (the UMD build has none and
fails with "failed to import ffmpeg-core.js"). `ffmpeg.ts` passes the core/wasm to
`ffmpeg.load()` as absolute same-origin URLs, not blob URLs, because importing a blob
URL fails inside that module worker.

## What this is

A 100% client-side React + Vite SPA that turns a music beat into a beat-synced portrait
(1080×1440, 3:4 so clips lose less to the center crop) dance video. All media processing happens in the browser via **ffmpeg.wasm**.
The production build is fully static (`dist/`) with no backend and no uploads, deployable
on any host. (One exception exists only in dev: a Vite plugin backs the Library tab so the
owner can write clips to disk — see Architecture. It never ships in the static build.)

## Architecture

**Three surfaces, hash-routed** (`src/main.tsx`, `createHashRouter`):
- `/` → `GeneratorPage`, the visitor flow: drop a beat, detect BPM, audition it and pick the bar it starts on, pick length, render, preview/download.
- `/#/clips` → `MyClipsPage`, where a visitor adds and BPM-tags their own clips, kept in their browser only.
- `/#/tag` → `TagPage`, the **dev-only** owner flow for building the clip library: drop clips (written straight to `public/clips/`), tap each clip's BPM, save/delete — the manifest updates on disk automatically.

Hash routing is deliberate: deep links work on any static host with no rewrite rules.

`GeneratorPage` is rendered by `App` itself, hidden rather than unmounted on the other
routes, so going to add a clip doesn't discard the dropped beat or the edit in progress.
It re-reads both clip sources whenever it becomes `active`, and pauses its own media when
it stops being so.

**The clip library is the central data model.** A `Clip` (`src/types.ts`) is a committed
video file in `public/clips/` described by `public/clips/manifest.json` (a `ManifestEntry[]`).
`loadLibrary` in `src/lib/manifest.ts` fetches that manifest and maps it to clips
(`clipsFromEntries`); the generator passes `includeUntagged: false` so only tagged clips
render. `manifest.json` + the files in `public/clips/` are the single source of truth that
every visitor sees.

**Visitors' own clips** (`src/lib/userClips.ts`, `source: 'user'`) live in IndexedDB, in that
browser only: metadata and footage in separate stores, so saving a tag doesn't rewrite the
video. Each clip gets one object URL for the life of the page, because the poster, duration
and cut caches are all keyed by URL. It is never revoked, not even on delete, since an open
cut list may still play it. Footage is stored as a Blob, or as raw bytes where the browser
can't store Blobs (Safari private windows; see `canStoreBlobs`). The generator's Clips switch picks mine / library / both and
hands `planRender` that pool; nothing downstream knows where a clip came from.

Every visitor file goes through `prepareClip` (`src/lib/importClip.ts`) first. It decodes one
frame to prove the core can read the file, then keeps it as is only if it's 8-bit H.264, at
most 1080×1920 and 30MB, and playable in this browser; anything else is re-encoded once at
import. This isn't a nicety: 4K footage exhausts the core's 2GB heap (an export holds one
decoder open per cut), and formats readable by only one of browser and core fail
mid-render. AV1 is rejected (the core has no software decoder) and clips cap at 60s. A
file that makes ffmpeg fail is followed by `resetFFmpeg()`, which also drops the cut cache.

The tagging UI is one component, `ClipStudio`, over a `ClipStore` (`src/types.ts`):
`diskClipStore` for the owner, `userClipStore` for visitors. Don't fork it.

**The Library tab writes to disk directly (dev-only).** The owner's tagging
surface (the `/#/tag` route, the nav link, `TagPage` and `libraryApi`) is gated behind `import.meta.env.DEV`
and never ships in the static build. In dev, dropping clips into the Library tab uploads
them straight into `public/clips/` and updates `manifest.json` on disk — no manual copy,
no export/replace step. This is done by a **Vite dev-server plugin**
(`vite-plugin-library.ts`, `apply: 'serve'`) exposing `/__library/clips`: GET reconciles
the manifest against files on disk (and surfaces untagged loose files), POST streams an
uploaded file to disk and appends an entry, PATCH saves a clip's bpm/offset, DELETE moves
the file to `public/clips/_trash/` and drops the entry. All manifest writes go through one
in-process mutex and are atomic (temp file → rename). The browser-side wrapper is
`src/lib/libraryApi.ts`; uploads stream via XHR through a concurrency-limited queue, and
the strip lazy-loads thumbnails (`src/components/ClipThumb.tsx`), so a 50-clip dump doesn't
freeze the tab. `vite.config.ts` sets `server.watch.ignored` for `public/clips/**` so these
writes never trigger a full-page reload. The owner's library never
touches IndexedDB. `exportManifest` remains only as an optional manual backup download.

**The rendering pipeline** (`src/lib/render.ts`) is the core of the app. It is split in
two halves so the cut list can be inspected and edited between them: `planRender` decides
*what* the video contains (returning a `Segment[]` plus the playable clips and their
durations), and `renderSegments` encodes a given `Segment[]`. Exporting an edited sequence
therefore runs the exact same encoder as the first render.
1. `detectBeat` (`src/lib/bpm.ts`) gets the beat's BPM: filename regex first (`"...140bpm.mp3"`), falling back to `web-audio-beat-detector` analysis. A filename BPM short-circuits *everything* — no onset envelope, no `analyze()`, and the detector is `import()`ed at that point rather than statically, keeping `standardized-audio-context` (90kB, the heaviest dependency in the app) out of the initial bundle. `extractPeaks` summarises the waveform for display so the decoded `AudioBuffer` — tens of MB for a full track — can be released instead of held for the session.
2. `buildSequence` cuts on 4-beat bars (`BEATS_PER_CUT = 4`) and plays every picked clip for exactly 4 bars (`CUTS_PER_RUN = 4`). Clips whose footage can't supply a full 4-bar run at their synced speed fill one by looping their first 2 bars twice back-to-back (never time-warped off the beat); clips under 2 bars are excluded, and cut spacing stays uniform. If no clip holds even 2 bars at the beat's tempo, the render errors. The sync math: each bar lasts `4*60/beatBpm` seconds; each clip plays at `speed = beatBpm/clipBpm` (times a whole-number beat multiplier for beats much slower than the clip) so the dancer's beats land on the producer's beats.
3. For the **download**, ffmpeg writes each distinct clip into its in-memory FS **once** (a clip used by several cuts is simply opened by several `-i`; input index still equals segment index) and builds a `filter_complex` that trims, time-stretches (`setpts`), scales+crops to 1080×1440, concats the video, and muxes the original beat as the audio track (`atrim`). Writing per-cut instead stored a 9MB clip once per cut it appeared in, which is the quickest way to hit "memory access out of bounds" on a long edit. The **editor's preview** takes a different route — see below. Output is capped at `MAX_FULL_SECONDS = 60`.
4. The in-memory ffmpeg FS is cleaned up after each render so repeated renders don't leak.

**A render doesn't have to start at the top of the beat.** `Waveform` doubles as the
start picker: the 4-beat lines it draws are the *only* positions a render may begin at
(`snapToBar`), because a start anywhere else would put every cut off the grid. `planRender`
takes that time as `startAt` and hands it back as `audioStart`; every encode of that cut
list — preview and download alike — trims the beat from there
(`atrim=audioStart:audioStart+outLen`), so a cut list and the audio start it was planned
against must always travel together. The pre-beat intro filler is `onset - audioStart`,
which means it exists only for a render that starts at the head of the file. `BeatTransport`
owns beat playback and the playhead: keeping that state out of the page means the 60fps
updates re-render the waveform and nothing else, and playback is scoped to the render
window so what you audition is exactly what gets cut.

The sync math lives in three exported helpers — `windowStart`, `windowEnd` and
`idealSpeedOf` — used by both `buildSequence` and the editor's clip-swap path. There must
never be a second copy of it.

**The editor** (`src/components/SequenceEditor.tsx`) is what the user lands in after
Generate. The timeline is the render's `Segment[]`; clicking a cut opens a picker of
library clips filtered by `canFillSlot`, and choosing one calls `retimeSegment`.

A slot's `segDuration` is **never** changed by a swap. It was set by `buildSequence` and
then snapped to whole output frames by `frameAlignSegments`, so holding it fixed and
recomputing only `speed`/`srcStart`/`srcEnd` keeps every later cut frame-aligned and on
the beat. A clip is only offered for a slot if it holds `segDuration * speed` seconds of
footage from its window start; anything shorter would have to be time-warped off the beat.
The `intro` segment (pre-beat filler when the beat starts late) is the one exception to
the sync rules: it plays at speed 1.0 from `trimStart`, and `canFillSlot`/`retimeSegment`
branch on `Segment.kind` to preserve that.

A cut's *length* is the one thing that does move a boundary, and `setBars` moves exactly
one: a cut set to 2 or 4 bars trades the difference with the cut beside it rather than
shifting the rest of the timeline. Shortening splits the slot and drops a fresh clip into
the freed bars; lengthening takes them back from the following cut, swallowing it if
nothing is left. Total output length is therefore invariant, every boundary outside the
pair is untouched (so the preview re-encodes one or two cuts, not the timeline), and the
new boundary is snapped to a whole frame the same way `frameAlignSegments` would have
snapped it. A cut can only grow if its clip holds the extra footage from where it already
reads — `canSetBars` is what greys the option out. Because this inserts and removes cuts,
nothing in the editor may identify a slot by index across edits: `originalSegments` is
looked up by *time* (`originalAt`), not by position.

**The editor plays an encoded MP4, always — never a JS-driven video player.** This is the
single most important rule in the app, and it was learned the hard way. An earlier design
switched, the moment you edited, to a stack of `<video>` elements steered off the beat's
`<audio>` element as a master clock, so a swap could be shown instantly without re-encoding.
It made playback lag badly the instant a clip was changed. Four rounds of fixes (drift
control by rate-trimming rather than seeking, one element per cut, pre-rolling the next cut
0.45s early, poster tiles) each measurably improved it and none of them solved it, because
keeping several 1080×1920 clips decoding at once and steering them frame-by-frame is not
something that can be made reliable across hardware — it exhausts platform decode sessions
and silently falls back to software decoding. The giveaway was that playback was perfect
*before* an edit and awful *after*: the difference was never the clip, it was leaving the
MP4. If you are ever tempted to build a real-time preview player here again: don't.

So every edit rebuilds a real file, cheaply (`renderPreview`, `src/lib/render.ts`):

- Each cut is encoded to its own small MP4 at **540×720** (`PREVIEW_W/H`) and cached under
  `segmentKey`. The monitor is ~300px wide, so this is visually identical there and about a
  quarter of the pixels to encode.
- The preview is those cuts **stream-copied** together (`-f concat` + `-c copy`) with the
  beat, which is encoded to AAC once per session. No untouched footage is ever re-encoded.
- A swap therefore costs one cut encode (~5s the first time a clip is used) plus a copy;
  reusing a clip already encoded elsewhere in the timeline is a cache hit (~150ms). Cache
  keys include speed and `segDuration`, so changing the beat naturally invalidates them;
  an LRU cap keeps the emscripten heap bounded.
- Each cut ends with `tpad=stop_mode=clone` and an exact `-frames:v`, so a clip that can't
  quite fill its slot holds its last frame instead of coming up short and dragging every
  later cut off the beat. `frameAlignSegments` already makes every cut a whole number of
  frames, so the copied-together timeline lands exactly on the music.

Download renders the same cut list at full 1080×1440 through `renderSegments`, the original
single-pass path. `runExclusive` (`src/lib/ffmpeg.ts`) serialises everything, since there is
one FFmpeg instance, one virtual FS and one progress handler.

**Tiles are `<img>`, never `<video>`** (`src/lib/posters.ts`, `ClipThumb`). A live video tile
holds a demuxer and decoder each; a timeline plus an open picker was ~30 of them competing
with playback. Each frame is decoded once, captured to a small JPEG, cached for the session,
and the video element released.

`src/lib/ffmpeg.ts` lazy-loads and memoizes a single `FFmpeg` instance and routes its
progress events to whichever render is active via `setProgressHandler`.

`src/lib/tapTempo.ts` (`useTapTempo`) is the median-interval tap-tempo estimator behind
the tagging tool's **Tap** button.

## Key constraints

- **Single-threaded ffmpeg core, by design.** It needs no COOP/COEP headers, so the app
  deploys to any static host with zero server config, but it's slower, which is why
  output is capped at 60s. Switching to the multithreaded core would require setting
  cross-origin isolation headers and is only worthwhile on hosts that allow custom headers.
- **`base: './'`** in `vite.config.ts` keeps asset paths relative so GitHub Pages project
  sites work. All asset URLs in code use `import.meta.env.BASE_URL` accordingly.
- ffmpeg packages are excluded from Vite's `optimizeDeps` pre-bundling; they ship their
  own worker/wasm and must not be transformed.

# How to Work

Lead with the answer, then the reasoning it depends on, then what could make it wrong. Say
which of those points you checked and which you are assuming. If a request is ambiguous and
a wrong guess would be expensive, ask one question; otherwise state your assumption in one
line and go on.
