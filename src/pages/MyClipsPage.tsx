import { Link } from 'react-router-dom'
import { userClipStore } from '../lib/userClips'
import { ClipStudio } from '../components/ClipStudio'

/** A visitor's own clips: added, tagged and kept entirely in their browser. */
export function MyClipsPage() {
  return (
    <ClipStudio
      store={userClipStore}
      title="My clips"
      intro="Add your own dance clips, tap along to each dancer's beat on the pad (or press Space), and save the BPM. Tagged clips are ready to use in Generate. They stay in this browser and are never uploaded."
      dropHint="video files up to 60s, ideally around 10s each"
      addLabel="Adding clip"
      confirmDelete
      completeAction={
        <Link to="/" className="ctl ctl--primary ctl--lg">
          Make an edit
        </Link>
      }
    />
  )
}
