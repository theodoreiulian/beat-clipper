# beat-clipper

Turn a beat into a postable, beat-synced dance video, entirely in the browser.

A producer drags in a beat; Beat Clipper detects its BPM, picks dance clips from a
library, time-stretches each so the dancer is in sync, cuts to a new clip every 4
beats, and muxes the original beat back in as audio. The result is a portrait
(1080×1440, 3:4) MP4 ready for TikTok/Reels/Shorts.

Everything runs client-side via [ffmpeg.wasm](https://ffmpegwasm.netlify.app/): no
server, no uploads. The app builds to a static `dist/` you can host anywhere.

Built with React, TypeScript, and Vite.

## Three surfaces

- **Generate** (`/`): drop a beat, pick a length (30s / 1min / Full, capped at 60s), choose
  whose clips to cut from, Generate, edit, download.
- **My clips** (`/#/clips`): add your own dance clips and tap each one's BPM. They are kept
  in your browser and never uploaded.
- **Library** (`/#/tag`, dev server only): the owner's workflow for building the clip
  library that ships with the site.

## Using your own clips

1. Open **My clips** and drop in videos (up to 60s each, ideally around 10s). Phone footage
   that is too large, or in a format browsers disagree about (4K, HEVC), is converted to
   H.264 on the spot, which can take a while. AV1 isn't supported.
2. Tap the **Tap** pad (or press Space) on every beat the dancer hits, nudge the grid if
   needed, and **Save BPM**. Optionally trim the usable portion.
3. Back in **Generate**, the **Clips** switch cuts from your clips, the library, or both.

Clips are stored in IndexedDB, so they are tied to that browser: clearing site data deletes
them, and private windows may refuse to store them.

## Building the shared library

1. Run `npm run dev`, open **Library**, and drop in dance clips. They are written straight
   into `public/clips/`.
2. Tap and save each clip's BPM; `manifest.json` is updated on disk automatically. Deleted
   clips move to `public/clips/_trash/`.
3. Commit `public/clips/`. Together with `manifest.json` it is what every visitor sees.

## Develop

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # -> dist/
npm run preview    # serve the production build
npm run typecheck  # tsc, strict mode (the only static gate)
npm test           # Playwright end-to-end tests
```

## Deploy

Host the static `dist/` on Netlify, Vercel, GitHub Pages, etc. The app uses hash
routing and the single-threaded ffmpeg core, so it needs **no** custom server config or
COOP/COEP headers. For GitHub Pages project sites, the `base: './'` in `vite.config.ts`
keeps asset paths relative.

> Performance note: the single-threaded core favours compatibility over speed. Longer
> renders are CPU-heavy in the browser (hence the 60s cap). Hosts that allow custom
> headers can switch to the multithreaded core for a speedup.

## License

Licensed under the [GNU General Public License v3.0](LICENSE).

The dance clips bundled in `public/clips/` are provided only as sample content to make
the demo work out of the box; they are not covered by the project's license. Swap in
your own clips for anything beyond local experimentation.
