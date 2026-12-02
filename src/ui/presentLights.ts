import { isLocalId, localLabel, type AnyLightId, type Lighting, type LocalId } from '../viewer/Lighting';

/**
 * Which light Present is on: the one hold-L moves, the one the Lighting tab shows the rows of, the one drawn as picked,
 * and the one the Scene tab marks. One place holds it, so the keys 1 to 9, a tap on a Scene row, a tap on a lamp in the
 * view and the status line all agree. Whoever picks calls setPickedLight (the Sculpt page goes through
 * PresentMode.pickLight, which says it on the status line and shows the markers first); whoever follows listens for
 * LIGHT_PICK_EVENT ({ id }) and reads pickedLight().
 */

/** The pick changed: detail { id }. */
export const LIGHT_PICK_EVENT = 'bozzetto:present-light';
/** The list of lights, or one's switch, changed (a local light made or taken out, a light turned on or off). */
export const LIGHTS_CHANGED_EVENT = 'bozzetto:lights-changed';

/** Key, Fill and Rim, the keys 1 to 3; the keys 4 to 9 are the local lights in list order (lightOrder). */
export const LIGHT_ORDER: AnyLightId[] = ['key', 'fill', 'rim'];
const DIRECTIONAL_NAMES: Record<string, string> = { key: 'Key', fill: 'Fill', rim: 'Rim' };

/** The order of the keys 1 to 9: Key, Fill, Rim, then each spot and point in the order of the list. */
export function lightOrder(lighting: Lighting): AnyLightId[] {
  return [...LIGHT_ORDER, ...lighting.localIds()];
}

/** A light's name in the panels and on the status line: "Key", "Spot 1", "Point 2". */
export const lightName = (id: AnyLightId): string => DIRECTIONAL_NAMES[id] ?? localLabel(id);

/** Whether an id is a local light (a spot or a point). */
export const isLocalLight = (id: AnyLightId): id is LocalId => isLocalId(id);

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

/** A local light that was taken out cannot stay the pick: the key is. Returns the pick as it stands. */
export function settlePick(hasSpot: (id: LocalId) => boolean): AnyLightId {
  if (isLocalLight(picked) && !hasSpot(picked)) setPickedLight('key');
  return picked;
}
