import { FFFSType } from '@ffmpeg/ffmpeg'
import {
  clearFFmpegLog,
  getFFmpeg,
  getFFmpegLog,
  resetFFmpeg,
  runExclusive,
  setProgressHandler,
} from './ffmpeg'

/**
 * Getting a visitor's video into a shape the renderer can rely on.
 *
 * The committed library is curated; what a visitor drops in is whatever their
 * phone made. Two things about that footage break a render rather than degrade
 * it: formats one half of the app can't read (HEVC the browser won't play, AV1
 * the ffmpeg core can't decode), and 4K or very large files, which exhaust the
 * core's 2GB heap because an export holds one decoder open per cut. So anything
 * that isn't already ordinary H.264 at a sane size is re-encoded once, here,
 * instead of failing later in the middle of someone's render.
 */

export const MAX_CLIP_SECONDS = 60
/** Larger than this is re-encoded: an export holds every distinct clip in memory. */
const MAX_AS_IS_BYTES = 30 * 1024 * 1024
const MAX_SHORT_SIDE = 1080
const MAX_LONG_SIDE = 1920
const PLAY_CHECK_TIMEOUT_MS = 10000

const MOUNT = '/import'
const SOURCE = `${MOUNT}/source`

interface Probe {
  codec: string
  width: number
  height: number
  /** 8-bit 4:2:0, the only layout every browser's H.264 decoder handles. */
  plainPixels: boolean
  /** null when the container doesn't say (browser-recorded WebM). */
  duration: number | null
}

/** Read what ffmpeg prints about an input. Null if it found no video in it. */
export function parseProbe(log: string): Probe | null {
  const line = log
    .split('\n')
    .find((l) => /Stream #\S+.*: Video: /.test(l) && !l.includes('attached pic'))
  const codec = line?.match(/Video: (\w+)/)?.[1]
  const size = line?.match(/, (\d{2,5})x(\d{2,5})/)
  if (!line || !codec || !size) return null
  const d = log.match(/Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/)
  return {
    codec,
    width: Number(size[1]),
    height: Number(size[2]),
    plainPixels: /\byuvj?420p\b/.test(line),
    duration: d ? Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]) : null,
  }
}

function fitsAsIs(file: File, probe: Probe): boolean {
  return (
    probe.codec === 'h264' &&
    probe.plainPixels &&
    probe.duration != null &&
    file.size <= MAX_AS_IS_BYTES &&
    Math.min(probe.width, probe.height) <= MAX_SHORT_SIDE &&
    Math.max(probe.width, probe.height) <= MAX_LONG_SIDE
  )
}

/** Can this browser play it, and does it report a usable length? */
function playable(blob: Blob): Promise<boolean> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob)
    const video = document.createElement('video')
    video.preload = 'metadata'
    video.muted = true
    const finish = (ok: boolean) => {
      clearTimeout(timer)
      video.onloadedmetadata = null
      video.onerror = null
      video.removeAttribute('src')
      video.load()
      URL.revokeObjectURL(url)
      resolve(ok)
    }
    const timer = setTimeout(() => finish(false), PLAY_CHECK_TIMEOUT_MS)
    video.onloadedmetadata = () =>
      finish(video.videoWidth > 0 && Number.isFinite(video.duration) && video.duration > 0)
    video.onerror = () => finish(false)
    video.src = url
  })
}

/** A rejection worth showing to the visitor, as opposed to a core failure. */
class ClipRejected extends Error {
  constructor(
    message: string,
    /** False when ffmpeg itself choked on the file and may be left unusable. */
    readonly coreOk = true,
  ) {
    super(message)
  }
}

type FFmpegInstance = Awaited<ReturnType<typeof getFFmpeg>>

