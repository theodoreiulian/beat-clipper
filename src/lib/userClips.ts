import type { AddProgress, AddResult, Clip, ClipEdit, ClipStore, ManifestEntry } from '../types'
import { prepareClip } from './importClip'

/**
 * A visitor's own clips. They live in this browser's IndexedDB and nowhere else:
 * the app has no backend, so nothing is ever uploaded.
 *
 * Footage and description are separate stores so that saving a tag rewrites a few
 * bytes rather than a multi-megabyte video.
 */

const DB_NAME = 'beat-clipper-user-clips'
const META = 'meta'
const FOOTAGE = 'footage'

interface UserClipRow extends ManifestEntry {
  addedAt: number
}

let dbPromise: Promise<IDBDatabase> | null = null

function openDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1)
      req.onupgradeneeded = () => {
        req.result.createObjectStore(META, { keyPath: 'id' })
        req.result.createObjectStore(FOOTAGE)
      }
      req.onsuccess = () => {
        const db = req.result
        db.onclose = () => (dbPromise = null)
        db.onversionchange = () => {
          db.close()
          dbPromise = null
        }
        resolve(db)
      }
      req.onerror = () => reject(req.error)
    }).catch((e) => {
      dbPromise = null
      throw e
    })
  }
  return dbPromise
}

/** Run one transaction, resolving once it has committed. */
async function transact<T>(
  stores: string[],
  mode: IDBTransactionMode,
  body: (tx: IDBTransaction) => IDBRequest<T> | void,
): Promise<T> {
  const db = await openDb()
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(stores, mode)
    const req = body(tx)
    tx.oncomplete = () => resolve(req?.result as T)
    tx.onabort = () => reject(tx.error ?? new Error('Storage transaction aborted'))
  })
}

const listeners = new Set<() => void>()

function changed(): void {
  for (const cb of [...listeners]) cb()
}

/**
 * One object URL per clip for the life of the page, since the poster, duration
 * and cut caches are all keyed by it. Never revoked, even when the clip is
 * deleted: a cut list already open in the editor may still play that footage.
 */
const urls = new Map<string, Promise<string | null>>()

function urlOf(id: string): Promise<string | null> {
  let url = urls.get(id)
  if (!url) {
    url = transact<Blob | ArrayBuffer | undefined>([FOOTAGE], 'readonly', (tx) =>
      tx.objectStore(FOOTAGE).get(id),
    ).then((data) => {
      if (!data) return null
      const blob = data instanceof Blob ? data : new Blob([data], { type: 'video/mp4' })
      return URL.createObjectURL(blob)
    })
    url.catch(() => urls.delete(id))
    urls.set(id, url)
  }
  return url
}

/** Every clip this visitor has added, tagged or not, oldest first. */
export async function loadUserClips(): Promise<Clip[]> {
  const rows = await transact<UserClipRow[]>([META], 'readonly', (tx) =>
    tx.objectStore(META).getAll(),
  )
  rows.sort((a, b) => a.addedAt - b.addedAt)
  const clips = await Promise.all(
    rows.map(async (row): Promise<Clip | null> => {
      const url = await urlOf(row.id)
      if (!url) return null
      return {
        id: row.id,
        name: row.file,
        bpm: row.bpm,
        offset: row.offset ?? 0,
        trimStart: row.trimStart ?? null,
        trimEnd: row.trimEnd ?? null,
        source: 'user',
        url,
      }
    }),
  )
  return clips.filter((c): c is Clip => c != null)
}

export function subscribeUserClips(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

let blobSupport: Promise<boolean> | null = null

/**
 * Safari's private windows store bytes but not Blobs. Blobs stay the first choice
 * elsewhere because reading one back doesn't pull the video into memory.
 *
 * Tested in a scratch database rather than by trying and falling back: the
 * refused write never settles its transaction there, and the lock it keeps would
 * stall every later write to the same database.
 */
function canStoreBlobs(): Promise<boolean> {
  if (!blobSupport) {
    blobSupport = new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), 3000)
      const settle = (ok: boolean) => {
        clearTimeout(timer)
        resolve(ok)
      }
      try {
        const open = indexedDB.open(`${DB_NAME}-blob-check`, 1)
        open.onupgradeneeded = () => open.result.createObjectStore('s')
        open.onerror = () => settle(false)
        open.onsuccess = () => {
          const db = open.result
          try {
            const tx = db.transaction('s', 'readwrite')
            const put = tx.objectStore('s').put(new Blob(['x']), 1)
            put.onerror = () => settle(false)
            tx.oncomplete = () => {
              db.close()
              settle(true)
            }
            tx.onabort = () => settle(false)
          } catch {
            settle(false)
          }
        }
      } catch {
        settle(false)
      }
    })
  }
  return blobSupport
}

async function saveClip(name: string, footage: Blob): Promise<string> {
  // Not crypto.randomUUID: it doesn't exist on plain-http origins.
  const id = `mine-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  const row: UserClipRow = { id, file: name, bpm: null, offset: null, addedAt: Date.now() }
  try {
    const data = (await canStoreBlobs()) ? footage : await footage.arrayBuffer()
    await transact([META, FOOTAGE], 'readwrite', (tx) => {
      tx.objectStore(META).put(row)
      tx.objectStore(FOOTAGE).put(data, id)
    })
  } catch (e) {
    throw new Error(
      (e as DOMException)?.name === 'QuotaExceededError'
        ? 'Your browser is out of storage space. Delete some clips and try again.'
        : "Your browser wouldn't save this clip. Private windows often block storage.",
    )
  }
  return id
}

async function addClips(
  files: File[],
  onProgress: (p: AddProgress) => void,
): Promise<AddResult> {
  // Ask not to be evicted under disk pressure. Best effort; the answer changes
  // nothing about what we do next.
  void navigator.storage?.persist?.().catch(() => {})

  const result: AddResult = { addedIds: [], failed: [] }
  // One at a time: there is a single ffmpeg instance to check and convert with.
  for (let i = 0; i < files.length; i++) {
    const report = (ratio: number) =>
      onProgress({ done: i, total: files.length, ratio: (i + ratio) / files.length })
    report(0)
    try {
      const footage = await prepareClip(files[i], report)
      result.addedIds.push(await saveClip(files[i].name, footage))
      changed()
    } catch (e) {
      result.failed.push({
        name: files[i].name,
        error: e instanceof Error ? e.message : String(e),
      })
    }
  }
  onProgress({ done: files.length, total: files.length, ratio: 1 })
  return result
}

async function patchClip(id: string, fields: ClipEdit): Promise<void> {
  // Read and write in one transaction, so a trim save and a grid save landing
  // together can't overwrite each other.
  await transact([META], 'readwrite', (tx) => {
    const store = tx.objectStore(META)
    const get = store.get(id) as IDBRequest<UserClipRow | undefined>
    get.onsuccess = () => {
      if (get.result) store.put({ ...get.result, ...fields })
    }
  })
  changed()
}

async function removeClip(id: string): Promise<void> {
  await transact([META, FOOTAGE], 'readwrite', (tx) => {
    tx.objectStore(META).delete(id)
    tx.objectStore(FOOTAGE).delete(id)
  })
  changed()
}

/** This browser's clips, as the tagging studio's clip store. */
export const userClipStore: ClipStore = {
  list: loadUserClips,
  add: addClips,
  patch: patchClip,
  remove: removeClip,
  subscribe: subscribeUserClips,
}
