/**
 * What replacing the work in progress on this device would lose: the questions before a new scene,
 * a template's copy, another project or an imported model ask on this and nothing else.
 *
 * The device keeps two records of work in progress, the scene (the autosave) and the scene's
 * armature, and either is safe to replace when it exists somewhere else exactly as it stands:
 *
 *   scene     a Save to library went up, or the project was opened, and nothing has been edited since
 *             (SceneStatus.synced), with no failed save's copy waiting to go up (SceneStatus.unsent)
 *   armature  the same for it (ArmatureFile.project and .synced)
 *
 * A scene written to a .bozz file (File > Save file) with nothing edited since counts as safe too
 * (SceneStatus.filed). "Unsaved" is what is left: edits made since the last save to the library or to
 * a file, and an armature no Save to library holds as it stands.
 */

/** The scene's autosave is its project's as saved: the project's own card opens the same work. */
export async function sceneSafe(store: typeof import('../sculpt/bridge/ScenePersist')): Promise<boolean> {
  const status = await store.loadSceneStatus();
  if (!status) return false;
  // Written to a file, with nothing edited since: it exists off the browser too.
  if (status.filed) return true;
  return status.synced && !!status.project && !status.unsent;
}

export interface Risk {
  /** The scene in progress has work no project holds. */
  scene: boolean;
  /** The scene's armature has work no project holds. */
  armature: boolean;
}

/**
 * Read both records. `keepsArmature`: the scene about to open is the one on the device already (the
 * same project), so its armature stays and is not at risk.
 */
export async function workAtRisk(keepsArmature = false): Promise<Risk> {
  const store = await import('../sculpt/bridge/ScenePersist');
  const kept = await import('../armature/persist');
  const hasScene = await store.hasSavedScene().catch(() => false);
  const safeScene = hasScene && (await sceneSafe(store).catch(() => false));
  const scene = hasScene && !safeScene;
  // When the scene carrying the armature is saved as it stands (safeScene), its armature
  // was saved inside the .bozz scene too and is not at risk.
  const armature = !keepsArmature && !safeScene && (await kept.armatureSafe().catch(() => null)) === false;
  return { scene, armature };
}

/**
 * The question's words for what is at risk, or null when nothing is. A card in the gallery says "Your
 * work in progress"; a page that was sent here (an address, the import) says where it is kept.
 */
export function replaceText(risk: Risk, card = false): string | null {
  if (risk.scene) return card ? 'Your work in progress will be replaced.' : 'The work in progress on this device will be replaced.';
  if (risk.armature) return 'The armature in progress on this device will be replaced.';
  return null;
}
