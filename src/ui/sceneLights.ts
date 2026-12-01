import { div } from './dom';
import { CONTROLS_REFRESH_EVENT } from './Panel';
import { SPOT_IDS, type AnyLightId, type Lighting, type SpotId } from '../viewer/Lighting';
import { LIGHT_NAMES, LIGHT_PICK_EVENT, LIGHTS_CHANGED_EVENT, announceLightsChanged, isSpotId, settlePick } from './presentLights';

/**
 * The Lights group of Present's Scene tab: Key, Fill and Rim, then each spot light there is. A row is an eye
 * (the light on or off, as the Lighting tab's switch is), its name, and on the picked row a trash can for a spot
 * (the three lights of the rig cannot be taken out, only turned off). A tap on a row picks the light: the
 * `pick` the page gives is the one the keys 1 to 5 go through.
 *
 * It lays out like the Cameras group, with the same row classes; the Sculpt page's Scene panel and the owner's
 * Present page's one both build it.
 */
export class LightsGroup {
  readonly el: HTMLDivElement;
  private readonly off: Array<() => void> = [];

  constructor(
    private readonly lighting: () => Lighting | null,
    private readonly pick: (id: AnyLightId) => void,
  ) {
    this.el = div('outliner__lights');
    this.el.dataset.role = 'lights-group';
    const again = (): void => this.refresh();
    for (const type of [LIGHT_PICK_EVENT, LIGHTS_CHANGED_EVENT, CONTROLS_REFRESH_EVENT, 'bozzetto:look-restored']) {
      window.addEventListener(type, again);
      this.off.push(() => window.removeEventListener(type, again));
    }
    this.refresh();
  }

  dispose(): void {
    for (const f of this.off) f();
    this.off.length = 0;
    this.el.remove();
  }

  refresh(): void {
    const lighting = this.lighting();
    const rows: HTMLElement[] = [];
    const head = div('outliner__group');
    head.textContent = 'Lights';
    rows.push(head);
    if (lighting) {
      const picked = settlePick((id) => lighting.hasSpot(id));
      const dir = lighting.state().map((l) => ({ id: l.id as AnyLightId, label: l.label, enabled: l.enabled }));
      const spots = lighting.spotState().map((s) => ({ id: s.id as AnyLightId, label: s.label, enabled: s.enabled }));
      for (const l of [...dir, ...spots]) rows.push(this.row(lighting, l, picked));
    }
    this.el.replaceChildren(...rows);
  }

  private row(lighting: Lighting, l: { id: AnyLightId; label: string; enabled: boolean }, picked: AnyLightId): HTMLElement {
    const row = div('outliner__row outliner__row--light');
    row.dataset.role = 'light-row';
    row.dataset.light = l.id;
    if (l.id === picked) row.classList.add('outliner__row--picked');
    if (!l.enabled) row.classList.add('outliner__row--hidden');
    const eye = iconBtn(l.enabled ? 'fi-ss-eye' : 'fi-ss-eye-crossed', l.enabled ? 'Turn off' : 'Turn on', () => {
      if (isSpotId(l.id)) lighting.setSpot(l.id, { enabled: !l.enabled });
      else lighting.setEnabled(l.id, !l.enabled);
      announceLightsChanged();
      window.dispatchEvent(new Event(CONTROLS_REFRESH_EVENT));
    });
    eye.dataset.role = 'light-eye';
    const name = document.createElement('span');
    name.className = 'outliner__name';
    name.dataset.role = 'light-name';
    name.textContent = LIGHT_NAMES[l.id] ?? l.label;
    row.append(eye, name);
    if (l.id === picked && isSpotId(l.id)) {
      const id: SpotId = l.id;
      const del = iconBtn('fi-ss-trash', 'Delete light', () => {
        if (SPOT_IDS.includes(id)) lighting.removeSpot(id);
        announceLightsChanged();
      });
      del.classList.add('outliner__icon--danger');
      del.dataset.role = 'light-delete';
      row.appendChild(del);
    }
    row.addEventListener('click', () => this.pick(l.id));
    return row;
  }
}

function iconBtn(icon: string, title: string, onPress: () => void): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'outliner__icon';
  btn.title = title;
  btn.setAttribute('aria-label', title);
  const glyph = document.createElement('i');
  glyph.className = `fi ${icon}`;
  glyph.setAttribute('aria-hidden', 'true');
  btn.appendChild(glyph);
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    onPress();
  });
  return btn;
}