async function probeSource(ffmpeg: FFmpegInstance): Promise<Probe> {
  clearFFmpegLog()
  // Decoding one frame, rather than only reading headers, is what proves the core
  // has a working decoder for this codec.
  const code = await ffmpeg.exec([
    '-i', SOURCE, '-map', '0:V:0', '-frames:v', '1', '-f', 'null', '-',
  ])
  const probe = parseProbe(getFFmpegLog())
  if (!probe) throw new ClipRejected("This isn't a video file we can read.", false)
  if (probe.codec === 'av1' || code !== 0) {
    throw new ClipRejected(
      `${probe.codec.toUpperCase()} video isn't supported here. Export it as H.264 and try again.`,
      false,
    )
  }
  return probe
}

async function convertSource(
  ffmpeg: FFmpegInstance,
  probe: Probe,
  onProgress: (ratio: number) => void,
): Promise<Blob> {
  // Just big enough to cover the 1080x1440 output crop, never enlarged, and even
  // in both dimensions because H.264 4:2:0 requires it.
  const factor = 'min(1,max(1080/iw,1440/ih))'
  const scale = `scale=w='ceil(iw*${factor}/2)*2':h='ceil(ih*${factor}/2)*2'`
  const length = probe.duration ?? MAX_CLIP_SECONDS
  setProgressHandler((_p, micros) => onProgress(Math.min(0.99, Math.max(0, micros / 1e6 / length))))
  clearFFmpegLog()
  const code = await ffmpeg.exec([
    '-i', SOURCE,
    '-map', '0:V:0',
    // Keep the sound: it's what the visitor taps along to in the studio.
    '-map', '0:a:0?',
    '-t', String(MAX_CLIP_SECONDS),
    '-vf', scale,
    '-r', '30',
    '-c:v', 'libx264',
    '-preset', 'ultrafast',
    '-crf', '23',
    '-maxrate', '8M',
    '-bufsize', '16M',
    '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    '-ac', '2',
    '-movflags', '+faststart',
    'import.mp4',
  ])
  if (code !== 0) {
    throw new Error(`ffmpeg exited with code ${code}\n${getFFmpegLog()}`)
  }
  const data = await ffmpeg.readFile('import.mp4')
  await ffmpeg.deleteFile('import.mp4').catch(() => {})
  return new Blob([data as BlobPart], { type: 'video/mp4' })
}

/** Turn a dropped file into a clip the browser and the renderer can both read.
 *  Throws an Error whose message is fit to show the visitor. */
export async function prepareClip(
  file: File,
  onProgress: (ratio: number) => void,
): Promise<Blob> {
  return runExclusive(async () => {
    const ffmpeg = await getFFmpeg()
    let healthy = true
    try {
      // Mounted, not written: the core reads the file from disk as it needs it
      // instead of holding a multi-hundred-MB phone video in its heap.
      await ffmpeg.createDir(MOUNT)
      await ffmpeg.mount(FFFSType.WORKERFS, { blobs: [{ name: 'source', data: file }] }, MOUNT)

      const probe = await probeSource(ffmpeg)
      if (probe.duration != null && probe.duration > MAX_CLIP_SECONDS + 0.5) {
        throw new ClipRejected(`Clips can be up to ${MAX_CLIP_SECONDS} seconds. Trim it and try again.`)
      }
      if (fitsAsIs(file, probe)) {
        // Labelled mp4 whatever the extension: .mov is the same container family,
        // but some browsers refuse it by its QuickTime MIME type alone.
        const blob = new Blob([file], { type: 'video/mp4' })
        if (await playable(blob)) return blob
      }
      const converted = await convertSource(ffmpeg, probe, onProgress)
      if (!(await playable(converted))) {
        throw new ClipRejected("This video couldn't be converted into something playable.")
      }
      return converted
    } catch (e) {
      healthy = e instanceof ClipRejected && e.coreOk
      if (e instanceof ClipRejected) throw e
      console.error(`Could not import ${file.name}`, e)
      throw new Error("This video couldn't be converted. Try a shorter or smaller export.")
    } finally {
      setProgressHandler(null)
      if (healthy) {
        await ffmpeg.unmount(MOUNT).catch(() => {})
        await ffmpeg.deleteDir(MOUNT).catch(() => {})
      } else {
        resetFFmpeg()
      }
    }
  })
}
