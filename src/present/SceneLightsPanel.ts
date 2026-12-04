import { SidePanel } from '../sculpt/ui/SidePanel';
import { div } from '../ui/dom';
import { LightsGroup } from '../ui/sceneLights';
import { announceLightsChanged, setPickedLight } from '../ui/presentLights';
import type { Lighting } from '../viewer/Lighting';
import type { Viewer } from '../viewer/Viewer';
import { BackgroundGroundHost } from '../ui/backgroundGround';
import { EnvironmentLightHost } from '../ui/environmentLight';

/**
 * The Scene tab of the owner's Present page (present/): Sculpt's Present Scene tab, as far as this page goes. It
 * has the Lights group (Key, Fill, Rim and the spot lights, an eye each, a tap picks the light the Lighting tab then
 * shows the rows of) and Create, which here makes a spot light, then Environment light (the HDRI as a light) and
 * Background and ground. A frame project has no cameras or objects of its own to list. The view is rebuilt as the
 * frames change, so the lights are asked for each time.
 */
export class SceneLightsPanel extends SidePanel {
  private readonly group: LightsGroup;
  private readonly menu: HTMLDivElement;
  private readonly spot: HTMLButtonElement;
  private readonly note: HTMLSpanElement;

  private readonly onDocPointerDown = (e: Event): void => {
    if (!this.menu.hidden && !this.menu.contains(e.target as Node)) this.closeMenu();
  };

  private readonly background: BackgroundGroundHost;
  private readonly environment: EnvironmentLightHost;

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
    this.spot = document.createElement('button');
    this.spot.type = 'button';
    this.spot.className = 'outliner__menu-action';
    this.spot.dataset.role = 'create-spot';
    this.spot.title = 'A cone of light, above and in front of the model';
    const name = document.createElement('span');
    name.textContent = 'Spot light';
    this.note = document.createElement('span');
    this.note.className = 'outliner__menu-aside';
    this.spot.append(name, this.note);
    this.spot.addEventListener('click', () => {
      if (this.spot.disabled) return;
      this.closeMenu();
      const lighting = this.lighting();
      const id = lighting?.canAddSpot() ? lighting.addSpot() : null;
      if (!id) return;
      announceLightsChanged();
      setPickedLight(id);
    });
    this.menu.appendChild(this.spot);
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
    // Environment light, with the lights it is one of (Present's Lighting tab is the picked light's alone), and
    // Background and ground under it (Present's Render tab no longer has them).
    this.environment = new EnvironmentLightHost(viewer);
    this.body.appendChild(this.environment.el);
    this.background = new BackgroundGroundHost(viewer, false);
    this.body.appendChild(this.background.el);
    this.onCollapsedChange = (collapsed) => {
      if (collapsed) this.closeMenu();
      else {
        this.group.refresh();
        this.environment.rebuild();
        this.background.rebuild();
      }
    };
  }

  private openMenu(anchor: HTMLElement): void {
    const full = !!this.lighting() && !this.lighting()!.canAddSpot();
    this.spot.disabled = full;
    this.spot.classList.toggle('is-disabled', full);
    this.note.textContent = full ? 'Two is the most' : '';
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
    this.environment.dispose();
    this.menu.remove();
    super.dispose();
  }
}
