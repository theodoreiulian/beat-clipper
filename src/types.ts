// A dance clip. 'bundled' clips live as files under public/clips/, described by
// manifest.json (written on disk by the dev-only Library tab). 'user' clips were
// added by a visitor and exist only in that browser (src/lib/userClips.ts). BPM
// is the tempo the person is dancing at.
export interface Clip {
  id: string
  name: string
  bpm: number | null
  /** Seconds from the start of the clip to the first beat of the quantized grid */
  offset: number
  /** Usable window: footage before trimStart / after trimEnd is NEVER rendered.
   *  null / undefined means "no cut" at that end (use the clip's true start/end). */
  trimStart?: number | null
  trimEnd?: number | null
  source: 'bundled' | 'user'
  /** Playable URL: a public/clips path, or an object URL for a user clip. Stable
   *  for the life of the page either way — several caches are keyed by it. */
  url: string
}

// One row of manifest.json (the committed, shippable library description).
export interface ManifestEntry {
  id: string
  file: string
  bpm: number | null
  /** Seconds from the start of the clip to the first beat of the quantized grid */
  offset: number | null
  /** Usable-window bounds (seconds). null = no cut at that end. */
  trimStart?: number | null
  trimEnd?: number | null
}

export type OutputLength = 30 | 60 | 'full'

export interface BeatInfo {
  bpm: number
  onsetSeconds: number
}

export interface RenderOptions {
  beatBpm: number
  outputLength: OutputLength
}

/** The parts of a clip the tagging studio can edit. */
export type ClipEdit = Partial<Pick<ManifestEntry, 'bpm' | 'offset' | 'trimStart' | 'trimEnd'>>

export interface AddProgress {
  /** Files finished (succeeded or failed). */
  done: number
  total: number
  /** Overall progress, 0..1. */
  ratio: number
}

export interface AddResult {
  addedIds: string[]
  failed: { name: string; error: string }[]
}

/** Where the tagging studio keeps its clips: the repo on disk (owner, dev only)
 *  or this browser (visitors). */
export interface ClipStore {
  list(): Promise<Clip[]>
  add(files: File[], onProgress: (p: AddProgress) => void): Promise<AddResult>
  patch(id: string, fields: ClipEdit): Promise<void>
  remove(id: string): Promise<void>
  /** Called whenever the store changes. Returns an unsubscribe function. */
  subscribe?(listener: () => void): () => void
}
