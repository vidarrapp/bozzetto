import { Box3, Color as ThreeColor, Euler, Matrix4, Quaternion, Raycaster, Sphere, Vector2, Vector3 } from 'three';
import { mat4 } from 'gl-matrix';
import { CM_PER_M, formatLength, LEGACY_ARMATURE_SCALE, UNITS, type UnitsMarker } from '../viewer/units';
import { armatureModel, clearArmature, fromSavedArmature, handArmature, markFigured, peekArmature, saveArmature, toSavedArmature } from '../armature/persist';
import { replaceText, workAtRisk } from '../ui/workAtRisk';
import { lookTimes } from '../viewer/lookUnits';
import { armatureWorkspace, type ArmatureSlot } from '../armature/workspace';
import type { ArmatureHost } from '../armature/host';
import { STUDIO_BG } from '../viewer/Environment';
import type { LookState, Viewer } from '../viewer/Viewer';
import { BrushCursor } from './bridge/BrushCursor';
import { CameraAdapter } from './bridge/CameraAdapter';
import { GeometrySync } from './bridge/GeometrySync';
import { GROUPS_LOCKED_NOTICE, TooManyGroups } from './bridge/polyGroups';
import { InputShell, SPACING_REV, STRENGTH_REV } from './bridge/InputShell';
import { PROFILE_REV } from './bridge/profile';
import Enums from '@sculpt-vendor/misc/Enums';
import Tablet from '@sculpt-vendor/misc/Tablet';
import { SculptSession } from './bridge/SculptSession';
import { boxOfPositions, checkRemesh, RemeshTooLarge } from './bridge/remeshBudget';
import {
  ScenePersist,
  SMOOTH_REV,
  type SculptSettings,
  clearSavedScene,
  loadSavedScene,
  loadSceneStatus,
  clearSculptLook,
  loadSculptLook,
  saveSculptLook,
  saveSculptSnapshot,
} from './bridge/ScenePersist';
import type { SavedScene, SceneLink } from './bridge/ScenePersist';
import type { BrushSymmetry, SymmetryAxis } from './bridge/symmetry';
import { WorldScaleBrush } from './bridge/worldScale';
import { buildToolTable, readToolTable, TOOLS_REV } from './tools/toolSettings';
import { sanitizeOrder, toolBars } from './tools/bars';
import { TOOLS } from './tools/registry';
import { TransformGizmo, type GizmoMode, type GizmoParts } from './bridge/transform';
import { MaterialLibrary, type SculptMaterial } from './bridge/materials';
import { DEFAULT_COAT_ROUGHNESS, DEFAULT_SUBSURFACE_COLOR } from '../viewer/surfaceDefaults';
import { presentationPatch, saveModelToGallery } from './bridge/GallerySave';
import { mergeSceneArrays, packScene, unpackScene } from './bridge/SceneFile';
import { galleryForm } from './ui/galleryForm';
import { failNotice, statusToast } from './ui/statusToast';
import { AuthExpiredError, checkSignIn, roleOf, type Role } from '../admin/api';
import { suspensionText } from '../net/account';
import { isProjectId } from '../net/ids';
import { takeOpen } from '../ui/openToken';
import { SculptToolbar } from './ui/SculptToolbar';
import { ToolsView } from '../library/ToolsView';
import { ModelsView } from '../library/TileViews';
import { MeasureOverlay } from './ui/MeasureOverlay';
import { LightMarkers } from './ui/LightMarkers';
import type { AnyLightId } from '../viewer/Lighting';
import { LIGHT_NAMES, LIGHT_ORDER, LIGHT_PICK_EVENT, LIGHTS_CHANGED_EVENT, announceLightsChanged, isSpotId, pickedLight, setPickedLight } from '../ui/stageLights';
import { LightHandles } from './ui/LightHandles';
import type { LightPose } from '../viewer/Lighting';
import { BrushSliders } from './ui/BrushSliders';
import { ScenePanel } from './ui/ScenePanel';
import { ScaleBanner, sceneSubjects } from './ui/SetScale';
import { InputDebug } from './ui/InputDebug';
import { perfLog } from '../viewer/perfLog';
import { settings } from '../ui/settings';
import { forcedByUrl } from '../ui/diagnostics';
import { PublishWindow } from './ui/PublishWindow';
import { FileMenu } from './ui/FileMenu';
import { SHELL_LAYOUT_EVENT } from './ui/shellLayout';
import * as blendModule from '../paint/blend';
import { projectSource } from './bridge/projectSource';
import type { ProjectSource } from './bridge/paintTools';
import { askText, askWindow } from '../ui/askWindow';
import './ui/shell.css';
import { Studio } from '../studio/Studio';
import { sculptWorkspaces } from './workspaces';
import type { MaterialPanel } from '../ui/MaterialPanel';
import { FileActions, type LookBridge } from './bridge/FileActions';
import { ModelPanel } from './ui/ModelPanel';
import { LayersPanel } from './ui/LayersPanel';
import { CONTROLS_REFRESH_EVENT } from '../ui/Panel';
import { LookPanels } from '../ui/lookPanels';
import { SculptPanel } from './ui/SculptPanel';
import { fromFileReferences, toFileReferences } from '../reference/board';
import { imageName, stillRatio } from '../viewer/capture/still';
import { StageMode, StageOutputPanel, type TurntableRequest } from './ui/Stage';
import { recordTurntable } from '../viewer/capture/turntable';
import { downloadBlob } from '../ui/download';
import type { SculptMesh } from '@sculpt-vendor/mesh/Mesh';
import { originOf } from '../ui/origin';
import { deviceStore, mayStore } from '../ui/deviceStorage';
import { sceneStateWord } from '../ui/sceneState';
import { defaultSceneName, newSceneName } from './bridge/SceneLibrary';

/**
 * Turntable coast: only fast ticks glide, and only a little.
 *
 * Decay is per SECOND, not per frame. A per-frame factor makes the glide
 * last as long as the machine is slow - measured still drifting three
 * seconds after the last tick under a software renderer, because thirty
 * frames of decay took that long to arrive. Velocity is degrees per second
 * and both the step and the decay are scaled by real elapsed time.
 *
 * Total glide is v0 * TAU, so v0 is set to make that about 1.75 steps: enough
 * to read as the wheel easing to a stop, not enough to be a flywheel.
 */
const SPIN_COAST_MIN_DEG = 3;
const SPIN_COAST_AFTER_MS = 90;
const SPIN_TAU_S = 0.15;
/** A locked camera tells why it will not move no more often than this. */
const CAMERA_HINT_GAP_MS = 4000;
const SPIN_COAST_TURNS = 1.75;
const SPIN_STOP_DEG_S = 2;
/**
 * Hard wall-clock deadline for the glide. The per-frame dt is clamped so a
 * stalled frame cannot fling the camera, but that clamp also slows the
 * DECAY when frames are scarce - which had the coast still drifting seconds
 * later on a software renderer. The deadline makes the end of the glide a
 * property of time rather than of frame rate.
 */
const SPIN_COAST_MAX_MS = 600;

/** Sculpt's clay: warmer and smoother than the viewer's neutral default. */
const SCULPT_ALBEDO = '#fed9a8';
const SCULPT_ROUGHNESS = 0.5;

/**
 * Mount sculpt mode into a running Viewer (plan section 5): build the vendored
 * editing session around Bozzetto's camera and canvas, adopt the sculpt mesh
 * as the scene subject, and arbitrate input ahead of OrbitControls.
 *
 * Mount defaults (plan 7.5, chosen for GPU cost): key light only, shadows
 * off, DoF off; the previous viewer state is restored on unmount. The default
 * sphere is ~50k triangles with its multiresolution stack available on
 * d / shift+d / ctrl+d.
 */
