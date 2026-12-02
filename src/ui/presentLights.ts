import type { AnyLightId } from '../viewer/Lighting';

/**
 * Which light Present is on: the one hold-L moves, the one the Lighting tab shows the rows of, the one drawn as picked,
 * and the one the Scene tab marks. One place holds it, so the keys 1 to 5, a tap on a Scene row, a tap on a lamp in the
 * view and the status line all agree. Whoever picks calls setPickedLight (the Sculpt page goes through
 * PresentMode.pickLight, which says it on the status line and shows the markers first); whoever follows listens for
 * LIGHT_PICK_EVENT ({ id }) and reads pickedLight().
 */

/** The pick changed: detail { id }. */
export const LIGHT_PICK_EVENT = 'bozzetto:present-light';
/** The list of lights, or one's switch, changed (a spot made or taken out, a light turned on or off). */
export const LIGHTS_CHANGED_EVENT = 'bozzetto:lights-changed';

/** The order of the keys 1 to 5. */
export const LIGHT_ORDER: AnyLightId[] = ['key', 'fill', 'rim', 'spot1', 'spot2'];
export const LIGHT_NAMES: Record<AnyLightId, string> = { key: 'Key', fill: 'Fill', rim: 'Rim', spot1: 'Spot 1', spot2: 'Spot 2' };

export const isSpotId = (id: AnyLightId): id is 'spot1' | 'spot2' => id === 'spot1' || id === 'spot2';

let picked: AnyLightId = 'key';

export function pickedLight(): AnyLightId {
  return picked;
}

/** Make `id` the pick and tell the listeners (once, when it changes; `force` tells them anyway). */
export function setPickedLight(id: AnyLightId, force = false): void {
  if (id === picked && !force) return;
  picked = id;
  window.dispatchEvent(new CustomEvent(LIGHT_PICK_EVENT, { detail: { id } }));
}

/** The lights changed their list or their switch. */
export function announceLightsChanged(): void {
  window.dispatchEvent(new Event(LIGHTS_CHANGED_EVENT));
}

/** A spot that was taken out cannot stay the pick: the key is. Returns the pick as it stands. */
export function settlePick(hasSpot: (id: 'spot1' | 'spot2') => boolean): AnyLightId {
  if (isSpotId(picked) && !hasSpot(picked)) setPickedLight('key');
  return picked;
}
