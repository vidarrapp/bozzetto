import type { Viewer } from '../viewer/Viewer';
import { div, labelRow } from './dom';
import { AMOUNT, DEGREES, compactRange, CONTROLS_REFRESH_EVENT, section } from './Panel';

/**
 * Slider travel for the HDRI's intensity (owner call: most of the old 0..3
 * went unused at the top). A value past it is still reached by typing it,
 * and a look saved with one still renders as it was. The 0..2 is on its own
 * scale (Environment's ENV_INTENSITY_SCALE), the renderer's 0..0.4.
 */
const HDRI_INTENSITY_MAX = 2;

/**
 * The "Environment light" section, the HDRI as a light: which one (or None), its Intensity and its Rotation, the
 * last two folded away under None, where they have nothing to act on. Built into the Lighting tab of the public
 * viewer and into Present's Scene tab (EnvironmentLightHost puts it in both). Returns the function that reads the
 * select again from the viewer: the Asset library's HDRIs tab sets the environment under it.
 */
export function buildEnvironmentLight(body: HTMLElement, viewer: Viewer): () => void {
  const env = viewer.environment;
  const state = env.getState();
  const sec = section(body, 'Environment light');
  const select = document.createElement('select');
  select.appendChild(new Option('None', ''));
  for (const e of env.list()) select.appendChild(new Option(e.label, e.id));
  select.value = state.id ?? '';
  select.addEventListener('change', () => void env.setEnvironment(select.value || null));
  sec.appendChild(labelRow('HDRI', select));

  // Intensity and rotation have nothing to act on under "None".
  const rows = div('env-rows');
  rows.appendChild(compactRange('Intensity', 0, HDRI_INTENSITY_MAX, 0.01, state.intensity, (v) => env.setIntensity(v), { limits: AMOUNT }));
  rows.appendChild(compactRange('Rotation', 0, 360, 1, state.rotation, (v) => env.setOffset(v), { limits: DEGREES, unit: '°' }));
  sec.appendChild(rows);
  const fold = (): void => {
    rows.hidden = !select.value;
  };
  select.addEventListener('change', fold);
  fold();
  return () => {
    const id = env.getState().id ?? '';
    if (select.value !== id) select.value = id;
    fold();
  };
}

/**
 * The section wherever it stands: under the lights in Present's Scene tab, and in the public viewer's Lighting tab.
 * It is built from the viewer as it is when it is shown and again when a look is restored (the viewer of the owner's
 * Present page is remade as the frames change, so it is asked for each time); a hotkey or the Asset library's HDRIs
 * tab changing the environment (CONTROLS_REFRESH_EVENT) only has the select read again, so a row being dragged or
 * typed into is never taken from under the hand.
 */
export class EnvironmentLightHost {
  readonly el: HTMLDivElement;
  private sync: (() => void) | null = null;
  private readonly again = (): void => this.rebuild();
  private readonly read = (): void => {
    if (!this.el.hidden) this.sync?.();
  };

  constructor(private readonly viewer: () => Viewer | null) {
    this.el = div('scene-environment');
    this.el.dataset.role = 'environment-light';
    window.addEventListener('bozzetto:look-restored', this.again);
    window.addEventListener(CONTROLS_REFRESH_EVENT, this.read);
  }

  /** Build the rows again from the viewer as it stands; nothing while hidden, or with no view. */
  rebuild(): void {
    const v = this.viewer();
    this.el.replaceChildren();
    this.sync = v && !this.el.hidden ? buildEnvironmentLight(this.el, v) : null;
  }

  setShown(on: boolean): void {
    this.el.hidden = !on;
    this.rebuild();
  }

  dispose(): void {
    window.removeEventListener('bozzetto:look-restored', this.again);
    window.removeEventListener(CONTROLS_REFRESH_EVENT, this.read);
    this.sync = null;
    this.el.remove();
  }
}
