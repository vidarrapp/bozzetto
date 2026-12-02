import { SidePanel } from '../sculpt/ui/SidePanel';
import { div } from '../ui/dom';
import { LightsGroup } from '../ui/sceneLights';
import { announceLightsChanged, setPickedLight } from '../ui/presentLights';
import { MAX_LOCAL_LIGHTS, type Lighting, type LocalType } from '../viewer/Lighting';
import type { Viewer } from '../viewer/Viewer';
import { BackgroundGroundHost } from '../ui/backgroundGround';

/**
 * The Scene tab of the owner's Present page (present/): Sculpt's Present Scene tab, as far as this page goes. It
 * has the Lights group (Key, Fill, Rim and the spot and point lights, an eye each, a tap picks the light the Lighting tab then
 * shows the rows of) and Create, which here makes a spot or a point light. A frame project has no cameras or objects of its
 * own to list. The view is rebuilt as the frames change, so the lights are asked for each time.
 */
export class SceneLightsPanel extends SidePanel {
  private readonly group: LightsGroup;
  private readonly menu: HTMLDivElement;
  private readonly choices: Array<{ type: LocalType; button: HTMLButtonElement; note: HTMLSpanElement }> = [];

  private readonly onDocPointerDown = (e: Event): void => {
    if (!this.menu.hidden && !this.menu.contains(e.target as Node)) this.closeMenu();
  };

  private readonly background: BackgroundGroundHost;

  constructor(
    private readonly lighting: () => Lighting | null,
    viewer: () => Viewer | null,
  ) {
    super({ id: 'scene', title: 'Scene', side: 'left', variant: 'panel--scene', collapsed: true });
    const header = div('outliner__header');
    const create = document.createElement('button');
    create.type = 'button';
    create.className = 'outliner__btn outliner__btn--wide';
    create.textContent = 'Create';
    header.appendChild(create);
    this.body.appendChild(header);

    this.menu = div('outliner__menu outliner__menu--create outliner__menu--present');
    this.menu.hidden = true;
    this.menu.dataset.role = 'present-create-menu';
    for (const [type, label, title] of [
      ['spot', 'Spot light', 'A cone of light, above and in front of the model'],
      ['point', 'Point light', 'A light that shines all round, above and in front of the model'],
    ] as const) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'outliner__menu-action';
      button.dataset.role = `create-${type}`;
      button.title = title;
      const name = document.createElement('span');
      name.textContent = label;
      const note = document.createElement('span');
      note.className = 'outliner__menu-aside';
      button.append(name, note);
      button.addEventListener('click', () => {
        if (button.disabled) return;
        this.closeMenu();
        const lighting = this.lighting();
        const id = lighting?.canAddSpot() ? lighting.addSpot(type) : null;
        if (!id) return;
        announceLightsChanged();
        setPickedLight(id);
      });
      this.menu.appendChild(button);
      this.choices.push({ type, button, note });
    }
    document.body.appendChild(this.menu);
    create.addEventListener('click', (e) => {
      e.stopPropagation();
      if (this.menu.hidden) this.openMenu(create);
      else this.closeMenu();
    });

    const list = div('outliner');
    this.group = new LightsGroup(this.lighting, (id) => setPickedLight(id));
    list.appendChild(this.group.el);
    this.body.appendChild(list);
    // Background and ground, under the lights (Present's Render tab no longer has them).
    this.background = new BackgroundGroundHost(viewer, false);
    this.body.appendChild(this.background.el);
    this.onCollapsedChange = (collapsed) => {
      if (collapsed) this.closeMenu();
      else {
        this.group.refresh();
        this.background.rebuild();
      }
    };
  }

  private openMenu(anchor: HTMLElement): void {
    const full = !!this.lighting() && !this.lighting()!.canAddSpot();
    for (const c of this.choices) {
      c.button.disabled = full;
      c.button.classList.toggle('is-disabled', full);
      c.note.textContent = full ? `${MAX_LOCAL_LIGHTS} is the most` : '';
      c.button.title = full ? `The most is ${MAX_LOCAL_LIGHTS} spot and point lights together. Take one out to add another.` : c.type === 'spot' ? 'A cone of light, above and in front of the model' : 'A light that shines all round, above and in front of the model';
    }
    const btn = anchor.getBoundingClientRect();
    const panel = this.root.getBoundingClientRect();
    this.menu.hidden = false;
    const w = this.menu.offsetWidth;
    const h = this.menu.offsetHeight;
    const right = panel.right + 6;
    const left = right + w <= window.innerWidth - 8 ? right : Math.max(8, btn.left);
    const wanted = right + w <= window.innerWidth - 8 ? btn.top : btn.bottom + 6;
    this.menu.style.left = `${Math.round(left)}px`;
    this.menu.style.top = `${Math.round(Math.min(window.innerHeight - h - 8, Math.max(8, wanted)))}px`;
    document.addEventListener('pointerdown', this.onDocPointerDown, true);
  }

  private closeMenu(): void {
    this.menu.hidden = true;
    document.removeEventListener('pointerdown', this.onDocPointerDown, true);
  }

  override dispose(): void {
    this.closeMenu();
    this.group.dispose();
    this.background.dispose();
    this.menu.remove();
    super.dispose();
  }
}
