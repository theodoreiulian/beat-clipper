import { exportManifest } from '../lib/manifest'
import { diskClipStore } from '../lib/libraryApi'
import { ClipStudio } from '../components/ClipStudio'

/** Dev-only: the owner's studio for the committed library in public/clips/. */
export function TagPage() {
  return (
    <ClipStudio
      store={diskClipStore}
      title="Clip library"
      intro="Drop clips to add them straight into the library. Tap each clip's dance tempo on the pad (or press Space), then save it. It's written to the manifest on disk automatically. Arrow keys move between clips."
      actions={
        <button
          type="button"
          className="ctl ctl--primary"
          onClick={() => exportManifest()}
          title="Download a copy of manifest.json (optional backup)"
        >
          Backup manifest
        </button>
      }
      dropHint="video files, ideally under 10s each"
      addLabel="Uploading"
    />
  )
}
