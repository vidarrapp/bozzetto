import { pixelsToDataUrl } from '../viewer/MaterialPreview';
import type { Viewer } from '../viewer/Viewer';
import { myRigs, rigThumb, setRigThumb, type SavedRig } from './rigLibrary';

/**
 * The picture of a saved light rig: a neutral grey ball, the one the built-in rigs' pictures have, lit by
 * that rig's lights (key, fill, rim, the spots as they fall on a ball, the ambient), drawn by the viewer's
 * previewer and kept with the rig on this device (rigLibrary). Made when the rig is saved; a rig saved
 * before there were pictures gets one the first time the Asset library shows it.
 */

/** The size a rig's picture is kept at: the library tile shows it at 48 px, so this is sharp at double density. */
export const RIG_THUMB_SIZE = 96;
const DRAW_SIZE = 128;

const working = new Set<string>();
/** Rigs whose picture could not be drawn this visit: not asked again until the page is opened anew. */
const failed = new Set<string>();

/** Draw and keep the picture of a saved rig. Resolves true when it is kept. */
export async function makeRigThumb(viewer: Viewer, saved: SavedRig): Promise<boolean> {
  if (working.has(saved.id)) return false;
  working.add(saved.id);
  try {
    const pixels = await viewer.preview.request(`rig:${saved.id}`, { kind: 'rig', rig: saved.rig, size: DRAW_SIZE, centre: viewer.lighting.subjectCentre() }, true);
    const url = pixels ? pixelsToDataUrl(pixels, RIG_THUMB_SIZE) : '';
    const kept = !!url && setRigThumb(saved.id, url);
    if (!kept) failed.add(saved.id);
    return kept;
  } finally {
    working.delete(saved.id);
  }
}

/** Give every rig of mine that has no picture one (the library's Lighting tab asks as it shows them). */
export function ensureRigThumbs(viewer: Viewer): void {
  for (const r of myRigs()) {
    if (rigThumb(r.id) || failed.has(r.id) || working.has(r.id)) continue;
    void makeRigThumb(viewer, r);
  }
}