export async function mountSculptMode(viewer: Viewer): Promise<() => void> {
  const canvas = viewer.captureCanvas;
  const container = canvas.parentElement as HTMLElement;

  const camera = new CameraAdapter(viewer.camera, canvas);
  // The vendor asks for a redraw after every change it makes: the loop
  // repaints anyway, but a still frame's smoothing has to start over.
  const session = new SculptSession(camera, canvas, () => viewer.invalidate());
  // New objects stand on the floor, which is the viewer's: fixed at 0 plus
  // the scene's Floor offset in a scene on real units (holdFloor below).
  session.floorHeight = () => viewer.floorHeight() ?? 0;
  // Reload safety: a saved session takes the sphere's place (ScenePersist).
  // A ?lib=<id> link from a gallery card outranks it, and so do a
  // ?project=<id> link to a scene in Projects and a ?template=<id> link to
  // a template, which opens a copy of it - those are an explicit "open
  // this one", where the autosave is only "carry on where I was". A missing
  // or unreadable one falls back rather than failing the boot.
  const query = new URLSearchParams(window.location.search);
  // An address for Armature (`?armature=1`) opens the page on that workspace, and its project=,
  // template= and scope= are an armature's, left on the address for Armature to read: they open
  // nothing here.
  const armatureAddress = query.get('armature') === '1' && query.get('sculpt') !== '1';
  const libParam = armatureAddress ? null : query.get('lib');
  const projectParam = armatureAddress ? null : query.get('project');
  const templateParam = armatureAddress ? null : query.get('template');
  // Ids go into storage keys and request paths: a parameter that is not
  // one (net/ids) opens nothing, and the boot goes on as if it were not
  // there.
  const libId = isProjectId(libParam) ? libParam : null;
  const projectId = isProjectId(projectParam) ? projectParam : null;
  const templateId = isProjectId(templateParam) ? templateParam : null;
  // Edit in Sculpt from the owner's Projects page (docs/accounts.md §5):
  // with accounts on, the project is read and saved through the owner
  // tools rather than the account's own routes - how a template is edited
  // as itself.
  const projectScope = query.get('scope') === 'admin' ? ('admin' as const) : undefined;
  const asked = libParam !== null || projectParam !== null || templateParam !== null;
  // What the gallery card or the Projects page that sent this tab here
  // noted, if one did: that it has asked already (ui/openToken). Taken
  // whatever happens next, so it serves this boot and no later one.
  const sentHere = takeOpen();
  let saved: SavedScene | null = null;
  // The project the boot scene belongs to, if any: where Save to library
  // writes again. Set by how the scene was opened, never read from a file.
  let bootLink: SceneLink | null = null;
  // The boot scene's unsent copy on the shelf (FileActions.unsentCopy): the
  // autosave's, or the entry itself when that is what was opened.
  let bootUnsent: string | null = null;
  // Whether the boot scene is its project's as saved (SavedScene.synced):
  // a project opened, its device copy, or an autosave that said so. Read
  // only beside bootLink, which every way out of a boot scene clears.
  let bootSynced = false;
  let opened: ProjectOpen | null = null;
  // The opened scene's name, for the question below and for a failure.
  let openedName: string | null = null;
  // Which one this boot opens, as the page that sent it here notes it.
  const openKey = projectId ? `project:${projectId}` : templateId ? `template:${templateId}` : `lib:${libId}`;
  if (projectId) {
    opened = await openProjectAtBoot(projectId, projectScope);
    saved = opened.scene;
    bootLink = opened.link;
    bootSynced = true;
    openedName = opened.title;
  } else if (templateId) {
    // A copy: the template's scene, nobody's project. No link, so Save to
    // library makes the owner a new project (a guest, a download) and
    // never saves over the template; and no copy on the device's shelf.
    opened = await openTemplateAtBoot(templateId);
    saved = opened.scene;
    openedName = opened.title;
  } else if (libId) {
    const lib = await import('./bridge/SceneLibrary');
    saved = await lib.loadFromLibrary(libId);
    // A device copy of a project opens linked to it, so a save from here
    // updates that project rather than making a second one. So does an
    // unsent re-save, and a save that does upload takes its card's place.
    const entry = saved ? await lib.getLibraryEntry(libId) : null;
    const project = entry?.projectId ?? entry?.uploadTo;
    bootLink = entry && project ? { id: project, title: entry.name, ...(entry.scope ? { scope: entry.scope } : {}) } : null;
    bootUnsent = entry?.unsent ? entry.id : null;
    bootSynced = !!entry?.projectId && !entry.unsent;
    openedName = entry?.name ?? null;
  }
  if (asked) {
    // The link has done its job. Left in the address bar, a reload - or
    // iOS relaunching the tab with the same URL - would open the untouched
    // shelf copy again and hide every autosaved edit made since behind it.
    const url = new URL(window.location.href);
    url.searchParams.delete('lib');
    url.searchParams.delete('project');
    url.searchParams.delete('template');
    url.searchParams.delete('scope');
    history.replaceState(history.state, '', url);
  }
  const what = !openedName
    ? 'this scene'
    : opened?.kind === 'template'
      ? `a copy of "${openedName}"`
      : `"${openedName}"`;
  // A scene opened by its address replaces the work on this device: the
  // autosave is written over within seconds.
  // The gallery's cards ask first, but an address is a link like any
  // other, and any page can send one - so the boot asks too, unless the
  // page that sent this tab here asked already, about this same scene.
  // Declined, the work stays and boots as if no link had been followed.
  const askedAlready = sentHere === openKey;
  // The scene the device holds now, as the project it is (null for none): opening that same project
  // again keeps its armature, and nothing of it is at risk.
  const deviceStatus = await loadSceneStatus().catch(() => null);
  const deviceProject = deviceStatus?.project ?? null;
  const reopened = !!bootLink && deviceProject?.id === bootLink.id && (deviceProject.scope ?? null) === (bootLink.scope ?? null);
  // Work that exists in its project as saved, or in a file, is not at risk: no question for it.
  const replaceWords = saved && !askedAlready ? replaceText(await workAtRisk(reopened)) : null;
  if (replaceWords) {
    const yes = await askWindow({
      title: `Open ${what}?`,
      text: replaceWords,
      yes: 'Replace',
      danger: true,
    });
    if (!yes) {
      saved = null;
      bootLink = null;
      bootUnsent = null;
      opened = null;
    }
  }
  // Whether the boot scene is one that was asked for, rather than the
  // autosave standing in for an open that failed or was declined.
  let openedExplicitly = !!saved;
  // The material library is read with the scene it rides in: a record
  // whose materials will not load is as unusable as one whose objects
  // will not build, and is set aside the same way.
  const library = new MaterialLibrary(session);
  // What went wrong at boot, if anything: said once the page is up.
  let bootFailure: string | null = null;
  const LOST = 'Your last sculpt could not be restored, so Sculpt started a new one';
  /**
   * Build a record, its objects and then its materials. False when it
   * will not build, with nothing of it left behind but a fresh sphere:
   * replaceScene rolls its own half-built objects back, and a library
   * that failed after them is reset with the scene.
   */
  const build = (scene: SavedScene): boolean => {
    library.beginRestore();
    try {
      session.replaceScene(scene);
      library.loadFrom(scene);
      return true;
    } catch (err) {
      console.warn('sculpt restore failed:', err);
      library.endRestore();
      library.reset();
      session.newScene();
      return false;
    }
  };
  if (saved) {
    if (!build(saved)) {
      bootFailure = `Could not open ${what}: the scene is damaged`;
      saved = null;
      bootLink = null;
      bootUnsent = null;
      opened = null;
      openedExplicitly = false;
    }
  }
  // A model picked in the gallery's Create > Import model (?obj=1, the file
  // carried in IndexedDB: bridge/objHandoff): a new scene, the file its
  // object. It is parsed before anything is replaced, so a file with no
  // geometry in it costs nothing but its notice; and it replaces the work
  // on this device as an opened scene does, asked about here unless the
  // gallery asked already (ui/openToken), as a link to a scene is. Declined,
  // the work stays and the file is let go. The scene opens unmarked, the
  // object at the file's own coordinates (owner decision): an OBJ does not
  // say its units, so the Set scale banner asks how tall it really is.
  let objMesh: ReturnType<SculptSession['openParsedOBJ']> | null = null;
  if (!asked && query.get('obj') === '1') {
    const { takeObjHandoff } = await import('./bridge/objHandoff');
    const handoff = await takeObjHandoff();
    if (handoff) {
      const { parseModel } = await import('./bridge/modelImport');
      let parsed: Awaited<ReturnType<typeof parseModel>> | null = null;
      let why = 'no geometry found in that OBJ file';
      try {
        parsed = await parseModel(handoff.format ?? 'obj', handoff.bytes ?? new TextEncoder().encode(handoff.text).buffer);
      } catch (err) {
        parsed = null;
        if (handoff.format && err instanceof Error) why = err.message.replace(/^That/, 'that');
      }
      const replaceWords = sentHere === `obj:${handoff.id}` ? null : replaceText(await workAtRisk());
      if (!parsed || !parsed.positions.length || !parsed.faceSizes.length) {
        bootFailure ??= `Could not import "${handoff.name}": ${why}`;
      } else if (
        !replaceWords ||
        (await askWindow({
          title: `Open "${handoff.name}" as a new scene?`,
          text: replaceWords,
          yes: 'Replace',
          danger: true,
        }))
      ) {
        try {
          // A frame from the viewer is on real units already (units 'cm'): its scene is marked, the object at its true size on the floor.
          objMesh = handoff.units === 'cm' ? session.addParsedOBJ(parsed, false, handoff.name, null) : session.openParsedOBJ(parsed, handoff.zUp, handoff.name);
        } catch (err) {
          bootFailure ??= `Could not import "${handoff.name}": ${err instanceof Error ? err.message.replace(/\.$/, '') : String(err)}`;
        }
        // A new scene: the autosave and its look go, as New scene's do -
        // once the object stands, so a file that would not build leaves
        // the work where it was.
        if (objMesh) await Promise.all([clearSavedScene(true), clearSculptLook()]);
      }
    }
    const url = new URL(window.location.href);
    url.searchParams.delete('obj');
    history.replaceState(history.state, '', url);
  }
  if (!saved && !objMesh) {
    let autosaved: SavedScene | null = null;
    try {
      autosaved = await loadSavedScene();
    } catch (err) {
      // There, but unreadable (ScenePersist): set aside, and said so.
      console.warn('sculpt autosave unreadable, starting fresh:', err);
      void clearSavedScene();
      bootFailure ??= LOST;
    }
    if (autosaved && build(autosaved)) {
      saved = autosaved;
      bootLink = saved.project ?? null;
      bootUnsent = saved.unsent ?? null;
      bootSynced = saved.synced === true;
    } else if (autosaved) {
      // A malformed record must never brick sculpt entry: drop it, start
      // clean, and say so rather than leave the work to vanish unexplained.
      void clearSavedScene();
      bootFailure ??= LOST;
    }
  }
  // A new scene is empty (the Scene panel's Create choices are where it starts). The display
  // binds to an object while it is built, so one stands until the mount is up; a restored
  // 0-mesh scene also uses one briefly, then drops only the temporary sphere without clearing
  // its cameras, guide, measures or units. `?start=sphere` keeps it for a fresh scene.
  const bootEmpty = !session.getMesh() && (!!saved || query.get('start') !== 'sphere');
  if (!session.getMesh()) session.addSphere();
  const multimesh = session.getMesh()!;
  // The boot scene is the floor of history: its add-states must not be
  // undoable (ctrl+z or the rail buttons would delete restored objects).
  session.clearHistory();

  // The perf log's entries carry the active object's size, so a slow write
  // or a stall can be read against how heavy the model was at the time.
  perfLog.triangles = () => session.getMesh()?.getNbTriangles() ?? 0;

  // The poly groups' hidden faces and colours reach every object's display.
  GeometrySync.decor = session.groups;
  // A flat varying takes the first corner on WebGPU and the last on WebGL 2.
  GeometrySync.provoking = (viewer.renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend ? 0 : 2;
  const sync = new GeometrySync();
  // Every upload is a change to the picture (Viewer.invalidate).
  sync.onChange = () => viewer.invalidate();
  sync.bind(multimesh as unknown as SculptMesh);

  // The floor (owner decision): fixed at 0, raised or lowered by the look's
  // Floor offset, in a scene on real units; one from before them keeps the
  // floor that follows its subject, as it had, until Set scale. Before the
  // subject is fitted, since a fixed floor is not sized by it. Again
  // whenever the scene's units change (New, Open, Set scale).
  const holdFloor = (): void => viewer.lockFloor(session.getUnits() ? 0 : null);
  // The AO as the project under the mode has it, read before the floor is
  // held: on real units the record's radius is told against this scene's
  // subject, and it goes back (dispose) once the floor is the project's again.
  const savedAO = viewer.getAOState();
  const savedFloorOffset = viewer.getFloorOffset();
  holdFloor();

  // The display mesh adopts the sculpt geometry (with the vendor mesh's
  // matrix: its normalizeSize scales by matrix, not by baking), so the whole
  // Material and Render panels - material mode, albedo/roughness, matcaps,
  // smooth/flat, wireframe - drive the sculpt subject through the existing machinery.
  viewer.enterSculpt(
    sync.geometry,
    new Matrix4().fromArray(multimesh.getMatrix()),
    liveWorldBox(multimesh as unknown as SculptMesh),
    () => sync.wireGeometry(),
  );
  // The shadows fit every visible object as it is now: added, moved,
  // scaled, remeshed or grown by a stroke. The octree bounds the vendor
  // keeps are cheap to read once a frame (see liveWorldBox).
  const shadowBox = new Box3();
  const shadowCorner = new Vector3();
  // Armature, a workspace of this page, loaded on first use (armature/workspace.ts): until then
  // the scene has no armature and none of it is drawn; once it has, the posed mannequin is one
  // more thing the shadows fit.
  let armatureSlot: ArmatureSlot | null = null;
  /** The Armature workspace is in front. */
  let inArmatureWorkspace = false;
  /** The armature's row was the last thing tapped in the Scene panel: the Material tab's Surface section is the mannequin's. */
  let armatureSelected = false;
  /** Whether a figure stood in the scene when the mannequin was last shown or hidden for it. */
  let figureWas = false;
  /** What the armature's kept record was last told of that; null before it was, and once the armature has gone. */
  let figureMarked: boolean | null = null;
  /** Tell it, once a change: this is asked every frame, and a write a frame would keep every save of the scene waiting. */
  const markFigure = (on: boolean): void => {
    if (figureMarked === on) return;
    figureMarked = on;
    void markFigured(on);
  };
  /** The mannequin goes or comes back when a figure stands in the scene or does not (a remesh, its undo, its redo). */
  const syncFigure = (): void => {
    if (armatureSlot?.present() && figureMade() !== figureWas) {
      figureWas = !figureWas;
      armatureSlot.figureChanged();
    }
    if (armatureSlot?.present()) markFigure(figureMade());
    else figureMarked = null;
  };
  /** The marks that a figure was made from the armature, forgotten with the armature. */
  const forgetFigure = (): void => {
    figureKept = false;
    figureMesh = null;
    figureStep = null;
    figureWas = false;
  };
  /** The scene's armature is gone (a new scene, a delete): its row, its marks and the device's record go too. */
  const dropArmature = async (): Promise<boolean> => {
    const slot = armatureSlot;
    if (!slot) return false;
    if (inArmatureWorkspace) studio.go('sculpt');
    const file = await slot.remove();
    if (!file) {
      // Nothing loaded yet but a record may wait (the page's own load not begun): the record goes too.
      await clearArmature();
      forgetFigure();
      return false;
    }
    armatureSelected = false;
    forgetFigure();
    scenePanel?.refresh();
    studio.material.refreshSurface();
    viewer.invalidate();
    // A load of the armature's that was finishing as it went (Undo, then Redo at once) repaints the list
    // after this: once more when it has settled, so the row is never left behind.
    window.setTimeout(() => scenePanel?.refresh(), 0);
    return true;
  };
  /**
   * The Scene row's Delete: the armature goes from the scene, with an undo step on the scene's history
   * (Undo puts the armature back as it was, Redo takes it out again). The armatures saved to the library
   * are not touched: this is the scene's own, the one the device keeps.
   */
  const deleteArmature = async (): Promise<void> => {
    const slot = armatureSlot;
    if (!slot?.present()) return;
    const file = slot.mount()?.record();
    if (!file) return;
    if (!(await dropArmature())) return;
    session.getStateManager().pushStateCustom(
      () => {
        void armatureSlot?.restore(file).then(() => scenePanel?.refresh());
      },
      () =>
        void dropArmature()
          .catch((err) => console.warn('armature: Redo of Delete failed', err))
          .finally(() => scenePanel?.refresh()),
    );
  };
  viewer.setShadowSubject(() => {
    shadowBox.makeEmpty();
    for (const mesh of session.getMeshes()) {
      if (!mesh.isVisible()) continue;
      const b = mesh.computeWorldBound();
      shadowBox.expandByPoint(shadowCorner.set(b[0], b[1], b[2]));
      shadowBox.expandByPoint(shadowCorner.set(b[3], b[4], b[5]));
    }
    armatureSlot?.shadowBox(shadowBox);
    return shadowBox.isEmpty() ? null : shadowBox;
  });

  // View-follow lighting (review decision): the rig rides the camera orbit
  // as a delta from a REFERENCE view, approximating turning the model in
  // your hand - the underside is lit when you look at it from below. The
  // L-drag offset still composes on top.
  //
  // The reference is captured HERE, straight after enterSculpt framed the
  // model from the default three-quarter direction, because that is the
  // orientation the rig's default azimuth and elevation were authored
  // against. Capturing it later - after a restored look has moved the
  // camera - left the rig at its world default while the camera sat two
  // hundred degrees away, which put the key light behind the subject on
  // every re-entry.
  const camScratch = {
    prevPos: new Vector3(),
    prevQuat: new Quaternion(),
    dir: new Vector3(),
    eul: new Euler(),
    q: new Quaternion(),
    entryInv: new Quaternion(),
    delta: new Quaternion(),
  };
  const orbitQuat = (out: Quaternion): Quaternion => {
    viewer.camera.getWorldDirection(camScratch.dir);
    camScratch.dir.multiplyScalar(-1); // subject -> camera
    const azim = Math.atan2(camScratch.dir.x, camScratch.dir.z);
    const elev = Math.asin(Math.min(1, Math.max(-1, camScratch.dir.y)));
    return out.setFromEuler(camScratch.eul.set(-elev, azim, 0, 'YXZ'));
  };
  orbitQuat(camScratch.entryInv).invert();

  // Performance defaults (plan 7.5): one light, no DoF, no HDRI
  // environment sampling (the hemisphere ambient carries the fill; cheapest
  // possible IBL is none), and the cavity composite instead of GTAO. All
  // saved and restored around the session.
  const lighting = viewer.lighting;
  const savedLights = lighting.serialize();
  const savedDof = viewer.getDoFState();
  const savedEnv = viewer.scene.environment;
  const savedMaterial = viewer.materials.getMaterialState();
  const savedShadowsMaster = lighting.getShadowsMaster();
  const savedGround = viewer.getGround();
  lighting.setEnabled('fill', false);
  lighting.setEnabled('rim', false);
  // Shadows on by default (review call): they read the form far better than
  // the flat key light did, and the frame cost is affordable now.
  lighting.setShadowsMaster(true);
  if (savedDof.enabled) viewer.setDoF({ enabled: false });
  viewer.onDofChange?.();
  viewer.scene.environment = null;
  // Said here rather than left to the Render panel, which reads the AO
  // model back from the look (Reset look returns to this, too).
  viewer.setAO({ enabled: false });
  viewer.setSculptShading(true);
  // Smooth shading is the sculpt default (owner call, 2026-12-11): the
  // material starts smooth and this no longer forces flat, so a new scene
  // opens smooth while a loaded project keeps its own saved setting. The
  // panel checkbox still drives it live.
  // Clay, not the viewer's neutral grey: warmer and less rough, which reads
  // form better under a single key light and suits what the app is for.
  // Sculpt-local, so a published project's own saved material is untouched.
  viewer.materials.setAlbedo(SCULPT_ALBEDO);
  viewer.materials.setRoughness(SCULPT_ROUGHNESS);
  // Colour while sculpting is the object's albedo times its paint, the
  // `color` attribute (white until painted). The shader reads each object's
  // own albedo off its display mesh (syncAlbedos), so objects with different
  // materials each show theirs and the paint stays exactly as picked.
  viewer.materials.setSculptVertexColor(true);
  viewer.materials.setSculptVertexPBR(true);
  // Materials are per object now: a named set of albedo/roughness/metalness
  // written across a mesh's attributes, rather than one uniform for the
  // whole scene. The Material panel's Surface controls drive the ACTIVE object's
  // material, so those sliders keep meaning what they look like they mean.
  const paintTool = (): { _color?: Float32Array } =>
    session.getSculptManager().getTool(Enums.Tools.PAINT);
  // Paint owns COLOUR ONLY. Upstream's Paint also writes roughness and
  // metalness from its own settings - which default to rough 0.3, metal
  // 0.95, so every stroke turned the clay mirror-shiny (owner bug report).
  // Bozzetto's surface response belongs to the object's material; the
  // vendor ships the off-switches, so use them.
  {
    const paint = session.getSculptManager().getTool(Enums.Tools.PAINT);
    paint._writeRoughness = false;
    paint._writeMetalness = false;
  }
  const paintColorOf = (): string => {
    const c = paintTool()._color;
    if (!c) return '#ffffff';
    return `#${new ThreeColor().setRGB(c[0], c[1], c[2]).getHexString()}`;
  };
  const setPaintColorOn = (hex: string): void => {
    const c = paintTool()._color;
    if (!c) return;
    const col = new ThreeColor(hex);
    c[0] = col.r;
    c[1] = col.g;
    c[2] = col.b;
  };
  // A restored scene brought its own library and assignments with it (the
  // boot's build, above), before the panels are built, so the first thing
  // they show is right.
  const activeMaterial = (): SculptMaterial => {
    const active = session.getMesh();
    return active ? library.materialFor(active) : library.list()[0];
  };
  const pushActiveMaterial = (patch: Partial<Omit<SculptMaterial, 'id'>>): void => {
    library.update(activeMaterial().id, patch);
    session.render();
  };
  viewer.materials.onAlbedoChange = () => {
    if (syncingPanel) return;
    const albedo = viewer.materials.getMaterialState().albedo;
    if (albedo !== activeMaterial().albedo) pushActiveMaterial({ albedo });
  };
  /**
   * Push the active object's material into the Material panel's controls.
   * Those controls edit a material, and which material depends on what is
   * selected, so switching objects has to re-point them.
   */
  // True while the panel is being pointed at a different material. The
  // setters below fire the same change hooks a user edit does, and without
  // this the sync was read back as an edit and wrote the OUTGOING object's
  // colour onto the incoming object's material.
  let syncingPanel = false;
  /**
   * Apply a look (or re-point the panel) without the material hooks reading
   * it back as an edit. Materials.applyMaterialState goes through the same
   * setAlbedo/setRoughness/setMetalness a user drag does, so restoring a
   * look wrote the LOOK's material onto whichever object was selected -
   * which is how a reopened file came back with one object's colour on
   * another's material. The object's own material wins in sculpt mode, so
   * the panel is re-pointed at it afterwards.
   */
  // Declared ABOVE the look restore below: syncPanelMaterial touches it
  // during mount, and a later `let` is a temporal dead zone at that point
  // (found the hard way - the whole sculpt boot died on it).
  let modelPanel: ModelPanel | null = null;
  let layersPanel: LayersPanel | null = null;
  let materialPanel: MaterialPanel | null = null;
  // Cameras (Scene panel): the viewer's one camera is set from a camera, and read back into it.
  session.cameras.host = {
    read: () => viewer.readView(),
    place: (pose, locked) => viewer.placeView(pose, locked),
    unlock: () => viewer.setViewLocked(false),
    size: (pose) => viewer.viewHeight(pose),
  };
  const applyLookSafely = async (look: Parameters<Viewer['applyLook']>[0]): Promise<void> => {
    syncingPanel = true;
    try {
      await viewer.applyLook(look);
    } finally {
      syncingPanel = false;
    }
    // A look carries the view it was saved at: the camera looked through is where it stands.
    session.cameras.settle();
    syncPanelMaterial();
  };
  const syncPanelMaterial = (): void => {
    const mat = activeMaterial();
    if (!mat) return;
    const mats = viewer.materials;
    syncingPanel = true;
    try {
      mats.setAlbedo(mat.albedo);
      mats.setRoughness(mat.roughness);
      mats.setMetalness(mat.metalness);
      mats.setSurfaceValues({
        clearcoat: mat.clearcoat ?? 0,
        clearcoatRoughness: mat.clearcoatRoughness ?? DEFAULT_COAT_ROUGHNESS,
        subsurface: mat.subsurface ?? 0,
        subsurfaceColor: mat.subsurfaceColor ?? DEFAULT_SUBSURFACE_COLOR,
      });
    } finally {
      syncingPanel = false;
    }
    window.dispatchEvent(new CustomEvent('bozzetto:look-restored'));
    materialPanel?.refreshSurface();
  };
  viewer.materials.onPbrChange = () => {
    if (syncingPanel) return;
    const st = viewer.materials.getMaterialState();
    const mat = activeMaterial();
    if (st.roughness !== mat.roughness || st.metalness !== mat.metalness) {
      pushActiveMaterial({ roughness: st.roughness, metalness: st.metalness });
    }
  };
  viewer.materials.onSurfaceChange = () => {
    if (syncingPanel) return;
    const v = viewer.materials.getSurfaceValues();
    const mat = activeMaterial();
    const same =
      v.clearcoat === (mat.clearcoat ?? 0) &&
      v.clearcoatRoughness === (mat.clearcoatRoughness ?? DEFAULT_COAT_ROUGHNESS) &&
      v.subsurface === (mat.subsurface ?? 0) &&
      v.subsurfaceColor.toLowerCase() === (mat.subsurfaceColor ?? DEFAULT_SUBSURFACE_COLOR).toLowerCase();
    if (!same) pushActiveMaterial(v);
  };
  // No stage under a work in progress: the floor/pedestal hid the sculpt's
  // underside. g (or the panel) cycles it back on when wanted.
  viewer.setGround('off');
  // A neutral grey backdrop (STUDIO_BG) until a saved look says otherwise.
  viewer.environment.setBackgroundMode('color');
  viewer.environment.setBackgroundColor(STUDIO_BG);
  // Snapshot the mount defaults BEFORE any saved look lands on top: this is
  // what "Reset look" goes back to, and it has to be captured here, while
  // the defaults above are still what the viewer is showing.
  const defaultLook = viewer.getLook();
  /**
   * The look kept from the last session. One kept before the unit was a
   * centimetre has no marker: beside a scene that opened from metres it
   * was in metres too, and comes to centimetres the same way (times 100);
   * beside any other it is taken as it is.
   */
  const storedLook = async (): Promise<LookState | null> => {
    const kept = await loadSculptLook();
    if (!kept) return null;
    return !kept.onCentimetres && session.getOpenedFrom() === 'm' ? lookTimes(kept.look, CM_PER_M) : kept.look;
  };
  // ...and then, on top of those defaults, whatever the last session set up.
  // Without this, leaving sculpt mode and coming back reset every look-dev
  // control - the defaults above are only meant for a first visit. A scene
  // opened from a card or from Projects brings the look it was saved under
  // instead, as File > Open does with the same bytes.
  await applyLookSafely(openedExplicitly && saved?.look ? saved.look : await storedLook());
  const onLookReset = (): void => {
    void (async () => {
      await clearSculptLook();
      await applyLookSafely(defaultLook);
      window.dispatchEvent(new CustomEvent('bozzetto:look-restored'));
    })();
  };
  window.addEventListener('bozzetto:look-reset', onLookReset);

  // Multi-mesh (WS4): the ACTIVE mesh renders through the primary sync and
  // the viewer's display machinery; every other scene object gets its own
  // sync + extra display mesh sharing the primary's material. Reconciled on
  // every mesh-list or selection change (extract, add, dyntopo, undo).
  let scenePanel: ScenePanel | null = null;
  let publishWindow: PublishWindow | null = null;
  let fileMenu: FileMenu | null = null;
  let sculptPanel: SculptPanel | null = null;
  let sliders: BrushSliders | null = null;
  // Stage mode (ui/Stage): the frame tick turns its turntable, so it is
  // declared before the first frame can ask.
  let stage: StageMode | null = null;
  // The Paint workspace (enterPaint / leavePaint, below): a workspace of this page as Stage is.
  let paintOn = false;
  /** Where Stage goes when it ends, where it is not back to the workspace it began in (a key to another one). */
  let stageLeavesTo: 'sculpt' | 'paint' | null = null;
  // In Paint, an object with dynamic topology on gets a notice (once a visit to the page) offering to turn it off: set below.
  let suggestStatic: () => void = () => undefined;
  // The controller tells the shell the workspace it is in (set once the workspaces are registered).
  let paintPath: () => void = () => undefined;
  let projectPrefetch: (() => void) | null = null;
  const extras = new Map<
    SculptMesh,
    { sync: GeometrySync; handle: ReturnType<Viewer['addSculptExtra']> }
  >();
  /**
   * Each object's own albedo to its display mesh: the shared material
   * multiplies the object's paint by it, so objects with different materials
   * each show their own, and a change of an albedo is this and a redraw.
   */
  const syncAlbedos = (): void => {
    const active = session.getMesh();
    viewer.setSculptAlbedo('primary', active ? library.materialFor(active).albedo : '#ffffff');
    viewer.setSculptSurface('primary', active ? library.materialFor(active) : {});
    for (const [mesh, e] of extras) {
      viewer.setSculptAlbedo(e.handle, library.materialFor(mesh).albedo);
      viewer.setSculptSurface(e.handle, library.materialFor(mesh));
    }
  };
  const reconcile = (): void => {
    const active = session.getMesh();
    const list = session.getMeshes();
    for (const [mesh, e] of extras) {
      if (!list.includes(mesh) || mesh === active) {
        viewer.removeSculptExtra(e.handle);
        e.sync.dispose();
        extras.delete(mesh);
      }
    }
    for (const mesh of list) {
      if (mesh === active) continue;
      const existing = extras.get(mesh);
      if (existing) {
        viewer.setSculptExtraMatrix(existing.handle, new Matrix4().fromArray(mesh.getMatrix()));
        existing.handle.visible = mesh.isVisible();
        viewer.setSculptLocked(existing.handle, session.isLocked(mesh));
        continue;
      }
      const extraSync = new GeometrySync();
      extraSync.onChange = () => viewer.invalidate();
      extraSync.bind(mesh);
      const handle = viewer.addSculptExtra(
        extraSync.geometry,
        new Matrix4().fromArray(mesh.getMatrix()),
        () => extraSync.wireGeometry(),
      );
      handle.visible = mesh.isVisible();
      viewer.setSculptLocked(handle, session.isLocked(mesh));
      extras.set(mesh, { sync: extraSync, handle });
    }
    // The outliner eye and padlock: the vendor flag and the session's lock
    // set are the truth, the display follows (a locked object draws as if
    // fully masked).
    // An empty scene (the last object deleted) draws nothing: the primary
    // display still holds the last active object's geometry.
    viewer.setSculptVisible(active ? active.isVisible() : false);
    viewer.setSculptLocked('primary', !!active && session.isLocked(active));
    // A newly added object still has SculptGL's white vertex colours.
    library.applyNew();
    syncAlbedos();
    syncHighlights();
  };
  /**
   * Selection outlines: on every selected object while the Select tool or
   * the gizmo is up, off while a brush is - a halo under the pen would
   * only get in the way of reading the surface.
   */
  // The shell and the gizmo are built after the first reconcile runs, so
  // the sync reads them through holders that start out saying "no".
  let highlightSources = { selecting: (): boolean => false, gizmoActive: (): boolean => false };
  // None in Stage mode either: the view is the presentation.
  let stageActive = false;
  const syncHighlights = (): void => {
    const show = !stageActive && (highlightSources.selecting() || highlightSources.gizmoActive());
    const selected = new Set(session.getSelectedMeshes());
    const active = session.getMesh();
    viewer.highlightSculpt('primary', show && !!active && selected.has(active));
    for (const [mesh, e] of extras) viewer.highlightSculpt(e.handle, show && selected.has(mesh));
  };
  session.onSelectionChange = () => {
    armatureSelected = false;
    session.measure.select(null);
    session.cameras.select(null);
    scenePanel?.refresh();
    materialPanel?.refreshSurface();
    syncHighlights();
  };

  // Poly groups (polyGroups.ts): an edit, its undo, a transfer or a level
  // change redraws every object's hidden faces and colours, and the
  // Groups list follows. The edits are undo states, which the autosave
  // already hears.
  session.groups.onChange = () => {
    GeometrySync.refreshAll();
    modelPanel?.refreshGroups();
  };
  /** Shift+F, and the Groups list's switch: the group colours on or off. */
  const setGroupColors = (on: boolean): void => {
    session.groups.setShowing(on);
    // The attribute first, so the material never reads one that is not there.
    GeometrySync.refreshAll();
    viewer.materials.setSculptGroupColors(on);
    modelPanel?.refreshGroups();
    session.render();
  };
  /** Ctrl+G, and the Groups list's From mask: the masked faces into a new group, the mask cleared (one undo step). */
  const groupFromMask = (): void => {
    const mesh = session.getMesh();
    if (!mesh) return;
    try {
      const g = session.groups.fromMask(mesh);
      if (g === -3) statusToast('').fail(GROUPS_LOCKED_NOTICE);
      else if (g === -1) statusToast('').fail('Mask some faces first: a face whose corners are all masked joins the new group.');
      else if (g < 0) statusToast('').fail('Too little is masked: groups follow the base mesh, so a base face joins when most of it is masked. Mask more, or step down to level 0.');
      else if (session.groups.lastSnapped) statusToast('').done(`${session.groups.names(mesh)[g]}: the masked faces, to the nearest base-mesh edges`);
      else statusToast('').done(`${session.groups.names(mesh)[g]}: the masked faces`);
    } catch (err) {
      if (!(err instanceof TooManyGroups)) throw err;
      statusToast('').fail(err.message);
    }
  };

  // The gizmo refuses hidden and locked objects: moving what you cannot see
  // (or deliberately froze) is never what a press meant.
  const gizmoTarget = (): SculptMesh | null => {
    const active = session.getMesh();
    return active && active.isVisible() && !session.isLocked(active) ? active : null;
  };

  /**
   * Solo (alt+q, the rail's Solo button, or the Scene panel's solo eye): the session
   * hides the other objects and keeps their eyes; the display, the gizmo
   * and the panel follow here. View state, so the autosave is not told.
   */
  const setSolo = (on: boolean): void => {
    if (on === session.isSolo()) return;
    session.setSolo(on);
    reconcile();
    if (gizmo.isActive()) gizmo.attach(gizmoTarget());
    scenePanel?.refresh();
    sliders?.refreshHistory();
  };

  // Dyntopo, undo and subdivision can swap the active mesh instance; follow it.
  // Two quick dabs at one spot are strokes, not a focus request: the
  // viewer's double-tap DoF lock stays off for the whole mode.
  viewer.tapToFocus = false;

  // The title strip's readout, brought up to date; made below, once the strip is.
  let refreshReadout: () => void = () => undefined;
  session.onActiveMeshChange = () => {
    const active = session.getMesh();
    if (active) {
      sync.bind(active);
      viewer.setSculptMatrix(new Matrix4().fromArray(active.getMatrix()));
    }
    reconcile();
    syncFigure();
    scenePanel?.refresh();
    sculptPanel?.refreshState();
    modelPanel?.refreshState();
    modelPanel?.refreshGroups();
    layersPanel?.refresh();
    modelPanel?.refreshMeasures();
    syncPanelMaterial();
    if (gizmo.isActive()) gizmo.attach(gizmoTarget());
    refreshReadout();
    suggestStatic();
  };
  reconcile();

  // A small transient pill announces level moves ("Subdiv 2/4"): steps,
  // ctrl+d, and undo/redo that land on another level. The palette's
  // Topology block shows the same numbers, so it follows along.
  const levelToast = makeLevelToast();
  session.onLevelChange = (sel, levels) => {
    levelToast.show(sel + 1, levels);
    modelPanel?.refreshTopology();
    refreshReadout();
  };

  // The title strip: the menus, the readout of the project and the active
  // object (name, live triangle count, level), Publish and the hide button.
  // Its readout is what the stats corner at the top left of the view was.
  // The page's shell (studio/Studio.ts): the strip with the path and the readout, the four
  // menus, the edge column, the details overlay, the Material and Reference panels with the
  // page's one reference board. The three workspaces of this page are registered with it at
  // the end of the mount (sculptWorkspaces).
  const studio = new Studio(viewer, {
    referenceScope: 'sculpt',
    material: {
      sculpting: true,
      cavity: true,
      colour: true,
      surface: {
        hasObject: () => !!session.getMesh(),
        // The assigned material's name; "Several" over a selection that mixes them. Assigning is the Scene panel's.
        materialName: () => {
          const picked = session.getSelectedMeshes();
          const names = new Set((picked.length ? picked : [session.getMesh()]).filter((m) => !!m).map((m) => library.materialFor(m!).name));
          return names.size > 1 ? 'Several' : (names.values().next().value ?? '');
        },
      },
    },
  });
  const strip = studio.strip;
  materialPanel = studio.material;
  // Whether the scene is as last saved to its project: the autosave's count (set once it exists).
  let syncedNow: () => boolean = () => false;
  /** The copy on this device written now, without the autosave's wait (the Save key for a guest); false when saving on this device is off. Set once the autosave exists. */
  let keepNow: () => Promise<boolean> = async () => false;

  // The opt-in hardware input log, for bugs that only exist on a real
  // tablet: Preferences > Diagnostics, or ?inputdebug=1 for the page. It is
  // put up once the input shell exists (syncInputDebug, below). The stall
  // log lives with the viewer (mountViewer), in every mode.
  let inputDebug: InputDebug | null = null;

  // Tab clears the interface for focused work; the toggle owns the ways back.
  // The page's one toggle, the viewer's (mountViewer): Sculpt adds its
  // toolbar button to it rather than a second veil of its own.
  const chrome = studio.chrome;

  const cursor = new BrushCursor(container);
  // The surface ring is projected SVG: crisp at any DPI on any backend. The
  // container's size is kept by an observer rather than read per point: a
  // ring projects fifty points between writes to the SVG, and every read
  // after a write forced the browser to lay the page out again.
  const projVec = new Vector3();
  const viewSize = { w: container.clientWidth, h: container.clientHeight };
  const sizeObserver = new ResizeObserver(() => {
    viewSize.w = container.clientWidth;
    viewSize.h = container.clientHeight;
  });
  sizeObserver.observe(container);
  cursor.setProjector((p) => {
    projVec.set(p[0], p[1], p[2]).project(viewer.camera);
    if (projVec.z > 1 || projVec.z < -1) return null;
    return [(projVec.x * 0.5 + 0.5) * viewSize.w, (0.5 - projVec.y * 0.5) * viewSize.h];
  });

  // Before the controls: the turntable's coast turns the camera, which the
  // controls then carry on from, and the history buttons' flags.
  const spinTick = (): void => {
    // Coast: once the ticks stop arriving, keep the spin going briefly and
    // let it decay. The gap check keeps this from double-counting while the
    // wheel is still feeding steps.
    if (spin.vel !== 0) {
      const now = performance.now();
      const dt = Math.min(0.05, Math.max(0, (now - spin.lastFrame) / 1000));
      spin.lastFrame = now;
      if (now > spin.until) spin.vel = 0;
      else if (now - spin.lastTick > SPIN_COAST_AFTER_MS) {
        viewer.orbitAzimuthAbout(spin.centre, spin.vel * dt);
        spin.vel *= Math.exp(-dt / SPIN_TAU_S);
        if (Math.abs(spin.vel) < SPIN_STOP_DEG_S) spin.vel = 0;
      }
    }
    // History flags move through many routes (strokes, panel ops, keyboard,
    // buttons, restore); polling each frame is cheaper than wiring them all.
    sliders?.refreshHistory();
    // The channel box follows every route a matrix moves by (the gizmo,
    // undo, Set scale, a typed value); a compare of sixteen numbers per
    // object, and only while the box is up and can be seen.
    sculptPanel?.tickChannels();
    // Stage's turntable, before the controls as the coast is.
    stage?.tick();
    // A figure made, or its step undone or redone: the mannequin goes or comes back.
    syncFigure();
  };
  // After the controls and the pivot re-centring, so everything that hangs
  // off the camera uses the camera this frame renders with: the light rig
  // used to follow from onTick, a frame behind the view while it turned.
  // The cursor re-projects when the camera moves under a still pointer
  // (wheel zoom), and a hover owed a pick gets it, once a frame.
  // The calipers' lines and labels re-project with the camera and with
  // any object that moves under them (MeasureOverlay.tick compares).
  let measureOverlay: MeasureOverlay | null = null;
  // Stage's light markers (LightMarkers): one for each light that is on, for as long as Stage is up; a press on one picks its light.
  let lightMarkers: LightMarkers | null = null;
  // Which light Stage's L moves: Key when Stage is entered; the keys 1 to 5 and a tap on a Scene row or a lamp pick (Stage only).
  // The pick itself is kept in ui/stageLights, where the Lighting tab and the Scene tab read it.
  // The handles of the picked light (LightHandles): arrows and an aim ring on a spot, the marker of Key, Fill and Rim.
  let lightHandles: LightHandles | null = null;
  let handleSyncAt = 0;
  const HANDLE_SYNC_MS = 120;
  /** The light an off-light note was made for, so a drag says it once. */
  let offNoted: AnyLightId | null = null;
  /** Whether a light of the rig is there to pick: the three directional ones always, a spot once it is added. */
  const lightExists = (id: AnyLightId): boolean => (id === 'spot1' || id === 'spot2' ? lighting.hasSpot(id) : !lighting.isRemoved(id));
  const lightOn = (id: AnyLightId): boolean =>
    id === 'spot1' || id === 'spot2' ? !!lighting.spotState().find((sp) => sp.id === id)?.enabled : !!lighting.state().find((l) => l.id === id)?.enabled;
  /** The picked spot's lamp is orange, and the markers are drawn for the pick as it stands (not waiting for a frame). */
  const pickedLamp = (): void => {
    const id = pickedLight();
    viewer.lamps.setPicked(isSpotId(id) ? id : null);
    lightMarkers?.tick();
  };
  let lightNote: { clear(): void } | null = null;
  const sayLight = (text: string): void => {
    lightNote?.clear();
    const note = statusToast('');
    note.done(text);
    lightNote = note;
  };
  /**
   * Pick a light for Stage: what L moves, what the Lighting tab shows the rows of, what is drawn as picked (the
   * lamp and the marker) and what the Scene tab marks. The keys 1 to 5, a tap on a Scene row and a tap on a lamp all
   * come here (StageMode.pickLight). `say` puts the light's name on the status line.
   */
  const selectLight = (id: AnyLightId, say: boolean): boolean => {
    if (!lightExists(id)) {
      if (say) sayLight(`No ${LIGHT_NAMES[id]} light. Add one with Create in the Scene tab.`);
      return false;
    }
    // A camera picked in the Scene tab would take Delete from the light.
    session.cameras.select(null);
    setPickedLight(id);
    pickedLamp();
    const on = lightOn(id);
    offNoted = on ? null : id;
    if (say) sayLight(on ? `${LIGHT_NAMES[id]} light` : `${LIGHT_NAMES[id]} is off`);
    return true;
  };
  // A pick made elsewhere (a spot taken out, the Lighting tab) moves the lamp too; a change of the lights is kept with the look.
  window.addEventListener(LIGHT_PICK_EVENT, pickedLamp);
  const followLights = (): void => {
    pickedLamp();
    scheduleLookStore();
  };
  window.addEventListener(LIGHTS_CHANGED_EVENT, followLights);
  const followTick = (): void => {
    input.flushHover();
    measureOverlay?.tick();
    const cam = viewer.camera;
    if (cam.position.equals(camScratch.prevPos) && cam.quaternion.equals(camScratch.prevQuat)) {
      return;
    }
    camScratch.prevPos.copy(cam.position);
    camScratch.prevQuat.copy(cam.quaternion);
    viewer.lighting.setRigFollow(
      camScratch.delta.copy(orbitQuat(camScratch.q)).multiply(camScratch.entryInv),
    );
    // A world-scale radius is a function of the camera, so it has to be
    // re-derived when the camera moves and not only when a pointer does:
    // a wheel zoom on a still pointer would otherwise leave the tool
    // holding the pixel radius from the old distance.
    worldScale.sync();
    cursor.refresh();
  };
  viewer.onTick = spinTick;
  // After the controls, not before: onTick's camera is overwritten by
  // controls.update() later in the same frame.
  viewer.onPostControls = () => {
    applyPivotOrbit();
    followTick();
    // After the rig has followed the camera: the markers draw from where the lights are now.
    lightMarkers?.tick();
    lightHandles?.tick();
  };

  /**
   * Orbit around the last stroke instead of the middle of the view, without
   * the view jumping when the pivot moves.
   *
   * OrbitControls can only rotate about its own target, and moving that
   * target off the view axis necessarily swings the view - which is exactly
   * the jump to avoid. So the target is left alone and OrbitControls is used
   * purely as an input device: each frame of a drag, the rotation R it has
   * produced (the turn from the start offset to the current one) is re-applied
   * about the pivot instead. Rotating camera and target rigidly about P by
   * the same R IS a rotation about P, and since both move together the
   * controls' own spherical state is untouched, so nothing fights back and
   * damping, pinch and dolly all keep working.
   */
  const pivot = new Vector3();
  const UP = new Vector3(0, 1, 0);
  /**
   * The previous frame's corrected camera and target, while a drag is being
   * re-centred. The correction is INCREMENTAL - each frame it re-applies
   * only what the controls did in that frame - because the absolute form
   * (rebuild the whole state from the drag's first frame) silently ate
   * panning: a pan moves camera and target together, leaving the offset
   * unchanged, so the rotation derived from it was the identity and the
   * correction put the view straight back where the pan started.
   */
  let prev: { cam: Vector3; target: Vector3 } | null = null;
  /** How long the damped tail after a release stays re-centred. */
  const ORBIT_SETTLE_MS = 900;
  let orbitUntil = 0;

  const orbitScratch = {
    cam: new Vector3(),
    tgt: new Vector3(),
    off0: new Vector3(),
    off1: new Vector3(),
    pan: new Vector3(),
    outCam: new Vector3(),
    outTgt: new Vector3(),
    x: new Vector3(),
    y: new Vector3(),
    z: new Vector3(),
    m0: new Matrix4(),
    m1: new Matrix4(),
    r: new Matrix4(),
    q: new Quaternion(),
  };

  /**
   * The camera's no-roll world basis for a camera-to-target offset, which is
   * what fixes the rotation completely: OrbitControls keeps up at +Y, so the
   * offset alone determines the orientation. False when the offset is along
   * the up axis, where the basis is undefined (the controls clamp short of
   * it, so this is only a guard).
   */
  const basisOf = (off: Vector3, m: Matrix4): boolean => {
    const { x, y, z } = orbitScratch;
    z.copy(off).normalize();
    x.crossVectors(UP, z);
    if (x.lengthSq() < 1e-8) return false;
    x.normalize();
    y.crossVectors(z, x);
    m.makeBasis(x, y, z);
    return true;
  };

  /**
   * A frame is a reset: the orbit's settling tail must not read the jump
   * to the framing as one more increment of the drag and re-apply it
   * about the old pivot, which left an F pressed just after an orbit or a
   * pinch off-centre.
   */
  const endPivotOrbit = (): void => {
    prev = null;
    orbitUntil = 0;
  };

  const beginPivotOrbit = (): void => {
    orbitUntil = 0;
    const st = viewer.getCameraState();
    prev = {
      cam: new Vector3(st.position[0], st.position[1], st.position[2]),
      target: new Vector3(st.target[0], st.target[1], st.target[2]),
    };
  };

  const applyPivotOrbit = (): void => {
    if (!prev) return;
    if (orbitUntil > 0 && performance.now() > orbitUntil) {
      prev = null;
      orbitUntil = 0;
      return;
    }
    const sc = orbitScratch;
    // Every frame of an orbit: read the camera in place, no copies.
    const cam = sc.cam.copy(viewer.camera.position);
    const tgt = sc.tgt.copy(viewer.orbitTarget());
    const off0 = sc.off0.subVectors(prev.cam, prev.target);
    const off1 = sc.off1.subVectors(cam, tgt);
    const d0 = off0.length();
    const d1 = off1.length();
    if (d0 < 1e-6 || d1 < 1e-6 || !basisOf(off0, sc.m0) || !basisOf(off1, sc.m1)) {
      prev.cam.copy(cam);
      prev.target.copy(tgt);
      return;
    }
    // Split the frame into the rotation the controls made and the pan they
    // made: a rotation leaves the target alone, so whatever the target moved
    // IS the pan, and it passes through untouched. Rebuilding the rotation
    // from the two bases (rather than a minimal arc between the offsets)
    // keeps it roll-free, which is what holds the pivot on screen.
    sc.q.setFromRotationMatrix(sc.r.multiplyMatrices(sc.m1, sc.m0.transpose()));
    const scale = d1 / d0;
    const pan = sc.pan.subVectors(tgt, prev.target);
    const place = (from: Vector3, out: Vector3): Vector3 =>
      out
        .copy(from)
        .sub(pivot)
        .applyQuaternion(sc.q)
        .multiplyScalar(scale)
        .add(pivot)
        .add(pan);
    viewer.setCameraState(place(prev.cam, sc.outCam), place(prev.target, sc.outTgt));
    prev.cam.copy(sc.outCam);
    prev.target.copy(sc.outTgt);
  };

  /**
   * Where a zoom heads (owner request): the last edit, the point the orbit
   * pivots on, once a stroke has put the pivot there; before that (a new
   * scene, an object just created or opened, or after a frame, which puts
   * the pivot back on the middle), the surface under the pointer or the
   * pinch, so the wheel zooms into the spot it points at; off the model,
   * the target, as OrbitControls always did. `editEpoch` is the session's
   * scene epoch when a stroke last set the pivot, -1 once a frame resets
   * it: an object arriving or a scene opening moves the epoch on, which
   * counts as a reset too.
   */
  let editEpoch = -1;
  const zoomPoint = new Vector3();
  const zoomFocus = (at: { x: number; y: number } | null): Vector3 | null => {
    if (editEpoch === session.sceneEpoch) return zoomPoint.copy(pivot);
    if (!at) return null;
    const r = viewer.captureCanvas.getBoundingClientRect();
    const pr = session.getPixelRatio();
    const hit = session.surfacePointAt((at.x - r.left) * pr, (at.y - r.top) * pr);
    return hit ? zoomPoint.set(hit[0], hit[1], hit[2]) : null;
  };
  // A zoom moves camera and target together about its point: the orbit
  // re-centring's record of the view moves with them, or the next frame
  // would read the zoom as part of the orbit and scale about the pivot
  // again.
  // Two fingers hold the surface under their middle (never the last edit),
  // as a pan with the mouse or the pen's button holds the surface under the
  // press. What a pan grabs becomes the point the orbit turns about, and
  // zooms head there, as after a stroke (owner request).
  const fingerPoint = new Vector3();
  const surfaceUnder = (at: { x: number; y: number } | null): Vector3 | null => {
    if (!at) return null;
    const r = viewer.captureCanvas.getBoundingClientRect();
    const pr = session.getPixelRatio();
    const hit = session.surfacePointAt((at.x - r.left) * pr, (at.y - r.top) * pr);
    if (!hit) return null;
    pivot.set(hit[0], hit[1], hit[2]);
    editEpoch = session.sceneEpoch;
    return fingerPoint.set(hit[0], hit[1], hit[2]);
  };
  viewer.setZoomFocus(
    zoomFocus,
    (point, s) => {
      if (!prev) return;
      prev.cam.sub(point).multiplyScalar(s).add(point);
      prev.target.sub(point).multiplyScalar(s).add(point);
    },
    surfaceUnder,
  );

  // Turntable (arrow keys / a wheel mapped to them). Two things separate it
  // from a drag-orbit: it always spins about the OBJECT's centre, never the
  // stroke pivot, so it stays a turntable wherever you have been working;
  // and a fast spin coasts briefly instead of stopping dead with the wheel.
  // vel is degrees per second; lastFrame is what makes the decay wall-clock.
  const spin = { vel: 0, lastTick: 0, lastFrame: 0, until: 0, centre: new Vector3() };
  const turntable = (deg: number): void => {
    const active = session.getMesh();
    if (active) liveWorldBox(active).getCenter(spin.centre);
    viewer.orbitAzimuthAbout(spin.centre, deg);
    // Only a genuinely fast tick leaves momentum behind; a single keypress
    // or a slow creep should stop exactly where it was put.
    spin.vel =
      Math.abs(deg) >= SPIN_COAST_MIN_DEG ? (deg * SPIN_COAST_TURNS) / SPIN_TAU_S : 0;
    spin.lastTick = performance.now();
    spin.lastFrame = spin.lastTick;
    spin.until = spin.lastTick + SPIN_COAST_MAX_MS;
  };

  // F and A, and View > Frame selected and Frame all.
  /** Framing fits the stage to what is framed; the posed mannequin, while it is drawn, is part of what the stage is fitted to (the camera does not move). */
  const stageTakesMannequin = (): void => {
    const b = new Box3();
    if (armatureSlot?.shadowBox(b)) viewer.fitSubject(b.union(viewer.subjectBounds()), false);
  };
  const frameModel = (): void => {
    const active = session.getMesh();
    if (!active) return;
    endPivotOrbit();
    editEpoch = -1;
    // Only what shows: hidden poly groups are left out of the framing.
    const box = visibleWorldBox(active, session.groups.hiddenFaces(active));
    viewer.frameBounds(box);
    stageTakesMannequin();
    // Framing re-centres deliberately, so it also resets what you orbit
    // around; otherwise the next drag would swing away from the framing.
    box.getCenter(pivot);
  };
  const frameAll = (): void => {
    const meshes = session.getMeshes().filter((m) => m.isVisible());
    if (meshes.length === 0) return;
    const box = visibleWorldBox(meshes[0], session.groups.hiddenFaces(meshes[0]));
    for (let i = 1; i < meshes.length; i++) box.union(visibleWorldBox(meshes[i], session.groups.hiddenFaces(meshes[i])));
    endPivotOrbit();
    editEpoch = -1;
    viewer.frameBounds(box);
    stageTakesMannequin();
    box.getCenter(pivot);
  };
  const input = new InputShell(session, container, cursor, {
    frameModel,
    selectModeChanged: (on) => {
      toolbar.setSelectActive(on);
      sculptPanel?.refreshBrush();
      syncHighlights();
    },
    selectInRect: (rect) => {
      // An object is in the marquee when its projected world bound meets
      // the rectangle: the eight corners of the bound, through the camera,
      // in container pixels.
      const r = container.getBoundingClientRect();
      const hits: SculptMesh[] = [];
      for (const mesh of session.getMeshes()) {
        if (!mesh.isVisible()) continue;
        const b = mesh.computeWorldBound();
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, infront = false;
        for (let i = 0; i < 8; i++) {
          const p = new Vector3(b[i & 1 ? 3 : 0], b[i & 2 ? 4 : 1], b[i & 4 ? 5 : 2]).project(viewer.camera);
          if (p.z > 1) continue; // behind the camera
          infront = true;
          const sx = ((p.x + 1) / 2) * r.width;
          const sy = ((1 - p.y) / 2) * r.height;
          minX = Math.min(minX, sx); maxX = Math.max(maxX, sx);
          minY = Math.min(minY, sy); maxY = Math.max(maxY, sy);
        }
        if (!infront) continue;
        if (maxX >= rect.x0 && minX <= rect.x1 && maxY >= rect.y0 && minY <= rect.y1) hits.push(mesh);
      }
      return hits;
    },
    deleteSelected: () => scenePanel?.deleteSelected(),
    mirrorSelected: () => scenePanel?.mirrorActive(session.getSymmetryAxis()),
    mergeSelected: () => scenePanel?.mergeSelected(),
    toggleSolo: () => setSolo(!session.isSolo()),
    stepObject: (dir, extend) => scenePanel?.step(dir, extend),
    frameAll,
    // Remember where the work was; do NOT move the view for it. The jump
    // after every stroke was the objectionable part, not the re-pivot.
    // Zooms head there from now on, until a frame or a new object.
    focusEdit: (point) => {
      pivot.set(point[0], point[1], point[2]);
      editEpoch = session.sceneEpoch;
    },
    // Once painted, an object owns its vertex colours: recolouring the
    // material must not wipe the strokes.
    transformMode: (mode) => enterTransform(mode),
    transformToggle: () => toolbar.onToggleTransform?.(),
    transformExit: () => exitTransform(),
    markPainted: () => {
      const active = session.getMesh();
      if (active) library.markPainted(active);
    },
    orbitBegin: () => beginPivotOrbit(),
    // Not cleared on release: the controls keep easing for a while after the
    // finger lifts, and that damped tail has to stay re-centred too or it
    // undoes part of the correction.
    orbitEnd: () => {
      orbitUntil = performance.now() + ORBIT_SETTLE_MS;
    },
    orbitHalt: () => viewer.haltOrbit(),
    // Stage's Render has the Shadows master as the first row of Display: open, it is told at once.
    toggleShadows: () => {
      lighting.setShadowsMaster(!lighting.getShadowsMaster());
      window.dispatchEvent(new Event(CONTROLS_REFRESH_EVENT));
    },
    // The panels re-read their controls when they open. The Wireframe switch
    // (the Material panel's, Render's in Stage), open, is told at once.
    toggleArrangeReferences: () => referenceBoard.setArranging(!referenceBoard.isArranging()),
    toggleWireframe: () => {
      viewer.toggleWireframe();
      window.dispatchEvent(new Event(CONTROLS_REFRESH_EVENT));
    },
    // Sideways swings the key light around the model, up/down raises it
    // (Lighting.nudgeKey, which Armature mode's hold-L drag shares).
    moveKeyLight: (deltaAzimuth, deltaElevation) => {
      let id: AnyLightId = stageActive ? pickedLight() : 'key';
      // A spot that was removed after it was picked: the key moves instead.
      if (!lightExists(id)) {
        id = 'key';
        setPickedLight('key');
      }
      // A light that is off still turns (the Lighting tab shows its angles); the note says why the view does not change.
      if (stageActive && offNoted !== id && !lightOn(id)) {
        offNoted = id;
        sayLight(`${LIGHT_NAMES[id]} is off`);
      }
      lighting.nudge(id, deltaAzimuth, deltaElevation);
      // The Render panel's azimuth/elevation rows read their values once,
      // when built; without this the sliders kept showing wherever the
      // light was before the drag. One rebuild after the drag settles.
      clearTimeout(lightSyncTimer);
      lightSyncTimer = window.setTimeout(
        () => window.dispatchEvent(new CustomEvent('bozzetto:look-restored')),
        350,
      );
    },
    pickLight: (index) => {
      const id = LIGHT_ORDER[index];
      if (id) stage?.pickLight(id);
    },
    // Delete or Backspace on the picked spot light: it goes, and undo brings it back.
    deletePickedSpot: () => {
      const id = pickedLight();
      if (!stageActive || !isSpotId(id) || !lighting.hasSpot(id)) return false;
      lighting.removeSpot(id);
      setPickedLight('key');
      announceLightsChanged();
      return true;
    },
    handlePress: (x, y) => lightHandles?.press(x, y) ?? false,
    handleMove: (x, y) => lightHandles?.move(x, y),
    handleRelease: () => lightHandles?.release(),
    // A press on the marker of a light that is not the picked one picks it, said on the status line as a key's pick is.
    markerPick: (x, y) => {
      const hit = lightMarkers?.lightAt(x, y) ?? null;
      if (!hit || hit === pickedLight()) return false;
      return selectLight(hit, true);
    },
    lampAt: (x, y) => {
      const hit = viewer.lamps.hit(x, y, viewer.camera, viewer.captureCanvas.getBoundingClientRect(), viewer.subjectBoundsNow(), lighting);
      if (!hit) return false;
      selectLight(hit, false);
      return true;
    },
    orbitY: (deltaDeg) => turntable(deltaDeg),
    dolly: (factor, at) => viewer.dolly(factor, at),
    toggleChrome: () => chrome.handleTab(),
    goWorkspace: (to) => void studio.go(to),
    save: () => void fileMenu?.save(),
    togglePlay: () => stage?.toggleTurning(),
    extractMasked: () => session.extractMasked(modelPanel?.getExtractThickness() ?? (session.getUnits() ? 0.5 : 1)),
    toggleMaskTint: () => {
      viewer.materials.setSculptMaskTint(!viewer.materials.getSculptMaskTint());
    },
    toggleGroupColors: () => setGroupColors(!session.groups.isShowing()),
    groupFromMask: () => groupFromMask(),
  });
  // World-scale brush sizing needs the three camera (for the fov) and the
  // orbit distance, neither of which the vendor session knows about.
  const worldScale = new WorldScaleBrush(
    session,
    viewer.camera,
    // Asked on every stroke step and camera move: read the target, no copy.
    () => viewer.camera.position.distanceTo(viewer.orbitTarget()),
    () => {
      const active = session.getMesh();
      if (!active) return 1;
      return Math.max(1e-3, liveWorldBox(active).getBoundingSphere(new Sphere()).radius);
    },
    () => input.brushInHand(),
    () => !!session.getUnits(),
  );
  input.worldScale = worldScale;

  /**
   * The transform gizmo (owner design): unified from the toolbar, one mode
   * from e/r/t, q to leave. It lives in the viewer's scene and writes into
   * the vendor mesh matrix, so persistence and undo see ordinary state.
   */
  let lightSyncTimer = 0;
  const gizmo = new TransformGizmo(session, viewer.camera, canvas, viewer.scene);
  input.transform = gizmo;
  highlightSources = { selecting: () => input.isSelecting(), gizmoActive: () => gizmo.isActive() };
  gizmo.onTransform = (mesh) => {
    const m = new Matrix4().fromArray(mesh.getMatrix());
    if (mesh === session.getMesh()) viewer.setSculptMatrix(m);
    else {
      const extra = extras.get(mesh as never);
      if (extra) viewer.setSculptExtraMatrix(extra.handle, m);
    }
    session.render();
  };
  gizmo.onDragState = (dragging) => {
    // The gizmo and the orbit share a pointer; only one may listen.
    viewer.setOrbitEnabled(!dragging);
  };
  // The rest of the selection moves with the active object (owner
  // request); hidden and locked objects stay put, as the active one would.
  gizmo.getCompanions = () =>
    session.getSelectedMeshes().filter((m) => m.isVisible() && !session.isLocked(m));
  gizmo.onCommit = () => {
    persist.markDirty();
    sliders?.refreshHistory();
  };
  const enterTransform = (mode: GizmoMode): void => {
    if (gizmo.isActive() && mode !== 'all' && gizmo.getMode() === mode) return;
    input.exitSelect();
    input.exitMeasure();
    gizmo.enter(mode, gizmoTarget());
    cursor.hide();
    toolbar.setTransformActive(true);
    sculptPanel?.refreshBrush();
    syncHighlights();
  };
  const exitTransform = (): void => {
    if (!gizmo.isActive()) return;
    gizmo.exit();
    toolbar.setTransformActive(false);
    sculptPanel?.refreshBrush();
    syncHighlights();
  };
  // Which handles the gizmo shows is a workspace preference, kept per browser.
  try {
    const stored = deviceStore.get('bozzetto-gizmo-parts');
    if (stored) gizmo.setParts(JSON.parse(stored) as Partial<GizmoParts>);
  } catch {
    // A blocked or corrupt store: every handle shows.
  }
  // On by default: a brush you can rely on is worth more than one that
  // rescales with the camera, and the screen-pixel behaviour is a tick away.
  // Begun here (not by a field default) so the pinned world radius is
  // converted from the tool's starting pixel size at the entry distance.
  worldScale.begin();
  input.install();
  // The input log, up while Preferences > Diagnostics says so or the page
  // was opened with ?inputdebug=1, and following the setting live.
  const inputDebugForced = forcedByUrl('inputdebug');
  const syncInputDebug = (): void => {
    const on = inputDebugForced || settings.get('inputLog') === 'on';
    if (on && !inputDebug) {
      const log = new InputDebug();
      inputDebug = log;
      // The log wants to know what the shell did with each pointer, not
      // just that one arrived: the two together tell a dropped Pencil event
      // apart from one we received and then discarded.
      input.setVerdictSink(log.verdict);
      // And what the shell believes between events: a stroke still open,
      // the touches it counts as down, how long since the pen last spoke.
      log.watch(input);
    } else if (!on && inputDebug) {
      input.setVerdictSink(null);
      inputDebug.dispose();
      inputDebug = null;
    }
  };
  syncInputDebug();
  const offInputDebug = settings.onChange(syncInputDebug);

  // Fast frames while a stroke or a gizmo drag is under way (and, the
  // viewer sees for itself, while the view moves): Viewer.updateFrameMode.
  // A stroke holds the AO it had; a gizmo drag, like the view moving,
  // draws it on every frame.
  // The stroke's own work goes to the frame meter as the frame's input.
  viewer.fastFrames = true;
  viewer.interactionProbe = () => (input.isStroking() ? 'stroke' : gizmo.isDragging() ? 'move' : null);
  // Anti-aliasing as Preferences says (the viewer's own is 4x MSAA): 'still'
  // smooths a view left still, 'always' keeps MSAA, 'off' neither.
  const applyAntialias = (): void => viewer.setAntialias(settings.get('antialias'));
  applyAntialias();
  const offAntialias = settings.onChange(applyAntialias);
  input.onWork = (ms, eventTime, stepMs) => viewer.noteInput(ms, eventTime, stepMs);
  /**
   * Into Stage mode: what edits is put away and locked, and what was up
   * is noted to come back exactly - Tab's state and
   * which side panel was open, the Select tool or the gizmo and its mode,
   * the mask tint. Nothing here changes the scene; returns the way back.
   */
  const enterStage = (): (() => void) => {
    // Reference is put away with the tools (shell.css; the switch shuts one that stood open, and it comes
    // back with its workspace). Material stays: its Surface section and its picture of the material are
    // Stage's too (0.7.37), its Display section is Render's.
    const was = {
      chrome: chrome.isHidden(),
      select: input.isSelecting(),
      gizmo: gizmo.isActive() ? gizmo.getMode() : null,
      maskTint: viewer.materials.getSculptMaskTint(),
    };
    input.exitSelect();
    input.exitMeasure();
    exitTransform();
    input.stageActive = true;
    stageActive = true;
    setPickedLight('key');
    pickedLamp();
    viewer.lamps.setWanted(true);
    // Stage does no sculpting, so a double-tap sets the focus here, but never on a light's handle, marker or lamp.
    viewer.tapToFocus = true;
    viewer.tapFocusVeto = (x, y) => !!lightHandles?.handleAt(x, y) || !!lightMarkers?.lightAt(x, y) || !!viewer.lamps.hit(x, y, viewer.camera, viewer.captureCanvas.getBoundingClientRect(), viewer.subjectBoundsNow(), lighting);
    offNoted = null;
    cursor.hide();
    syncHighlights();
    document.body.classList.add('stageActive');
    // The mask's darkening is a working aid, not the look; both changes are one rebuild of the colour.
    viewer.materials.batch(() => {
      viewer.materials.setSculptMaskTint(false);
      viewer.materials.setStageActive(true);
    });
    // The Display section is Render's while Stage is up: lent before the panels open, so a Render that opens
    // with the switch builds with it.
    studio.material.setDisplayHosted(true);
    // The panels Stage had open last time (what Sculpt or Paint had is put away, and comes back).
    studio.panels?.go('stage');
    // Reference is out of sight for as long as Stage is up, and so out of reach: silenced, it does not open
    // behind the view when something asks for it by name (a picture pasted or dropped asks for it), which would
    // shut Render or Output on its side with nothing to show for it.
    {
      const ref = studio.reference.panel;
      if (!ref.isCollapsed()) ref.setCollapsed(true);
      ref.setSuspended(true);
    }
    scenePanel?.setStageActive(true);
    window.dispatchEvent(new CustomEvent('bozzetto:stage', { detail: { active: true } }));
    return () => {
      document.body.classList.remove('stageActive');
      scenePanel?.setStageActive(false);
      viewer.materials.batch(() => {
        viewer.materials.setStageActive(false);
        viewer.materials.setSculptMaskTint(was.maskTint);
      });
      // The Display section is the Material panel's again, and Reference answers again, before either may open
      // with its workspace.
      studio.material.setDisplayHosted(false);
      studio.reference.panel.setSuspended(false);
      // The workspace it began in has its own panels back (or the one a key is going to): before the
      // look panels hear Stage end and shut themselves, which would be written down as the person's doing.
      studio.panels?.go(stageLeavesTo ?? (paintOn ? 'paint' : 'sculpt'));
      window.dispatchEvent(new CustomEvent('bozzetto:stage', { detail: { active: false } }));
      input.stageActive = false;
      stageActive = false;
      // The markers go with Stage, now and not at the next frame.
      lightMarkers?.tick();
      viewer.lamps.setWanted(false);
      viewer.tapToFocus = false;
      viewer.tapFocusVeto = null;
      chrome.set(was.chrome);
      if (was.select) input.enterSelect();
      else if (was.gizmo) enterTransform(was.gizmo);
      syncHighlights();
      input.refreshBrushCursor();
    };
  };
  /**
   * Save image: a PNG of the view at twice the window (twice the device's
   * pixel ratio), held to STILL_MAX_SIDE, its smoothing finished, with no
   * interface in it (Viewer.captureStill). Downloaded on the web as
   * `<title>.png`.
   */
  const saveImage = async (): Promise<void> => {
    const status = statusToast('Rendering the image...');
    try {
      const blob = await viewer.captureStill(stillRatio(viewer));
      const name = `${imageName(fileActions.link?.title ?? openedName ?? '')}.png`;
      downloadBlob(blob, name);
      status.done(`Saved ${name}`);
    } catch (err) {
      console.warn('sculpt: image not saved', err);
      status.fail(`Could not save the image: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  const toolbar = new SculptToolbar(input);
  toolbar.onToggleTransform = () => {
    if (gizmo.isActive()) exitTransform();
    else enterTransform('all');
  };
  toolbar.onToggleSelect = () => input.toggleSelect();
  toolbar.onToggleMeasure = () => input.toggleMeasure();
  // Calipers: the tool bar, the Tool panel and the highlights follow the
  // mode; a pinned measurement is something to save with the scene.
  input.onMeasureModeChange = (on) => {
    toolbar.setMeasureActive(on);
    sculptPanel?.refreshBrush();
    syncHighlights();
  };
  session.measure.onPersist = () => persist.markDirty();
  // Cameras: kept with the scene; looking through one (or back) puts the panels and the pictures tied to it right.
  session.cameras.onPersist = () => persist.markDirty();
  // A spot light made or taken out in Stage is a step of the history, as a camera is; an undo tells the panels.
  lighting.history = (undo, redo) => session.getStateManager().pushStateCustom(undo, redo);
  lighting.onSpotsChange = () => announceLightsChanged();
  session.cameras.onUse = () => {
    referenceView.refresh();
    window.dispatchEvent(new CustomEvent('bozzetto:look-restored'));
  };
  {
    // A try to move a locked camera says why, once, and not again for a few seconds.
    let toldAt = -Infinity;
    viewer.onViewBlocked = () => {
      const now = performance.now();
      if (now - toldAt < CAMERA_HINT_GAP_MS) return;
      toldAt = now;
      statusToast('').done('This camera is locked. Tap Working view to look around.');
    };
  }
  // The proportion guide: kept with the scene; Pick head puts the Calipers tool in hand for its two taps.
  session.guide.onPersist = () => persist.markDirty();
  session.guide.onPickChange = (on) => {
    if (on) input.enterMeasure();
    else input.exitMeasure();
  };
  measureOverlay = new MeasureOverlay(viewer, session, input.measureTool, () => input.isMeasuring());
  lightMarkers = new LightMarkers(viewer, { stageActive: () => stageActive, picked: () => pickedLight() });
  lightHandles = new LightHandles(viewer, {
    stageActive: () => stageActive,
    moving: () => input.isMovingLight(),
    picked: () => pickedLight(),
    usable: (id) => lightExists(id) && lightOn(id),
    live: () => {
      // The sliders follow, a few times a second while the light is dragged.
      const now = performance.now();
      if (now - handleSyncAt < HANDLE_SYNC_MS) return;
      handleSyncAt = now;
      window.dispatchEvent(new Event(CONTROLS_REFRESH_EVENT));
    },
    commit: (id, before, after) => {
      // One undo step, put back and kept as a slider change is: the sliders follow and the look is stored.
      const set = (pose: LightPose): void => {
        viewer.lighting.setLightPose(id, pose);
        window.dispatchEvent(new CustomEvent('bozzetto:look-restored'));
        clearTimeout(lookTimer);
        lookTimer = window.setTimeout(() => void storeLook(), 400);
      };
      session.getStateManager().pushStateCustom(
        () => set(before),
        () => set(after),
        false,
      );
      clearTimeout(lookTimer);
      lookTimer = window.setTimeout(() => void storeLook(), 400);
      window.dispatchEvent(new CustomEvent('bozzetto:look-restored'));
      sliders?.refreshHistory();
    },
  });
  chrome.onChange = studio.chromeChanged;
  sliders = new BrushSliders(input, studio.edge, {
    isSolo: () => session.isSolo(),
    canSolo: () => !!session.getMesh(),
    toggle: () => setSolo(!session.isSolo()),
  }, toolbar.edgeEls);
  // How the file actions reach the viewer's look, so .bozz files carry it.
  const lookBridge: LookBridge = {
    // A save is of one view: Stage's turntable stops for it.
    get: () => {
      stage?.setTurning(false);
      return viewer.getLook();
    },
    apply: async (look) => {
      await applyLookSafely(look);
      sculptPanel?.refreshBrush();
      window.dispatchEvent(new CustomEvent('bozzetto:look-restored'));
    },
  };
  /**
   * Brush workspace settings ride every saved scene: how the brushes are
   * set up is part of coming back to work, and a .bozz opened elsewhere
   * should feel like the session that made it.
   */
  const collectSettings = (): SculptSettings => {
    const tables = {
      radius: worldScale.serializeSizes(),
      dynamics: input.dynamics.serialize(),
      spacing: input.serializeSpacing(),
      curves: input.serializeCurves(),
      strength: input.serializeStrength(),
      smooth: input.serializeSmooth(),
      symmetry: session.symmetry.serialize(),
    };
    return {
      worldScale: worldScale.isEnabled(),
      worldRadius: worldScale.isEnabled() ? worldScale.worldRadius() : undefined,
      radius: tables.radius,
      dynamics: tables.dynamics,
      paintColor: paintColorOf(),
      spacing: tables.spacing,
      spacingRev: SPACING_REV,
      curves: tables.curves,
      curvesRev: PROFILE_REV,
      strength: tables.strength,
      strengthRev: STRENGTH_REV,
      rake: input.serializeRake(),
      smooth: tables.smooth,
      smoothRev: SMOOTH_REV,
      symmetry: tables.symmetry,
      // The same settings by tool id, beside the numbered tables an older build reads.
      tools: buildToolTable(tables, (def) => input.serializeOwn(def)),
      toolsRev: TOOLS_REV,
    };
  };
  /**
   * What a scene from before per-brush symmetry sculpted with: its one
   * flag and the active object's mirror plane. Every brush starts from it.
   */
  const legacySymmetry = (scene: SavedScene): BrushSymmetry => {
    const n = scene.meshes[scene.active]?.sym;
    const axis: SymmetryAxis =
      Array.isArray(n) && n.length === 3
        ? Math.abs(n[1]) > Math.abs(n[0]) && Math.abs(n[1]) >= Math.abs(n[2])
          ? 'y'
          : Math.abs(n[2]) > Math.abs(n[0])
            ? 'z'
            : 'x'
        : 'x';
    return { on: scene.symmetry !== false, axis };
  };
  const applySettings = (scene: SavedScene | null): void => {
    const settings = scene?.settings;
    // The tool table over the numbered ones: per tool, the table's values first.
    const read = readToolTable(settings);
    // Symmetry is per brush and always applied: with no settings at all
    // (a fresh scene, or a bare legacy record) the brushes take their
    // defaults, or the legacy scene's one flag and axis.
    session.symmetry.load(read.symmetry, scene ? legacySymmetry(scene) : undefined);
    session.applyBrushSymmetry(input.currentToolIndex());
    if (settings) {
      worldScale.restore(settings.worldScale, settings.worldRadius);
      worldScale.loadSizes(read.radius);
      input.dynamics.load(read.dynamics);
      input.loadSpacing(settings.spacing, settings.spacingRev);
      input.loadSpacing(read.spacing, SPACING_REV);
      // The rake's preset first: it sets the tine profile, which the
      // stored curve then replaces.
      input.loadRake(read.rake);
      // After the rake's preset, which sets the rake's strength too.
      input.loadStrength(settings.strength, settings.strengthRev);
      input.loadStrength(read.strength, STRENGTH_REV);
      input.loadCurves(read.curves, settings.curvesRev);
      input.loadSmooth(read.smooth, settings.smoothRev);
      input.loadOwn(read.own);
      if (settings.paintColor) setPaintColorOn(settings.paintColor);
      input.refreshBrushCursor();
      sculptPanel?.refreshBrush();
    }
    // After the settings, and whatever the tool: the World-scale box has to
    // show the scale the scene came back in, and refreshBrush only re-reads
    // it while a brush is up, not the Select tool or the gizmo.
    sculptPanel?.refreshState();
  };

  // The mount restore: materials were applied when the library loaded (the
  // panels need them first); settings wait until here, where the world
  // scale and dynamics they describe exist to be written into.
  try {
    applySettings(saved);
  } catch (err) {
    // sanitizeScene leaves these nothing to trip on. Were something to,
    // the record must not brick every boot after it: it goes the way of
    // a record that will not build - set aside, a clean start, said so.
    console.warn('sculpt settings failed, starting fresh:', err);
    if (saved && !openedExplicitly) void clearSavedScene();
    bootFailure ??= openedExplicitly ? `Could not open ${what}: the scene is damaged` : LOST;
    saved = null;
    bootLink = null;
    bootUnsent = null;
    opened = null;
    openedExplicitly = false;
    library.reset();
    session.newScene();
    applySettings(null);
  }

  // "Is there work to lose?" - asked before anything replaces the scene.
  // A session restored from the autosave counts: it exists nowhere else.
  // Otherwise it is edits since the last clean point (a save, or an open),
  // compared by the undo stack's TOP ENTRY rather than its index, because a
  // full stack shifts and leaves the index standing.
  // A scene just opened from Projects exists there as it is, and a copy of
  // a template is the template as it is: nothing to lose yet.
  let sceneOnDisk = !saved || !!opened?.from;
  let cleanState: unknown = session.getStateManager().getCurrentState();
  let armatureEditSeq = 0;
  let armatureCleanSeq = 0;
  // The scene's armature lives inside the .bozz scene: what the opened one carries is kept for the preload
  // below. The same project opened again keeps this device's own instead where that one would be lost for
  // it, unasked: it stands on a model no file holds, or the scene was last saved without a word of it
  // (SceneStatus.armatureKept).
  const deviceArmature = reopened && saved?.armature ? await peekArmature() : null;
  const deviceOnly =
    !!deviceArmature &&
    (!!deviceArmature.model || (deviceStatus?.synced === true && !deviceStatus.armatureKept && !(deviceArmature.project && deviceArmature.synced)));
  const bootArmature = saved?.armature && !deviceOnly ? fromSavedArmature(saved.armature, saved.savedAt) : null;
  /**
   * Whether the scene, as last saved or opened, has its armature in that save. A scene opened on purpose
   * brings its own or starts with none; one that is this device's project again may keep an armature the
   * project has not got.
   */
  let sceneSavedArmature = openedExplicitly || objMesh ? !!bootArmature || !reopened : saved?.armatureKept === true;
  const cleanPoint = (): { state: unknown; arm: number } => ({
    state: session.getStateManager().getCurrentState(),
    arm: armatureEditSeq,
  });
  const markSceneClean = (at: unknown = cleanPoint()): void => {
    sceneOnDisk = true;
    if (at && typeof at === 'object' && 'state' in at && 'arm' in at) {
      cleanState = (at as { state: unknown }).state;
      armatureCleanSeq = (at as { arm: number }).arm;
    } else {
      cleanState = at;
      armatureCleanSeq = armatureEditSeq;
    }
    sceneSavedArmature = true;
  };
  const hasWork = (): boolean => !sceneOnDisk || session.getStateManager().getCurrentState() !== cleanState;
  const hasSceneArmature = (): boolean => !!armatureSlot?.record();
  // The reference pictures: on this device only, never part of the scene that
  // is saved to the library or published (reference/board.ts).
  const referenceBoard = studio.reference.board;
  const referencePanel = studio.reference.panel;
  const referenceView = studio.reference.view;
  // A picture can be tied to a camera: it shows in the view only through it, and Match view goes there.
  referenceBoard.bindCameras({
    cameraOf: (id) => session.cameras.cameraOf(id),
    inUse: () => session.cameras.inUse(),
    look: (id) => {
      session.cameras.select(id);
      session.cameras.look(id);
    },
  });
  referencePanel.setCameras({
    list: () => session.cameras.list().map((c) => ({ id: c.id, name: c.name })),
    tied: (ref) => session.cameras.cameraOf(ref),
    tie: (ref, id) => {
      if (id) session.cameras.setReference(id, ref);
      else session.cameras.untie(ref);
    },
    makeFrom: (item) => {
      const c = item.camera;
      if (!c) return;
      const made = session.cameras.makeFrom(
        { position: [...c.position], target: [...c.target], lens: c.focalLength, projection: c.projection ?? 'perspective' },
        true,
        item.id,
      );
      if (made) session.cameras.select(made.id);
    },
    subscribe: (fn) => session.cameras.subscribe(fn),
  });
  session.cameras.subscribe(() => referenceView.refresh());
  // One implementation of File, behind the web menu and the console
  // handle alike.
  const fileActions = new FileActions(session, {
    look: lookBridge,
    decorate: (scene) => {
      library.saveInto(scene);
      scene.settings = collectSettings();
      const arm = armatureSlot?.record() ?? null;
      if (arm && !armatureModel(arm)) scene.armature = toSavedArmature(arm);
    },
    prepare: () => library.beginRestore(),
    abandon: () => library.endRestore(),
    adopt: (scene) => {
      library.loadFrom(scene);
      applySettings(scene);
      session.render();
    },
    hasWork,
    hasArmature: hasSceneArmature,
    armatureAtRisk: () => {
      if (!armatureSlot?.atRisk()) return false;
      if (armatureModel(armatureSlot.record())) return true;
      return !sceneSavedArmature || armatureEditSeq !== armatureCleanSeq;
    },
    armatureModel: () => armatureModel(armatureSlot?.record() ?? null),
    known: () => armatureSlot?.known() ?? Promise.resolve(),
    onSceneReplaced: async (sameProject, armature, savedAt) => {
      // A scene carrying its own armature restores it; otherwise the old scene's armature goes
      // unless it is the same project reopened. One on a model no file holds stays for its own project.
      if (sameProject && armatureModel(armatureSlot?.record() ?? null)) return;
      if (armature) {
        await armatureSlot?.restore(fromSavedArmature(armature, savedAt));
        scenePanel?.refresh();
        modelPanel?.refreshFigure();
        studio.material.refreshSurface();
      } else if (!sameProject) {
        await dropArmature();
      }
    },
    clearAutosave: async () => {
      persist.clearFiled();
      await persist.idle();
      await clearSavedScene();
      // The slot is the opened scene's now, to be written with whatever comes next.
      persist.markDirty(false);
    },
    cleanPoint,
    onSceneClean: markSceneClean,
    // The old scene's view would leave the new sphere off screen or tiny.
    onNewScene: async () => {
      // A new scene starts with a clean library: the old scene's materials go with it, or they
      // carry over and the mannequin (which takes the library's first material) inherits them.
      library.reset();
      frameAll();
      // The empty scene is not written (ScenePersist), so the old record must go or a reload would bring it back.
      if (session.getMeshes().length === 0) {
        await persist.idle();
        await clearSavedScene();
      }
    },
    // The library card wants the same picture the gallery's in-progress
    // card gets, taken at the moment you press Save rather than on the way out.
    captureThumb: () => viewer.captureThumbnail(),
    // From Stage mode, Save to library writes the view and the look as
    // the project's own blocks too (GallerySave.presentationPatch).
    presentation: () => (stage?.isActive() ? presentationPatch(viewer.getLook(), true, session.getUnits()) : null),
    // A new link must reach the autosave record (it rides the same put as
    // the geometry), or a reload would forget where Save to library goes.
    // Neither is an edit: the scene is as it was (SavedScene.synced). A
    // new link is not its project's as saved until a save says so.
    onLinkChange: (link) => {
      persist.unsync();
      persist.markDirty(false);
      // The pictures are kept under the project's id too, so reopening it here brings them back.
      referenceBoard.bindProject(link?.id ?? null);
      referencePanel.setLinked(() => !!link);
      refreshReadout();
    },
    references: () => toFileReferences(referenceBoard),
    adoptReferences: (refs) => {
      if (refs) {
        const got = fromFileReferences(refs);
        referenceBoard.replace(got.items);
      } else {
        void referenceBoard.clear();
      }
    },
    onUnsentChange: () => persist.markDirty(false),
    onNameChange: () => {
      persist.markDirty(false);
      refreshReadout();
    },
    syncPoint: () => persist.editCount(),
    onSynced: (at, armature) => {
      persist.markSynced(at, armature);
      refreshReadout();
    },
    onFiled: (at, armature) => persist.markFiled(at, armature),
  });
  strip.onRename = (name) => fileActions.rename(name);
  // A scene always has a name: the project's, the one it was kept under,
  // the autosave's, or today's study.
  fileActions.adoptName(openedName ?? bootLink?.title ?? saved?.name ?? (saved?.savedAt ? defaultSceneName(new Date(saved.savedAt)) : await newSceneName()));
  fileActions.adoptLink(bootLink);
  // The opened scene's armature is the device's record from here; a scene opened on purpose (template,
  // another project, device copy, imported model) without one starts with none, so an old armature
  // never carries across scenes.
  if (bootArmature) {
    if (mayStore()) await saveArmature(bootArmature);
  } else if ((openedExplicitly || objMesh) && !reopened) {
    await clearArmature();
  }
  // An opened scene replaces the autosave slot: clear the old record, status and snapshot now
  // (before the grace period writes the new scene into it), so the old scene's record, status or
  // thumbnail never outlives the switch.
  if (openedExplicitly) await clearSavedScene();
  // What this device kept for the scene that opened: the autosave's pictures on a reload, a
  // library project's by its id (none when they were added on another device), nothing for a
  // template, an OBJ or anything else that opened as a new scene.
  // The pictures of the old Armature board (the one board of the page now) are added once, whichever way the scene opened.
  if (openedExplicitly || objMesh) {
    void (bootLink ? referenceBoard.restore({ project: bootLink.id }) : referenceBoard.clear()).then(() => referenceBoard.adoptKept('armature'));
  } else {
    void referenceBoard
      .restore({ current: true })
      .then(() => referenceBoard.bindProject(bootLink?.id ?? null))
      .then(() => referenceBoard.adoptKept('armature'));
  }
  fileActions.adoptUnsent(bootUnsent);
  // Where File > Close goes: set once the snapshot is defined, below.
  let leaveForGallery: () => void = () => undefined;
  // --- The Paint workspace --------------------------------------------------------
  // A workspace of this page, as Stage is (see enterStage): the tool bar shows the
  // paint tools, the Layers tab the paint layers, and the Sculpt brushes, the transform
  // gizmo and Negative are put away. Stage can be entered from it and returns to it.
  /** What Sculpt had up when Paint began, put back when it ends. */
  let paintWas: { tool: number; select: boolean; gizmo: GizmoMode | null } | null = null;
  /** The paint tool Paint last had, kept on this device: Paint comes back to it. */
  const PAINT_TOOL_KEY = 'bz.paintToolLast';
  const isPaintTool = (t: number): boolean => t === Enums.Tools.PAINT || (t >= Enums.Tools.PAINT_ERASE && t <= Enums.Tools.PROJECT);
  let paintToolLast: number = Enums.Tools.PAINT;
  try {
    const stored = Number(deviceStore.get(PAINT_TOOL_KEY));
    if (deviceStore.get(PAINT_TOOL_KEY) !== null && Number.isInteger(stored) && isPaintTool(stored)) paintToolLast = stored;
  } catch {
    // A blocked store: Paint begins with the paint brush.
  }
  /** The tool just chosen, if Paint's own: what Paint comes back to. */
  const notePaintTool = (): void => {
    if (!paintOn || stage?.isActive()) return;
    const t = input.currentToolIndex();
    if (!isPaintTool(t) || t === paintToolLast) return;
    paintToolLast = t;
    try {
      deviceStore.set(PAINT_TOOL_KEY, String(t));
    } catch {
      // Only this visit remembers it, then.
    }
  };
  /** The address that reopens Paint: the page's own with `paint=1`, kept while Paint is up. */
  const setPaintAddress = (on: boolean): void => {
    try {
      const url = new URL(window.location.href);
      if (on) url.searchParams.set('paint', '1');
      else url.searchParams.delete('paint');
      window.history.replaceState(window.history.state, '', url);
    } catch {
      // An address that cannot be written is not worth failing the switch.
    }
  };
  const enterPaint = (): boolean => {
    if (paintOn || stage?.isActive()) return false;
    if (input.isStroking() || gizmo.isDragging()) return false;
    paintWas = {
      tool: input.currentToolIndex(),
      select: input.isSelecting(),
      gizmo: gizmo.isActive() ? gizmo.getMode() : null,
    };
    input.exitSelect();
    input.exitMeasure();
    exitTransform();
    paintOn = true;
    input.paintMode = true;
    document.body.classList.add('paint-ws');
    toolbar.setWorkspace(true);
    layersPanel?.setPaint(true);
    // Paint's own panels (the Model tab is not Paint's: it is put away until Sculpt is back) and its own tool.
    studio.panels?.go('paint');
    input.selectBrush(paintToolLast);
    sculptPanel?.refreshBrush();
    window.dispatchEvent(new CustomEvent('bozzetto:sculptmode', { detail: { active: true, mode: 'paint' } }));
    setPaintAddress(true);
    paintPath();
    window.dispatchEvent(new Event(SHELL_LAYOUT_EVENT));
    // The workspace is Paint already; the notice only offers, and never holds the switch.
    suggestStatic();
    return true;
  };
  const askedStatic = new WeakSet<SculptMesh>();
  suggestStatic = (): void => {
    const mesh = session.getMesh();
    if (!paintOn || !mesh || !mesh.isDynamic || askedStatic.has(mesh)) return;
    askedStatic.add(mesh);
    const turnOff = document.createElement('button');
    turnOff.type = 'button';
    turnOff.textContent = 'Turn off';
    turnOff.dataset.role = 'turn-off-dynamic';
    const notice = statusToast('');
    turnOff.addEventListener('click', () => {
      // What the Model panel's switch does: one undo step, the shape and colours stay.
      if (session.getMesh() === mesh && mesh.isDynamic) session.toggleDynamicTopology();
      document.querySelectorAll('.sculpt-toast').forEach((el) => {
        if (el.querySelector('[data-role="turn-off-dynamic"]')) el.remove();
      });
    });
    notice.fail(`Paint layers need dynamic topology off for "${session.getMeshName(mesh)}".`, turnOff, 8000);
  };
  const leavePaint = (): void => {
    if (!paintOn || input.isStroking()) return;
    const was = paintWas;
    paintWas = null;
    input.exitSelect();
    paintOn = false;
    input.paintMode = false;
    document.body.classList.remove('paint-ws');
    toolbar.setWorkspace(false);
    layersPanel?.setPaint(false);
    // The tool Sculpt had (never one of Paint's: they are not Sculpt's to carry back).
    const sculptTool = was && was.tool !== Enums.Tools.PAINT && !(was.tool >= Enums.Tools.PAINT_ERASE) ? was.tool : Enums.Tools.BRUSH;
    input.selectBrush(sculptTool);
    studio.panels?.go('sculpt');
    if (was?.select) input.enterSelect();
    else if (was?.gizmo) enterTransform(was.gizmo);
    sculptPanel?.refreshBrush();
    window.dispatchEvent(new CustomEvent('bozzetto:sculptmode', { detail: { active: true, mode: 'sculpt' } }));
    setPaintAddress(false);
    paintPath();
    window.dispatchEvent(new Event(SHELL_LAYOUT_EVENT));
  };
  const whereNow = (): 'sculpt' | 'paint' | 'stage' => (stage?.isActive() ? 'stage' : paintOn ? 'paint' : 'sculpt');
  /**
   * Stage's way out, to the workspace asked for: the turntable stopped, a clip being
   * saved cancelled, and the panels of the workspace it lands on back (Stage's restore
   * reads `stageLeavesTo`). The shell's switch (Studio.go) asks for it through Stage's
   * `leave`.
   */
  const leaveStage = (to: 'sculpt' | 'paint'): void => {
    if (!stage?.isActive()) return;
    stageLeavesTo = to;
    try {
      stage.leave();
    } finally {
      stageLeavesTo = null;
    }
  };
  // File's rows are the File menu's own (the shell reads them from the workspace in front).
  fileMenu = new FileMenu(fileActions, studio.menus.file, {
    close: () => leaveForGallery(),
    publish: () => publishWindow?.toggle(),
    canPublish: () => !!publishWindow?.isAvailable(),
    hasReferences: () => referenceBoard.list().length > 0,
    keepNow: () => keepNow(),
  });
  fileMenu.onItemsChange = () => studio.refreshMenus();
  // Publish, at the right of the strip. The button stays hidden until the
  // role probe below has found a sign-in.
  publishWindow = new PublishWindow(strip.publishHost);
  // Stage mode has no button of its own: View > Stage mode (ui/Stage).
  const turnCentre = new Vector3();
  /** The middle of the visible scene's box, which the turntable turns about; false with nothing shown. */
  const sceneCentre = (into: Vector3): boolean => {
    const meshes = session.getMeshes().filter((m) => m.isVisible());
    if (meshes.length === 0) return false;
    const box = liveWorldBox(meshes[0]);
    for (let i = 1; i < meshes.length; i++) box.union(liveWorldBox(meshes[i]));
    box.getCenter(into);
    return true;
  };
  /**
   * Save turntable: one turn about the turntable's axis from this view,
   * at its speed, rendered offline (capture/turntable.ts) - the camera
   * only, so nothing reaches the scene or its undo - and handed over as
   * `<title>-turntable.mp4` or `.gif`, downloaded.
   */
  const saveTurntable = async (clip: TurntableRequest): Promise<void> => {
    const centre = new Vector3();
    if (!sceneCentre(centre)) {
      failNotice('Nothing is shown to turn');
      return;
    }
    endPivotOrbit();
    try {
      const blob = await recordTurntable(viewer, { ...clip, centre });
      if (!blob) {
        statusToast('').done('Turntable not saved');
        return;
      }
      const name = `${imageName(fileActions.link?.title ?? openedName ?? '')}-turntable.${clip.format}`;
      downloadBlob(blob, name);
      statusToast('').done(`Saved ${name}`);
    } catch (err) {
      console.warn('sculpt: turntable not saved', err);
      failNotice(`Could not save the turntable: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  stage = new StageMode(
    {
      canEnter: () => !input.isStroking() && !gizmo.isDragging(),
      // A locked camera does not turn: the person is told, as for any try to move it.
      turnBlocked: () => viewer.refuseMove(),
      enter: () => enterStage(),
      pickLight: (id) => selectLight(id, true),
      turn: (deg) => {
        // About the visible scene's vertical axis, as the arrow keys turn
        // about the object's: never the stroke pivot.
        if (!sceneCentre(turnCentre)) return;
        // A drag's settling tail would read the turn as its own and add it again.
        endPivotOrbit();
        viewer.orbitAzimuthAbout(turnCentre, deg);
      },
      saveImage: () => saveImage(),
      saveTurntable: (clip) => saveTurntable(clip),
    },
    container,
  );
  scenePanel = new ScenePanel(
    session,
    library,
    {
      get: () => viewer.getFloorOffset(),
      set: (cm) => viewer.setFloorOffset(cm),
    },
    {
      mode: () => viewer.getMaterial(),
      matcapName: () => viewer.materials.matcaps()[viewer.materials.getMaterialState().matcapIndex]?.label ?? '',
      useLit: () => viewer.setMaterial('lit'),
    },
  );
  // Rename, eye and padlock bypass the undo stack: sync the display side
  // (visibility, the stats corner name) and let the autosave know directly.
  scenePanel.onBrowse = () => studio.library.open('materials', 'bozzetto');
  // Light rigs under Create (owner call): browse the library's rigs, or save the current one under a name.
  scenePanel.onBrowseRigs = () => studio.library.open('lighting');
  scenePanel.onSaveRig = () => {
    void askText({ title: 'Save the current light rig as:', yes: 'Save', value: 'My rig' }).then((name) => {
      if (name === null) return;
      viewer.saveRig(name);
    });
  };
  scenePanel.onSceneEdit = () => {
    reconcile();
    if (gizmo.isActive()) gizmo.attach(gizmoTarget());
    persist.markDirty();
    session.render();
    refreshReadout();
  };
  scenePanel.onSolo = (on) => setSolo(on);
  // Stage's Scene tab: the lights, picked by the one function the keys 1 to 5 use.
  scenePanel.bindBackground(viewer);
  scenePanel.bindEnvironment(viewer);
  scenePanel.bindLights({ lighting: () => lighting, pick: (id) => void stage?.pickLight(id) });
  // The Model panel's Merge (under Remesh) is the Edit menu's, and greys
  // out with it until two objects are selected.
  scenePanel.onRefresh = () => {
    modelPanel?.setMergeEnabled(!!scenePanel?.canMerge());
    modelPanel?.refreshGuide();
  };
  sculptPanel = new SculptPanel(session, input, viewer);
  // The Asset library's Tools tab reads the tool bar (the tool in hand, the dock), and the Tool panel's heading opens it.
  studio.library.register(
    'tools',
    new ToolsView({
      workspace: () => toolbar.workspace(),
      inHand: () => toolbar.inHand(),
      pick: (id) => toolbar.pick(id),
      canUse: () => studio.now() !== 'stage',
      lift: (e, id, tile, menu) => toolbar.liftFromLibrary(e, id, tile, menu),
      swallowing: () => toolbar.swallowing,
      onState: (fn) => toolbar.onState(fn),
    }),
  );
  // The Models tab adds what the Create choices add.
  studio.library.register(
    'models',
    new ModelsView({
      sceneRows: () => scenePanel?.sceneRows() ?? [],
      selectRow: (id) => scenePanel?.selectRow(id),
      addPrimitive: (kind) => scenePanel?.createPrimitive(kind),
      addBaseMesh: async (id) => (await scenePanel?.addBaseMesh(id)) ?? false,
      setArmature: (id) => scenePanel?.onArmature?.(id),
    }),
  );
  // The Materials tab's Scene list: this scene's materials, assigned as the Scene panel's select assigns them.
  studio.materialsTab.setScene({
    list: () => library.list().map((m) => ({ id: m.id, name: m.name, albedo: m.albedo, roughness: m.roughness, metalness: m.metalness, clearcoat: m.clearcoat, clearcoatRoughness: m.clearcoatRoughness, subsurface: m.subsurface, subsurfaceColor: m.subsurfaceColor })),
    addPreset: (p) => {
      const same = library
        .list()
        .find(
          (m) =>
            m.name === p.name &&
            m.albedo.toLowerCase() === p.albedo &&
            Math.abs(m.roughness - p.roughness) < 1e-6 &&
            Math.abs(m.metalness - p.metalness) < 1e-6 &&
            Math.abs((m.clearcoat ?? 0) - (p.clearcoat ?? 0)) < 1e-6 &&
            Math.abs((m.subsurface ?? 0) - (p.subsurface ?? 0)) < 1e-6,
        );
      let id = same?.id;
      if (!id) {
        id = library.create(p.name).id;
        library.update(id, { albedo: p.albedo, roughness: p.roughness, metalness: p.metalness, clearcoat: p.clearcoat, subsurface: p.subsurface });
      }
      const mesh = session.getMesh();
      if (!mesh) return false;
      library.assign(mesh, id);
      if (viewer.getMaterial() === 'matcap') viewer.setMaterial('lit');
      session.render();
      scenePanel?.refresh();
      return true;
    },
    active: () => {
      const mesh = session.getMesh();
      return mesh ? library.materialFor(mesh).id : null;
    },
    assign: (id) => {
      const mesh = session.getMesh();
      if (!mesh) return;
      library.assign(mesh, id);
      if (viewer.getMaterial() === 'matcap') viewer.setMaterial('lit');
      session.render();
      scenePanel?.refresh();
    },
  });
  sculptPanel.setLibraryButton(() => studio.library.open('tools'));
  sculptPanel.onGizmoParts = (parts) => {
    try {
      deviceStore.set('bozzetto-gizmo-parts', JSON.stringify(parts));
    } catch {
      // Not worth failing the tick over.
    }
  };
  referencePanel.setLinked(() => !!fileActions.link);
  // Arrange stands in the edge column just under Solo, which the rail has built by now.
  studio.reference.arrange.mount(studio.edge.el);
  // Project paints the pictures in the view onto the model (bridge/projectSource.ts).
  {
    const source = projectSource(referenceView);
    (session.getSculptManager().getTool(Enums.Tools.PROJECT) as unknown as { source: ProjectSource | null }).source = source;
    projectPrefetch = () => source.prefetch();
  }
  modelPanel = new ModelPanel(session, viewer);
  layersPanel = new LayersPanel(session);
  // A layer edit (a stroke recorded, a weight, an undo) redraws the list and goes to the autosave.
  session.layers.onChange = () => {
    layersPanel?.refresh();
    persist.markDirty();
  };
  layersPanel.onEdit = () => {
    session.render();
    refreshReadout();
  };
  // A stroke the active layer cannot take (hidden, or at 0%) says why.
  // Paint layers: the same panel and the same autosave.
  session.paint.onChange = () => {
    layersPanel?.refresh();
    refreshReadout();
    persist.markDirty();
  };
  session.paint.onFirstUse = (mesh) => library.markPainted(mesh);
  input.onPaintRefused = (why) => failNotice(why);
  session.layers.onRefuse = (_mesh, why) => {
    failNotice(why.kind === 'group' ? 'Pick a layer to work on.' : `The layer "${why.name}" is hidden or at 0%. Show the layer to sculpt on it.`);
  };
  // Lighting, Camera and Render are Stage's tabs: built here, shown only while in Stage (shell.css). Render
  // starts with the Material panel's Display section, lent to it for as long as Stage is up.
  const lookPanels = new LookPanels(viewer, {
    owner: 'sculpt',
    side: 'left',
    tabs: ['lighting', 'camera', 'render'],
    sides: { lighting: 'right', render: 'right' },
    lightTitle: 'Light',
    hideRig: true,
    rigLibrary: true,
    onBrowseRigs: () => studio.library.open('lighting'),
    oneLight: true,
    displayControls: () => (studio.material.displayHosted ? studio.material.displayRoot : null),
    displayClose: () => studio.material.closeDisplayPopovers(),
  });
  // Output, Stage's own tab at the right after Render: the saves StageMode builds.
  const outputPanel = new StageOutputPanel(stage.outputEl);
  modelPanel.onGroupColors = (on) => setGroupColors(on);
  // Symmetry decides whether a measurement can be mirrored: the Measure list follows the switch.
  {
    const prevSymmetry = session.onSymmetryChange;
    session.onSymmetryChange = (on) => {
      prevSymmetry?.(on);
      modelPanel?.refreshMeasures();
    };
  }
  modelPanel.onGroupFromMask = () => groupFromMask();
  modelPanel.onMerge = () => scenePanel?.mergeSelected();
  // A quad remesh holds its object while it runs: drawn as locked, the
  // gizmo let go of it, and the outliner and the panels refreshed.
  modelPanel.onQuadBusy = () => {
    reconcile();
    if (gizmo.isActive()) gizmo.attach(gizmoTarget());
    scenePanel?.refresh();
  };
  modelPanel.setMergeEnabled(scenePanel.canMerge());
  // Which panel was open on each side last time, open again; kept from here on.
  // Sculpt, Paint and Stage each keep their own; the page opens in Sculpt.
  studio.beginPanels('sculpt');
  // New, Open, a restore and Set scale can each move the scene between
  // real units and the old scale: the floor, the panels' units and the
  // Set scale offer follow.
  session.onUnitsChange = () => {
    holdFloor();
    scenePanel?.refreshUnits();
    modelPanel?.refreshUnits();
    sculptPanel?.refreshBrush();
    scaleBanner?.refresh();
    modelPanel?.refreshMeasures();
    // The Render panel's GTAO Radius is in centimetres on real units and a
    // share of the subject without: it is built again on the scale it has now.
    window.dispatchEvent(new CustomEvent('bozzetto:look-restored'));
  };

  /**
   * Set scale (owner decision): put a scene from before real units on
   * them. One factor for everything - `target`'s height becomes `cm` - so
   * the scene keeps its proportions, about the origin, then lifted so its
   * lowest point is on the floor. Each object's scale is then folded into
   * its vertices (owner decision: the channel box reads Scale 1 and real
   * centimetres). The brushes' world sizes scale with it, a focus lock
   * lets go, and the view frames the result. The undo history starts
   * over: its states hold matrices and vertices on the old scale, which
   * an undo would put back over the new one.
   */
  const setScale = (target: SculptMesh, cm: number): void => {
    const meshes = session.getMeshes();
    const height = exactWorldBox(target);
    const f = cm / (height.max.y - height.min.y);
    if (!(f > 0) || !Number.isFinite(f)) return;
    let lowest = Infinity;
    for (const m of meshes) lowest = Math.min(lowest, exactWorldBox(m).min.y);
    // The floor the scene stands on: 0 plus the look's offset.
    const lift = viewer.getFloorOffset() - f * lowest;
    const by = mat4.fromTranslation(mat4.create(), [0, lift, 0]);
    mat4.scale(by, by, [f, f, f]);
    for (const m of meshes) {
      const matrix = m.getMatrix() as unknown as mat4;
      mat4.multiply(matrix, by, matrix);
      session.bakeMeshScale(m);
    }
    worldScale.scaleWorld(f);
    session.clearHistory();
    session.setUnits(UNITS);
    // The matrices changed under every display mesh.
    session.onActiveMeshChange?.();
    viewer.setDoF({ focus: viewer.getDoFState().focus });
    const all = new Box3();
    for (const m of meshes) if (m.isVisible()) all.union(liveWorldBox(m));
    if (!all.isEmpty()) viewer.frameBounds(all);
    persist.markDirty();
    void storeLook();
    statusToast('').done(`Set to scale: "${session.getMeshName(target)}" is ${formatLength(cm)} tall`);
  };
  const scaleBanner = new ScaleBanner(sceneSubjects(session), {
    apply: (mesh, cm) => setScale(mesh, cm),
    dismissed: () => {
      session.dismissScale();
      // Kept with the scene, so the offer does not come back on reopening.
      persist.markDirty(false);
    },
  });
  // The Calipers ask for the scale when a scene has none: both panels open Set scale.
  if (sculptPanel) sculptPanel.onSetScale = () => scaleBanner.offer();
  if (modelPanel) modelPanel.onSetScale = () => scaleBanner.offer();
  // Both callbacks are single-slot and already claimed (the toolbar owns
  // onToolChange, the rail owns onBrushChange), so the palette chains onto
  // each rather than replacing it.
  {
    const prevToolChange = input.onToolChange;
    input.onToolChange = () => {
      prevToolChange?.();
      sculptPanel?.refreshBrush();
      notePaintTool();
      // Project reads the pictures in the view: have them ready before the first press.
      if (input.currentToolIndex() === Enums.Tools.PROJECT) projectPrefetch?.();
    };
    input.onPaintColorChange = () => sculptPanel?.refreshBrush();
    const prevBrushChange = input.onBrushChange;
    input.onBrushChange = () => {
      prevBrushChange?.();
      sculptPanel?.refreshBrushValues();
    };
  }

  // Gallery publishing (WS5): built for everyone, revealed only when the
  // admin probe confirms a Cloudflare Access session - with accounts on,
  // any sign-in, publishing to My projects. Guests keep the device-local
  // outputs (autosave, scene file, OBJ) - nothing uploads.
  // From Stage mode a publish is of the presented view: the turntable
  // stops first, so the look and the picture are of one camera, and the
  // look goes with its grade (GallerySave.presentationPatch).
  const publishAlbedo = (mesh: SculptMesh): [number, number, number] => (viewer.materials.getColourSource() === 'paint' ? [1, 1, 1] : library.albedoLinear(mesh));
  const galleryHooks = {
    thumbnail: () => viewer.captureThumbnail(),
    look: () => {
      stage?.setTurning(false);
      return viewer.getLook();
    },
    presented: () => stage?.isActive() ?? false,
    units: () => session.getUnits(),
    // Albedo and paint bake the product, Albedo only as Plain colour always did (the look then says so);
    // Paint only bakes the paint alone.
    albedoOf: (mesh: SculptMesh): [number, number, number] => publishAlbedo(mesh),
  };
  /** Who the page is for, by the latest probe; null before its first answer. */
  let role: Role | null = null;
  /** Whether the site has accounts, by the latest probe. */
  let accountsHere = false;
  /**
   * Whether the Publish chip shows: once the probe has said "signed in" in
   * this session - or "signed in, and the session has since expired",
   * which is still the owner's device, and the form offers Sign in again.
   * A later "guest" does not take it back.
   */
  let signedIn = false;
  // One answer for everything that follows the role: the form, the File
  // menu and the Publish chip. The form's "re-check sign-in" runs the same
  // probe, so an admin whose Access session had lapsed at boot gets the
  // publish button (and Save to library's upload) when they sign in.
  const probeRole = async (): Promise<Role> => {
    const answer = await checkSignIn();
    const found = roleOf(answer);
    role = found;
    accountsHere = answer.accounts === true;
    // A suspended account publishes nothing: there is nowhere for it to go.
    if (found !== 'guest' && found !== 'suspended') signedIn = true;
    modelForm.setRole(found, accountsHere);
    fileMenu?.setRole(found, answer.suspended ? suspensionText(answer.suspended.reason) : '', accountsHere);
    publishWindow?.setAvailable(signedIn);
    return found;
  };
  const modelForm = galleryForm({
    buttonLabel: 'Publish model',
    onSave: (target, progress) => saveModelToGallery(session, galleryHooks, target, progress),
    recheck: probeRole,
  });
  publishWindow.publishSlot.appendChild(modelForm.root);
  void probeRole();
  // A save that found the sign-in expired, or one that went through after
  // it had: the probe says which, for the form and the menu alike.
  if (fileMenu) fileMenu.onSignInChange = () => probeRole();
  // A guest on the web cannot reach the form's re-check: it lives in the
  // Publish window, whose chip they do not have. Signing in happens
  // elsewhere (the gallery's Log in, /admin/ in another tab or app), and
  // the page is back in front afterwards, so that is when it asks again -
  // and so does an owner whose sign-in had expired.
  const onReturn = (): void => {
    const signedInNow = role === 'owner' || role === 'moderator' || role === 'member';
    if (document.visibilityState === 'visible' && !signedInNow) void probeRole();
  };
  document.addEventListener('visibilitychange', onReturn);

  /**
   * Keep the look with the session, so leaving sculpt mode and coming back
   * does not reset the lighting, AO, material and camera to the mount
   * defaults. The whole look is re-read wholesale rather than tracked
   * control by control: a change anywhere in a panel schedules a write, and
   * the moments we are certainly leaving (hide, gallery, unmount) force one,
   * which also catches the hotkeys that never fire an input event.
   */
  const storeLook = (): Promise<void> => saveSculptLook(viewer.getLook());
  let lookTimer = 0;
  const scheduleLookStore = (): void => {
    clearTimeout(lookTimer);
    clearTimeout(lightSyncTimer);
    lookTimer = window.setTimeout(() => void storeLook(), 400);
  };
  const onLookInput = (e: Event): void => {
    if (!(e.target as HTMLElement | null)?.closest?.('.panel')) return;
    scheduleLookStore();
  };
  const onLookHide = (e: Event): void => {
    if (e.type === 'pagehide' || document.visibilityState === 'hidden') void storeLook();
  };
  document.addEventListener('input', onLookInput, true);
  document.addEventListener('change', onLookInput, true);
  document.addEventListener('visibilitychange', onLookHide);
  window.addEventListener('pagehide', onLookHide);

  // Autosave from here on.
  const persist = new ScenePersist(session);
  persist.hasArmature = hasSceneArmature;
  // Autosave giving up must be visible: it used to disable itself on the
  // first storage hiccup with only a console line, and sculpting carried on
  // for hours saving nothing into a scene the user believed was safe. Said
  // on screen to everyone - a guest has no Publish window to read it in -
  // and kept in the window too.
  persist.onStopped = (reason) => {
    publishWindow?.showAutosaveStopped(reason);
    statusToast('Autosave stopped').fail(
      reason === 'quota'
        ? 'Autosave stopped: this device is out of storage. Save a file (File menu) to keep this work.'
        : 'Autosave stopped: this browser refused to store the scene. Save a file (File menu) to keep this work.',
    );
  };
  persist.decorate = (scene) => {
    library.saveInto(scene);
    scene.settings = collectSettings();
    // The project link rides the same put as the geometry, so the record
    // can never pair one scene with another's project (SavedScene.project).
    // So does the unsent copy a failed save left (SavedScene.unsent).
    if (fileActions.link) scene.project = { ...fileActions.link };
    if (fileActions.unsentCopy) scene.unsent = fileActions.unsentCopy;
    scene.name = fileActions.sceneName;
  };
  syncedNow = () => persist.isSynced();
  keepNow = async () => {
    if (!mayStore()) return false;
    persist.markDirty(false);
    await persist.flush();
    return true;
  };
  persist.install();
  if (bootLink && bootSynced) persist.adoptSynced(sceneSavedArmature);
  if (saved?.filed === true) persist.adoptFiled(sceneSavedArmature);
  // A scene opened from a library card or from Projects replaces the one in
  // the autosave: write it, with its link, as soon as the grace allows, so
  // a reload before the first stroke comes back to it and not to whatever
  // the slot held before. Not an edit: it is the scene as opened.
  if (openedExplicitly) persist.markDirty(false);
  // Materials and workspace settings ride the scene record, but nothing
  // about them is an EDIT, so they never marked the autosave dirty: create
  // a material, reload, and it was gone unless a stroke happened to follow.
  // Every mutation source reports in.
  const noteWorkspace = (): void => persist.markDirty();
  library.onChange = () => {
    syncAlbedos();
    scenePanel?.refresh();
    syncPanelMaterial();
    noteWorkspace();
  };
  worldScale.onChange = noteWorkspace;
  input.onBrushSettingsChange = noteWorkspace;
  // The autosave coming back on its own says nothing (owner, 2026-11-18): it
  // is the work in progress, and File > New sculpt is the way to a clean
  // start. Nor does a scene opened from a library card or from Projects,
  // which is what was asked for. The one notice left is for a project that
  // opened from this device's copy because Projects could not be reached,
  // which says so, and why, with nothing to press.
  let toast: HTMLDivElement | null = null;
  if (saved && opened?.from === 'device') toast = bootToast(openedLabel(opened));
  // Asked for a project and got neither it nor a device copy, or for a
  // template that could not be had: say why, rather than leave the
  // autosaved scene looking like the answer.
  if (opened && !opened.scene) {
    const noun = opened.kind === 'template' ? 'template' : 'project';
    statusToast(`Opening the ${noun}...`).fail(`Could not open that ${noun}: ${opened.error}`);
  }
  // A scene or a record that would not build (above): said, not just dropped.
  if (bootFailure) statusToast('Opening...').fail(bootFailure);

  // Console/debug handle, mirroring window.__bozzetto:
  //   __sculpt.session.getMesh().getNbVertices(), __sculpt.sync.stats, etc.
  // The imported OBJ (above) is the new scene: written to the autosave
  // as soon as the grace allows, and framed.
  if (objMesh) {
    persist.markDirty();
    viewer.frameBounds(liveWorldBox(objMesh as unknown as SculptMesh));
  }
  const handle = {
    viewer,
    session,
    sync,
    input,
    persist,
    cursor,
    chrome,
    scenePanel,
    publishWindow,
    fileMenu,
    studio, // the page's shell: strip, menus, edge column, details, workspaces
    // Armature, loaded on first use (armature/workspace.ts), what the page gives it, and the figure's state.
    get armature() {
      return armatureSlot;
    },
    get armatureHost() {
      return armatureHost;
    },
    figure: { settings: () => figureSettings, made: () => figureMade() },
    editMenu: studio.menus.edit,
    viewMenu: studio.menus.view,
    helpMenu: studio.menus.help,
    fileActions,
    reference: { board: referenceBoard, view: referenceView, panel: referencePanel },
    sculptPanel,
    modelPanel,
    materialPanel,
    tablet: Tablet,
    library,
    gizmo, // transform modes, for the console and the tests
    lightHandles: () => lightHandles, // Stage's light handles, for the tests
    lightMarkers: () => lightMarkers, // Stage's light markers, for the tests
    stage, // Stage mode, its turntable and Save image
    /** The table of tools and the bars' order, for the console and the tests. */
    tools: { registry: TOOLS, bars: toolBars, sanitizeOrder },
    /** The Paint workspace, for the console and the tests. */
    paintWorkspace: { enter: () => enterPaint(), leave: () => leavePaint(), isOn: () => paintOn },
    blend: blendModule, // the blend arithmetic, for the tests
    scaleBanner, // Set scale, for a scene from before real units
    worldScale, // the brushes' world sizes
    /** The vertex colours a publish writes (the albedo times the paint, as seen), for the tests. */
    publishColours: () => mergeSceneArrays(session, true, (m) => publishAlbedo(m))?.colors ?? null,
    /** An object's exact world box, as plain arrays (the units suite measures with it). */
    worldBox: (mesh: SculptMesh) => {
      const b = exactWorldBox(mesh);
      return { min: b.min.toArray(), max: b.max.toArray() };
    },
    setScale: (mesh: SculptMesh, cm: number) => setScale(mesh, cm),
    // File pipeline, callable from the console/tests without the menu.
    file: {
      pack: async () => (await fileActions.pack()).arrayBuffer(),
      open: async (bytes: ArrayBuffer) => {
        await fileActions.replaceWith(bytes);
      },
      /** Unpack without applying, for tests that inspect a record. */
      unpack: (bytes: ArrayBuffer) => fileActions.unpack(bytes),
      /** Pack a record as a .bozz, for tests that write one by hand (an older scale, say). */
      packRecord: async (scene: SavedScene) => (await packScene(scene)).arrayBuffer(),
      toOBJ: () => fileActions.objText(),
    },
  };
  (window as unknown as { __sculpt?: object }).__sculpt = handle;

  // Leaving for the gallery: remember what the work looked like, so the
  // landing page can offer it back as a card. The autosave already keeps the
  // geometry; this is only the picture and the counts that go with it.
  const snapshot = async (): Promise<void> => {
    try {
      const meshes = session.getMeshes();
      // A truly empty scene is not autosaved (ScenePersist.flush): the card keeps
      // the picture of the scene the record still holds.
      if (!meshes.length && !hasSceneArmature()) return;
      await saveSculptSnapshot({
        thumb: await viewer.captureThumbnail(),
        savedAt: Date.now(),
        objects: meshes.length,
        tris: meshes.reduce((n, m) => n + m.getNbTriangles(), 0),
      });
    } catch {
      // Never block leaving the page over a thumbnail.
    }
  };
  // File > Close, which the "← Gallery" chip used to be.
  leaveForGallery = (): void => {
    // The flush is what makes the card honest: the picture and the geometry
    // behind it must describe the same moment.
    void Promise.all([snapshot(), persist.flush(), storeLook()]).finally(() => {
      // The site's root, whatever the address says (main.ts addGalleryLink).
      window.location.href = originOf().href;
    });
  };
  // Signing in again and reloading onto an update leave the page and come
  // back to it (the shell's guard, ui/leaving, asks the workspace in front): the scene goes as
  // it goes to the gallery, written and pictured first, and the autosave brings it back, link
  // and unsent copy included. A scene the store does not hold as it stands is said before the
  // page goes.
  const flushForLeaving = async (): Promise<boolean> => {
    await Promise.all([snapshot(), storeLook()]);
    return persist.settle();
  };

  // --- Armature, the first workspace of the path ----------------------------------------
  // Loaded when it is first entered (armature/workspace.ts), so Sculpt starts as it did. The scene
  // has an armature from then on: its posed mannequin is drawn in every workspace until a figure
  // has been made from it, listed in the Scene tab, and takes no strokes.
  /** The resolution the two Remesh to a figure controls share (the Armature tab's and the Model tab's). */
  const figureSettings = { resolution: 120 };
  /** The figure last made, and the step of this scene's history that made it. */
  let figureMesh: SculptMesh | null = null;
  let figureStep: unknown = null;
  /** The device's record says a figure was made from the armature (read at the page's start, kept up to date below). */
  let figureKept = false;
  /**
   * Whether a figure made from the mannequin stands in the scene: its step is still in the history
   * (undoing it brings the mannequin back, redoing it takes it away again) or, once the step has
   * fallen off the end of a long history, while the object is in the scene.
   */
  const figureMade = (): boolean => {
    // After a reload no step is left in the history: the record's mark stands while a "Figure" does.
    if (!figureMesh) return figureKept && session.getMeshes().some((m) => session.getMeshName(m) === 'Figure');
    const history = session.getStateManager() as unknown as { _undos: unknown[]; _curUndoIndex: number };
    const at = history._undos.indexOf(figureStep);
    if (at !== -1) return at <= history._curUndoIndex;
    return session.getMeshes().includes(figureMesh);
  };
  /** The nearest paint the page can give a long job before it begins: its notice has been drawn. */
  const nextPaint = (): Promise<void> => new Promise((ok) => requestAnimationFrame(() => window.setTimeout(ok, 0)));
  /**
   * Remesh to a figure: the posed mannequin, baked to world triangles, voxelised at the resolution
   * into one object named "Figure" in one undo step (a scene with nothing done to it makes way for
   * it, as it did when a figure was sent over). Priced first: a grid this device cannot spare is
   * refused with the reason, and nothing changes. Nothing is stored for it but the scene.
   */
  const remeshFigure = async (resolution: number): Promise<boolean> => {
    const bake = armatureSlot?.bake();
    if (!bake) return false;
    if (input.isStroking() || gizmo.isDragging()) return false;
    try {
      checkRemesh(boxOfPositions(bake.positions), Math.round(resolution));
    } catch (err) {
      if (!(err instanceof RemeshTooLarge)) throw err;
      statusToast('Remeshing...').fail(err.message);
      return false;
    }
    const status = statusToast('Making the figure...');
    await nextPaint();
    const t0 = performance.now();
    // A scene with nothing in it yet becomes the figure's, on real units whatever it was; one with work keeps its own scale.
    const untouched = !fileActions.hasWork();
    if (untouched) session.setUnits(UNITS);
    const floor = session.getUnits() ? (viewer.floorHeight() ?? 0) : null;
    const positions = handoffPositions({ positions: bake.positions, units: UNITS, floor: viewer.floorHeight() ?? 0 }, floor);
    let added: ReturnType<SculptSession['addVoxelised']>;
    try {
      added = session.addVoxelised('Figure', positions, bake.indices, resolution, untouched ? [...session.getMeshes()] : []);
    } catch (err) {
      if (!(err instanceof RemeshTooLarge)) throw err;
      status.fail(err.message);
      return false;
    }
    figureMesh = added as unknown as SculptMesh;
    // The figure has the mannequin's material: one the scene already has by those values, or a new one.
    const own = armatureSlot?.surface();
    if (own) {
      const same = library.list().find((m) => m.albedo.toLowerCase() === own.albedo.toLowerCase() && Math.abs(m.roughness - own.roughness) < 1e-6 && Math.abs(m.metalness - own.metalness) < 1e-6);
      const mat = same ?? library.create('Mannequin');
      if (!same) library.update(mat.id, own);
      library.assign(figureMesh, mat.id);
      session.render();
    }
    figureStep = session.getStateManager().getCurrentState();
    persist.markDirty();
    figureWas = true;
    armatureSlot?.figureChanged();
    markFigure(true);
    const ms = performance.now() - t0;
    perfLog.record('figure remesh', ms, `resolution ${Math.round(resolution)}`);
    status.done(`Figure made (${(ms / 1000).toFixed(1)} s)`);
    return true;
  };
  /** The page's side of Armature (armature/host.ts). */
  const armatureHost: ArmatureHost = {
    viewer,
    studio,
    address: {
      project: armatureAddress && isProjectId(query.get('project')) ? query.get('project') : null,
      template: armatureAddress && isProjectId(query.get('template')) ? query.get('template') : null,
      scope: armatureAddress && query.get('scope') === 'admin' ? 'admin' : undefined,
      sentHere,
    },
    applyLook: (look) => applyLookSafely(look),
    remesh: remeshFigure,
    mannequinSurface: () => {
      const { albedo, roughness, metalness } = library.list()[0];
      return { albedo, roughness, metalness };
    },
    changed: () => {
      scenePanel?.refresh();
      studio.material.refreshSurface();
    },
    edited: () => {
      armatureEditSeq++;
      persist.markDirty();
      refreshReadout();
    },
    figureMade,
    figure: figureSettings,
    proportionGuide: { get: () => session.guide.on, toggle: () => session.guide.setOn(!session.guide.on) },
    leaveForGallery: () => leaveForGallery(),
  };
  /** Which workspace the address names: a reload opens the page on the one it was in. */
  const setWorkspaceAddress = (armatureOn: boolean): void => {
    try {
      const url = new URL(window.location.href);
      if (armatureOn) {
        url.searchParams.set('armature', '1');
        url.searchParams.delete('sculpt');
        url.searchParams.delete('paint');
      } else if (url.searchParams.get('armature') === '1') {
        url.searchParams.delete('armature');
        url.searchParams.set('sculpt', '1');
      }
      window.history.replaceState(window.history.state, '', url);
    } catch {
      // An address that cannot be written is not worth failing the switch.
    }
  };
  /**
   * Sculpt put away for Armature, and back: its tools, its ring and its highlights, its pointer
   * and its keys (the workspace keys excepted); the Paint workspace is left first, as a way
   * through Sculpt would.
   */
  const holdForArmature = (on: boolean): void => {
    if (on) {
      if (paintOn) leavePaint();
      input.exitSelect();
      input.exitMeasure();
      exitTransform();
      input.held = true;
      cursor.hide();
      document.body.classList.add('armature-ws');
      // The Colour choice is an object's; the Surface section is the mannequin's own.
      inArmatureWorkspace = true;
      studio.material.setSurfaceShown(false);
      studio.material.refreshSurface();
      scenePanel?.refresh();
      syncHighlights();
      setWorkspaceAddress(true);
    } else {
      input.held = false;
      document.body.classList.remove('armature-ws');
      inArmatureWorkspace = false;
      studio.material.setSurfaceShown(true);
      studio.material.refreshSurface();
      scenePanel?.refresh();
      input.refreshBrushCursor();
      setWorkspaceAddress(false);
    }
    window.dispatchEvent(new Event(SHELL_LAYOUT_EVENT));
  };
  session.onHistoryStep = syncFigure;
  armatureSlot = armatureWorkspace({
    host: armatureHost,
    hold: (on) => holdForArmature(on),
    figured: (on) => {
      figureMarked = null; // another record
      figureKept = on;
      figureWas = on;
    },
    changed: () => {
      scenePanel?.refresh();
      modelPanel?.refreshFigure();
      studio.material.refreshSurface();
    },
  });
  if (bootArmature) armatureSlot.seed(bootArmature);
  /** The mannequin stands in the scene: Armature is loaded and no figure has been made from it. */
  const mannequinStands = (): boolean => !!armatureSlot?.present() && !figureMade();
  // The proportion guide stands beside the active object, or the mannequin: in Armature, with its row selected,
  // or alone in the scene (shown, outside Armature).
  const guideMannequin = (): boolean =>
    !!armatureSlot &&
    mannequinStands() &&
    (inArmatureWorkspace || armatureSlot.mannequin() !== null) &&
    (inArmatureWorkspace || armatureSelected || session.getMeshes().length === 0);
  {
    const ids = new WeakMap<object, number>();
    let seq = 0;
    let kept: { mesh: SculptMesh; key: string } | null = null;
    session.guide.subject = () => {
      if (guideMannequin()) {
        const s = armatureSlot!.guideSubject();
        return s ? { mannequin: true, key: `m:${s.key}`, box: s.box } : null;
      }
      const mesh = session.getMesh();
      if (!mesh || !mesh.isVisible()) return null;
      let id = ids.get(mesh);
      if (id === undefined) ids.set(mesh, (id = ++seq));
      // A stroke is not read: its box is taken once it has ended.
      let key = kept && kept.mesh === mesh && session._action !== Enums.Action.NOTHING ? kept.key : '';
      if (!key) {
        const m = mesh.getMatrix();
        const b = mesh.computeWorldBound();
        key = `o:${id}:${Array.from(m, (v) => v.toFixed(3)).join()}:${Array.from(b, (v) => v.toFixed(3)).join()}`;
        kept = { mesh, key };
      }
      return {
        mannequin: false,
        key,
        box: () => {
          const b = exactWorldBox(mesh);
          return { min: b.min.toArray() as [number, number, number], max: b.max.toArray() as [number, number, number] };
        },
      };
    };
    modelPanel!.guideSubject = { mannequin: guideMannequin, headHeight: () => armatureSlot?.headHeight() ?? null };
  }
  // The calipers on the mannequin: their ends are in its parts' frames, and a press of the tool can land on it.
  session.measure.frames = () => (armatureSlot?.present() ? (figureMade() ? 'gone' : armatureSlot.frames()) : null);
  {
    const ray = new Raycaster();
    const ndc = new Vector2();
    input.measureTool.mannequin = {
      hit: (x, y) => {
        if (!mannequinStands() || !armatureSlot) return null;
        const r = canvas.getBoundingClientRect();
        ndc.set(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1);
        viewer.camera.updateMatrixWorld();
        ray.setFromCamera(ndc, viewer.camera);
        const h = armatureSlot.partHit(ray);
        return h ? { world: h.world, local: h.local, distance: h.distance, tie: { bone: h.bone, rig: h.rig } } : null;
      },
      eyeAt: () => [viewer.camera.position.x, viewer.camera.position.y, viewer.camera.position.z],
    };
  }
  // The Create choices' armature tiles: that mannequin becomes the scene's armature, in its rest
  // pose, and the page goes to Armature (loading it first if need be). One armature a scene for
  // now, so a posed one is replaced only once the person has said so.
  scenePanel!.onArmature = (id) => {
    void (async () => {
      const slot = armatureSlot;
      if (!slot) return;
      if (slot.mount()?.altered() && mannequinStands()) {
        const yes = await askWindow({
          title: 'Replace the armature?',
          text: 'Its pose and proportions will be lost.',
          yes: 'Replace',
          danger: true,
        });
        if (!yes) return;
      }
      // Chosen again: a figure made from the old mannequin no longer keeps this one away.
      if (figureKept || figureMesh) {
        figureKept = false;
        figureMesh = null;
        markFigure(false);
      }
      studio.go('armature');
      await slot.ready();
      await slot.mount()?.choose(id);
      syncFigure();
      scenePanel?.refresh();
    })();
  };
  // The first object of an empty scene is brought into view.
  scenePanel!.onCreatedFirst = () => frameModel();
  scenePanel!.armaturePending = () => !!armatureSlot?.pending();
  scenePanel!.armatureRow = () =>
    mannequinStands() && armatureSlot
      ? { name: armatureSlot.label(), shown: inArmatureWorkspace || armatureSlot.shown(), selected: armatureSelected }
      : null;
  scenePanel!.armatureActions = {
    toggle: () => armatureSlot?.setShown(!armatureSlot.shown()),
    remove: () => deleteArmature(),
    select: () => {
      session.measure.select(null);
      session.cameras.select(null);
      armatureSelected = true;
      scenePanel?.refresh();
      studio.material.refreshSurface();
    },
    deselect: () => {
      if (!armatureSelected) return;
      armatureSelected = false;
      scenePanel?.refresh();
      studio.material.refreshSurface();
    },
  };
  // The Material tab's Surface section is the mannequin's in Armature, with no object selected, and after a tap on its row.
  studio.material.setSubject(() => {
    const slot = armatureSlot;
    if (!slot || !mannequinStands() || !(inArmatureWorkspace || !session.getMesh() || armatureSelected)) return null;
    return {
      name: 'Armature',
      values: () => slot.surface() ?? { albedo: '#ffffff', roughness: 0.5, metalness: 0 },
      set: (patch) => slot.setSurface(patch),
    };
  });
  modelPanel!.figure = { settings: figureSettings, shown: () => !!armatureSlot?.present(), remesh: (res) => void remeshFigure(res) };
  // A press that lands on the posed mannequin is not a stroke: it asks, once a visit, whether to
  // remesh it into a figure, and the press goes to the view as it does off the model.
  {
    const ray = new Raycaster();
    const ndc = new Vector2();
    const eye = new Vector3();
    let asked = false;
    input.strokeGate = (e) => {
      const mannequin = armatureSlot?.mannequin();
      if (!mannequin) return false;
      const r = canvas.getBoundingClientRect();
      ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(ndc, viewer.camera);
      const hit = ray.intersectObject(mannequin, false)[0];
      if (!hit) return false;
      // An object of the scene in front of it takes the stroke.
      const picking = session.getPicking();
      if (picking.intersectionMouseMeshes()) {
        const p = picking.getIntersectionPoint();
        if (eye.set(p[0], p[1], p[2]).distanceTo(ray.ray.origin) <= hit.distance) return false;
      }
      if (!asked) {
        asked = true;
        // Asked once the press has ended: the window over the view would take the release, and the
        // press would never be let go of.
        let shown = false;
        const ask = (): void => {
          if (shown) return;
          shown = true;
          void askWindow({
          title: 'Remesh "Figure" to sculpt it?',
          text: 'Sculpting needs a surface of its own. The armature keeps its pose, and you can make another figure from it later.',
          yes: 'Remesh',
          }).then((yes) => {
            if (yes) void remeshFigure(figureSettings.resolution);
          });
        };
        window.addEventListener('pointerup', () => window.setTimeout(ask, 0), { once: true });
        window.addEventListener('pointercancel', () => window.setTimeout(ask, 0), { once: true });
      }
      return true;
    };
  }
  // Sculpt, Paint and Stage are the page's three workspaces; the shell does the switching,
  // the menus (the View menu's panel list is the workspace's own), the path and the readout.
  for (const ws of sculptWorkspaces({
    studio,
    viewer,
    session,
    input,
    gizmo,
    stage: stage!,
    scenePanel: scenePanel!,
    modelPanel: modelPanel!,
    layersPanel: layersPanel!,
    sculptPanel: sculptPanel!,
    fileMenu: fileMenu!,
    publishWindow: publishWindow!,
    readout: {
      projectName: () => fileActions.sceneName || openedName,
      hasWork: () => fileActions.hasWork(),
      state: () => sceneStateWord({ linked: !!fileActions.link, synced: syncedNow() }),
      frame: () => {
        if (!stageActive) return null;
        // The pixels Save image writes: the window at its still ratio, as the buffer is cut.
        const { w, h } = viewer.viewportSize();
        const ratio = stillRatio(viewer);
        return { w: Math.floor(w * ratio), h: Math.floor(h * ratio) };
      },
      lens: () => (stageActive ? (viewer.isOrthographic() ? 'orthographic' : viewer.getFocalLength()) : null),
    },
    isPaint: () => paintOn,
    frameModel,
    frameAll,
    setGroupColors,
    enterPaint: () => void enterPaint(),
    leavePaint: () => leavePaint(),
    leaveStage,
    armature: armatureSlot,
    flush: flushForLeaving,
    hideInterface: () => chrome.set(true),
  })) {
    studio.register(ws);
  }
  // The controller says when it moved by itself (a test's call, an address): the shell follows.
  paintPath = () => studio.follow(whereNow());
  refreshReadout = () => studio.repaint();
  stage!.onChange = paintPath;
  studio.start('sculpt');
  // The empty scene: the sphere that stood for the display is gone. For a restored 0-mesh scene
  // (e.g. an armature-only scene) keep its cameras, guide, measures and units; for a fresh empty
  // scene reset everything and open the Scene panel on Create.
  if (bootEmpty) {
    if (saved) {
      session.clearMeshes();
    } else {
      session.newScene();
      scenePanel?.setCollapsed(false);
    }
  }
  // /?sculpt=1&paint=1 reopens in Paint, as the address Paint keeps while it is up.
  if (new URLSearchParams(window.location.search).get('paint') === '1') studio.go('paint');
  // The hotkey guide (H) swaps to the sculpt table while the mode is active.
  window.dispatchEvent(new CustomEvent('bozzetto:sculptmode', { detail: { active: true } }));

  // /?armature=1 opens the page on Armature: the code is fetched now and the page waits for it, so
  // the first frame the person sees is Armature's.
  if (armatureAddress) {
    if (bootArmature) handArmature(bootArmature);
    studio.go('armature');
    await armatureSlot.ready();
  } else {
    // A scene that has an armature shows its mannequin from the start: loaded once the first frame
    // is on screen, so the sculpt appears as fast as it does without one.
    const slot = armatureSlot;
    requestAnimationFrame(() => window.setTimeout(() => void slot.preload(bootArmature).catch(() => {}), 0));
  }

  return () => {
    // Before the viewer's own look is put back below, or the session's would
    // be recorded as whatever the viewer had before sculpt started.
    clearTimeout(lookTimer);
    window.removeEventListener('bozzetto:look-reset', onLookReset);
    void storeLook();
    document.removeEventListener('input', onLookInput, true);
    document.removeEventListener('change', onLookInput, true);
    document.removeEventListener('visibilitychange', onLookHide);
    document.removeEventListener('visibilitychange', onReturn);
    window.removeEventListener('pagehide', onLookHide);
    delete (window as unknown as { __sculpt?: object }).__sculpt;
    perfLog.triangles = null; // the session is going; the log keeps its entries
    window.dispatchEvent(new CustomEvent('bozzetto:sculptmode', { detail: { active: false } }));
    toast?.remove();
    // Out of Stage first, so everything it put away comes back to be disposed.
    stage?.dispose();
    stage = null;
    studio.materialsTab.setScene(null);
    session.onLevelChange = null;
    levelToast.dispose();
    studio.dispose();
    gizmo.dispose();
    // Solo belongs to this visit, not to the scene: every object gets its
    // own eye back before the last autosave lets go.
    session.setSolo(false);
    persist.dispose();
    sculptPanel?.dispose();
    modelPanel?.dispose();
    layersPanel?.dispose();
    session.layers.onChange = null;
    session.layers.onRefuse = null;
    session.paint.onChange = null;
    session.paint.onFirstUse = null;
    input.paintMode = false;
    document.body.classList.remove('paint-ws');
    lookPanels.dispose();
    outputPanel.dispose();
    window.removeEventListener(LIGHT_PICK_EVENT, pickedLamp);
    window.removeEventListener(LIGHTS_CHANGED_EVENT, followLights);
    lighting.history = null;
    lighting.onSpotsChange = null;
    scenePanel?.dispose();
    scaleBanner.dispose();
    publishWindow?.dispose();
    fileMenu?.dispose();
    for (const [, e] of extras) {
      viewer.removeSculptExtra(e.handle);
      e.sync.dispose();
    }
    extras.clear();
    // The eye may have hidden the active object; the viewer's display mesh
    // outlives sculpt mode and must come back visible for playback.
    viewer.setSculptVisible(true);
    offInputDebug();
    inputDebug?.dispose();
    inputDebug = null;
    sizeObserver.disconnect();
    // The toggle is the viewer's and outlives Sculpt: let go of it, with the
    // interface showing.
    chrome.onChange = null;
    chrome.set(false);
    sliders?.dispose();
    toolbar.dispose();
    input.dispose();
    cursor.dispose();
    session.onActiveMeshChange = null;
    session.onSelectionChange = null;
    // The group colours go with the mode; the viewer's subject has none.
    session.groups.onChange = null;
    viewer.materials.setSculptGroupColors(false);
    GeometrySync.decor = null;
    input.exitSelect();
    input.exitMeasure();
    measureOverlay?.dispose();
    measureOverlay = null;
    lightMarkers?.dispose();
    lightMarkers = null;
    lightHandles?.dispose();
    lightHandles = null;
    session.measure.onPersist = null;
    session.cameras.onPersist = null;
    session.cameras.onUse = null;
    session.cameras.host = null;
    viewer.onViewBlocked = null;
    viewer.setViewLocked(false);
    session.guide.onPersist = null;
    session.guide.onPickChange = null;
    session.guide.subject = null;
    input.onMeasureModeChange = null;
    viewer.tapToFocus = true;
    viewer.onTick = null;
    viewer.onPostControls = null;
    viewer.setZoomFocus(null);
    viewer.fastFrames = false;
    viewer.interactionProbe = null;
    offAntialias();
    viewer.setAntialias('always');
    viewer.materials.onAlbedoChange = null;
    viewer.materials.onPbrChange = null;
    viewer.materials.onSurfaceChange = null;
    viewer.materials.setSculptVertexColor(false);
    viewer.materials.setSculptVertexPBR(false);
    lighting.setRigFollow(null);
    lighting.applyState(savedLights);
    lighting.setShadowsMaster(savedShadowsMaster);
    viewer.setGround(savedGround);
    // The floor goes back to what the project under the mode asks for.
    session.onUnitsChange = null;
    viewer.setFloorOffset(savedFloorOffset);
    viewer.lockFloor(viewer.manifestFloor());
    viewer.environment.setRotation(lighting.getRigRotation());
    viewer.scene.environment = savedEnv;
    viewer.setSculptShading(false);
    viewer.setAO(savedAO);
    viewer.materials.applyMaterialState(savedMaterial);
    viewer.setDoF(savedDof);
    viewer.onDofChange?.();
    viewer.exitSculpt();
    sync.dispose();
    session.dispose();
  };
}

/** Transient "Subdiv 2/4" pill; repeated steps reuse it and reset the fade. */
function makeLevelToast(): { show(at: number, total: number): void; dispose(): void } {
  const el = document.createElement('div');
  el.className = 'sculpt-leveltoast';
  document.body.appendChild(el);
  let timer = 0;
  return {
    show(at, total) {
      el.textContent = `Subdiv ${at}/${total}`;
      el.classList.add('is-visible');
      clearTimeout(timer);
      timer = window.setTimeout(() => el.classList.remove('is-visible'), 1200);
    },
    dispose() {
      clearTimeout(timer);
      el.remove();
    },
  };
}

/** What a ?project= or ?template= open came back with. */
interface ProjectOpen {
  /** A project opened as itself, or a template opened as a copy of it. */
  kind: 'project' | 'template';
  scene: SavedScene | null;
  /** The project the scene belongs to: a template's copy belongs to none. */
  link: SceneLink | null;
  /** What it is called, for the question and the notices; null when nothing opened. */
  title: string | null;
  /** 'server' when fetched, 'device' for this device's copy, null for neither. */
  from: 'server' | 'device' | null;
  error?: string;
}

/**
 * /?sculpt=1&project=<id>: the scene project's file, fetched through the
 * media route with the session - with accounts on, the account's own
 * (My projects), or with `scope` 'admin' the owner tools' (Edit in Sculpt
 * from Projects) - and, when it is the reader's own, kept as this device's
 * copy of the project. When it cannot be had - offline, signed out,
 * deleted - the copy kept under the project's id by the last save or open
 * opens instead.
 */
async function openProjectAtBoot(id: string, asked?: 'admin'): Promise<ProjectOpen> {
  const lib = await import('./bridge/SceneLibrary');
  try {
    const { fetchSceneProject } = await import('./bridge/SceneProjects');
    const { bytes, project, owner, scope } = await fetchSceneProject(id, asked);
    const scene = await unpackScene(bytes);
    // The owner's copy follows the server, so offline opens the latest. A
    // guest opening a public scene gets no copy: nothing lands in their
    // storage that they did not put there. Best effort, and not awaited:
    // the open must not wait on a write.
    if (owner) {
      void lib
        .cacheProjectScene(project.id, {
          name: project.title,
          bytes,
          objects: project.scene?.objects ?? scene.meshes.length,
          tris: project.scene?.tris ?? 0,
          scope,
        })
        .catch(() => undefined);
    }
    const link = { id: project.id, title: project.title, ...(scope ? { scope } : {}) };
    return { kind: 'project', scene, link, title: project.title, from: 'server' };
  } catch (err) {
    console.warn('sculpt: could not open project', id, err);
    const error = openError(err);
    const entry = await lib.getLibraryEntry(id);
    const scene = entry ? await lib.loadFromLibrary(id) : null;
    if (entry && scene) {
      const scope = entry.scope ?? asked;
      const link = { id, title: entry.name, ...(scope ? { scope } : {}) };
      return { kind: 'project', scene, link, title: entry.name, from: 'device', error };
    }
    return { kind: 'project', scene: null, link: null, title: null, from: null, error };
  }
}

/**
 * /?sculpt=1&template=<id>: a copy of a template's scene, from the public
 * manifest and the file it names, read and checked as any scene file is
 * (unpackScene). It belongs to no project, so it opens with no link and
 * leaves nothing on the device's shelf; the autosave keeps it as it keeps
 * any work in progress. There is no device copy of a template to fall
 * back on, so one that cannot be had opens nothing, and says why.
 */
async function openTemplateAtBoot(id: string): Promise<ProjectOpen> {
  try {
    const { fetchTemplateScene } = await import('./bridge/SceneProjects');
    const { bytes, project } = await fetchTemplateScene(id);
    const scene = await unpackScene(bytes);
    return { kind: 'template', scene, link: null, title: project.title, from: 'server' };
  } catch (err) {
    console.warn('sculpt: could not open template', id, err);
    return { kind: 'template', scene: null, link: null, title: null, from: null, error: openError(err) };
  }
}

/** Why an open failed, said after a colon, mid-sentence, where the error's own words start a notice. */
function openError(err: unknown): string {
  if (err instanceof AuthExpiredError) return 'your sign-in has expired';
  return err instanceof Error ? err.message : String(err);
}

/** The boot notice's words: a project's device copy, and why it stood in. */
function openedLabel(opened: ProjectOpen | null): string {
  // The reason, not a guess at it: offline, signed out and deleted all
  // land here, and each wants a different next step.
  return `Opened this device's copy of "${opened?.link?.title}": ${opened?.error}`;
}

/** The boot notice: a line of text, up for ten seconds once it can be seen. */
function bootToast(text: string): HTMLDivElement {
  const toast = document.createElement('div');
  toast.className = 'sculpt-toast';
  const label = document.createElement('span');
  label.textContent = text;
  toast.append(label);
  document.body.appendChild(toast);
  // Ten seconds of being SEEN, not ten seconds from mount: the boot
  // overlay is still up when this is built, and on a slow device (or a
  // big restored scene) it could cover most of the toast's life.
  const arm = (): void => {
    window.setTimeout(() => toast.remove(), 10000);
  };
  if (!document.getElementById('overlay')) {
    arm();
  } else {
    const watch = new MutationObserver(() => {
      if (document.getElementById('overlay')) return;
      watch.disconnect();
      arm();
    });
    watch.observe(document.documentElement, { childList: true, subtree: true });
  }
  return toast;
}

/**
 * A handoff's triangles in the receiving scene's units (owner decision:
 * the figure keeps its feet on the floor). On real units (`floor` is that
 * scene's floor height) they are in centimetres, lifted by the difference
 * between the floors, so what stood on Armature's floor stands on this
 * one. A handoff says its own units: 'cm' now, 'm' from when a unit was a
 * metre (times 100), and none from before real units, at 50 units a metre
 * (2 cm a unit). In a scene from before real units (`floor` null) they go
 * on that scene's old scale, 50 units a metre, as a figure always arrived
 * there.
 */
function handoffPositions(h: { positions: Float32Array; units?: UnitsMarker; floor?: number }, floor: number | null): Float32Array {
  const toCm = h.units === 'cm' ? 1 : h.units === 'm' ? CM_PER_M : CM_PER_M / LEGACY_ARMATURE_SCALE;
  const k = floor === null ? toCm / (CM_PER_M / LEGACY_ARMATURE_SCALE) : toCm;
  const lift = floor === null ? 0 : floor - (h.floor ?? 0) * toCm;
  if (k === 1 && lift === 0) return h.positions;
  const out = new Float32Array(h.positions.length);
  for (let i = 0; i < out.length; i += 3) {
    out[i] = h.positions[i] * k;
    out[i + 1] = h.positions[i + 1] * k + lift;
    out[i + 2] = h.positions[i + 2] * k;
  }
  return out;
}

/**
 * World-space box of an object's every live vertex through its matrix:
 * exact, where liveWorldBox's octree bound may run a little loose after
 * strokes. For a one-off measurement (Set scale), not for a frame.
 */
function exactWorldBox(mesh: SculptMesh): Box3 {
  const v = mesh.getVertices();
  const m = mesh.getMatrix();
  const box = new Box3();
  const p = new Vector3();
  for (let i = 0, n = mesh.getNbVertices() * 3; i < n; i += 3) {
    const x = v[i];
    const y = v[i + 1];
    const z = v[i + 2];
    box.expandByPoint(
      p.set(
        m[0] * x + m[4] * y + m[8] * z + m[12],
        m[1] * x + m[5] * y + m[9] * z + m[13],
        m[2] * x + m[6] * y + m[10] * z + m[14],
      ),
    );
  }
  return box;
}

/** World-space box of the live vertex region (over-allocated tail excluded). */
/**
 * The world box of what shows of an object: with poly groups hidden, only
 * the visible faces' corners at the level on screen (Frame and Frame all
 * look at what can be seen); otherwise the live bound.
 */
function visibleWorldBox(mesh: SculptMesh, hiddenFaces: Uint8Array | null): Box3 {
  if (!hiddenFaces) return liveWorldBox(mesh);
  const fAr = mesh.getFaces();
  const vAr = mesh.getVertices();
  const nFaces = mesh.getNbFaces();
  const seen = new Uint8Array(mesh.getNbVertices());
  const box = new Box3();
  const p = new Vector3();
  const m = new Matrix4().fromArray(mesh.getMatrix() as unknown as number[]);
  for (let f = 0; f < nFaces; f++) {
    if (hiddenFaces[f]) continue;
    for (let c = 0; c < 4; c++) {
      const v = fAr[f * 4 + c];
      if (c === 3 && v === 4294967295) continue; // a triangle's empty fourth corner
      if (seen[v]) continue;
      seen[v] = 1;
      p.set(vAr[v * 3], vAr[v * 3 + 1], vAr[v * 3 + 2]).applyMatrix4(m);
      box.expandByPoint(p);
    }
  }
  return box.isEmpty() ? liveWorldBox(mesh) : box;
}

function liveWorldBox(mesh: SculptMesh): Box3 {
  // The bound the vendor already maintains, not a fresh scan of every
  // vertex: the octree keeps a local AABB that strokes grow, and
  // computeWorldBound transforms it by the mesh matrix. This is called
  // three to six times per pointer event by the world-scale brush unit
  // (the size slider, a hold-b drag, the bracket keys) and once per
  // turntable tick, where an O(vertices) scan cost about a millisecond a
  // call on a subdivided sphere. The octree bound is LOOSE - it grows with
  // the geometry at once but only tightens on a full octree rebuild -
  // which is the right trade for a brush unit and a framing box.
  const b = mesh.computeWorldBound(); // the mesh's own scratch array
  return new Box3(new Vector3(b[0], b[1], b[2]), new Vector3(b[3], b[4], b[5]));
}
