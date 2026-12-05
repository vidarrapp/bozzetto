# Task: Present mode, lights and panels (Vidar's request, 2026-12-04)

You are working in a worktree of the bozzetto repo (branch `present-panels`, base `origin/main` = db89369).
Read `AGENTS.md` first and follow it (ASCII only, no em dashes, open questions in `docs/HANDOFF.md`).
This is a TypeScript web app (Vite, three.js). The repo's code comments are dense and intentional; keep that voice in new comments.

## Background you need

"Present" exists in two places, both must change:

1. **Sculpt's Present** (a workspace of the Sculpt page): `src/sculpt/mode.ts` (`enterPresent`), `src/sculpt/ui/Present.ts` (`PresentMode`), `src/sculpt/workspaces.ts` (workspace registration, `panelsOf`), `src/sculpt/ui/ScenePanel.ts` (`setPresenting`, `bindBackground`), and the shared look panels `src/ui/lookPanels.ts` built in mode.ts with `{ owner: 'sculpt', side: 'left', tabs: ['lighting','camera','render'], rigLibrary: true, oneLight: true, outputSections: () => present?.outputEl ?? null }`.
2. **The frame project's Present** (a page): `src/present/workspace.ts` + `src/present/SceneLightsPanel.ts` + `src/present/OutputPanel.ts`, mounting the viewer with `look: { owner: 'viewer', side: 'left', tabs: ['lighting','camera','render'], rigLibrary: true, oneLight: true, outputSections: ... }`.

The **public viewer** (`src/viewer/viewerFrame.ts`: `look: { owner: 'viewer', side: 'right', tabs: ['lighting'], rigLibrary: false }`, no `oneLight`) must NOT change behaviour: it keeps the Environment light section in its Lighting tab, Shadows in the Lighting tab's Lights section, and the Material panel's Display section. The `oneLight` flag in `LookPanelsOptions` identifies "a Present" (both Present variants pass it).

Light pick state lives in `src/ui/presentLights.ts` (`pickedLight`, `setPickedLight`, `LIGHT_PICK_EVENT`, `LIGHTS_CHANGED_EVENT`).

## Change 1 — the light markers stay, and a tap on a light picks it (Sculpt's Present)

Bug: in Present, when a light is picked (keys 1-5, a Scene row, a lamp tap), `LightMarkers` (`src/sculpt/ui/LightMarkers.ts`) draws one marker per enabled light (picked orange, others quiet grey) but only for 1.5 s (`MARKERS_AFTER_PICK_MS`, `flash()`), then clears them, so it looks as if only the picked light exists.

Fix:
- The markers are shown **for as long as Present is up** (`hooks.presenting()`), not transiently. Drop the `shownUntil`/timer/`flash()` behaviour (keep the `flash()` method as a no-op if callers/tests use it, or remove it cleanly everywhere; `mode.ts` `selectLight` calls `lightMarkers?.flash()`).
- A press on **any** drawn marker of an **unpicked** light picks that light (like a spot lamp press does: `mode.ts` `lampAt` hook -> `selectLight(hit, false)`). The picked light's own marker keeps its current behaviour (drag turns it, via `LightHandles.press` -> `handlePress` hook, which must keep winning).
  - Add `lightAt(x, y): AnyLightId | null` to `LightMarkers`: nearest enabled light's marker (using the same clamped screen positions `draw()` uses) within a finger's reach (~22-28 px, match the existing reach constants' style).
  - Add an input hook next to `lampAt` in `src/sculpt/bridge/InputShell.ts` (interface `Hooks` around line 115, called in `presentPress` around line 1873): a press that hits an unpicked light's marker picks it and consumes the press (no orbit). Wire it in `mode.ts` alongside `lampAt:` (~line 1454): pick the light (with the status line, `selectLight(id, true)`), return true.
  - The press order in `presentPress` stays: `handlePress` (the picked light's handle drag) first, then the new marker-pick, then `lampAt` (spot lamp), then fingers/orbit.
  - `viewer.tapFocusVeto` in `enterPresent` (mode.ts ~line 1612) must also veto a press on a light marker, so tapping a marker never double-fires tap-to-focus.
- Update the LightMarkers doc comment, the help text that describes the markers ("for a moment after one is picked" etc., `src/help/content/panels.ts` and `src/help/content/modes.ts`), and any test that asserts the 1.5 s fade-out.

## Change 2 — Lighting panel: the picked light's properties; Rotate rig in Rig; out with Environment and Shadows (Present only)

In `src/ui/lookPanels.ts` (`LightingPanel`), when `opts.oneLight` (a Present):
- The panel is a **light properties panel for the picked light only** (already the case via `pickedSection`; keep and make sure it always shows, headed by the light's name, updated on `LIGHT_PICK_EVENT`). Do not list all lights here: the Scene panels already list all lights with their eyes.
- **Move the "Rotate rig" row from the Lights section into the Rig section** (both Presents and the public viewer: it is the rig's rotation; applies to all variants).
- **Do not build the "Environment light" section** (HDRI select, Intensity, Rotation) in a Present (it moves to the Scene panel, see Change 3). The public viewer keeps it where it is.
- **Do not build the "Shadows" master checkbox** in a Present (it moves to the Render panel, see Change 4). The public viewer keeps it in the Lights section.
- The public viewer's Lighting panel otherwise keeps its current sections (Rig, Lights with Shadows + Rotate rig moved to Rig, Environment light).

## Change 3 — Environment light section to the Scene panel (Present only)

Extract the "Environment light" section (HDRI select, Intensity, Rotation, the "rows hidden under None" logic, and its sync with the viewer's environment and the Asset library's HDRIs tab) out of `LightingPanel.buildEnvironment` into a reusable component, modelled on `BackgroundGroundHost` (`src/ui/backgroundGround.ts`): e.g. `src/ui/environmentLight.ts` with an `EnvironmentLightHost` class (`el`, `setShown(on)`, `rebuild()`, `dispose()`, a lazy `() => Viewer | null` accessor like BackgroundGroundHost has, sync on `CONTROLS_REFRESH_EVENT` and `bozzetto:look-restored`).

Then:
- `LightingPanel` (public viewer variant) uses the host for its Environment light section.
- Sculpt's Present Scene panel (`src/sculpt/ui/ScenePanel.ts`): show the section while presenting (a `bindEnvironment` next to the existing `bindBackground`, `setShown(this.presenting)`; wire it in `mode.ts` wherever `bindBackground` is called).
- The frame Present Scene panel (`src/present/SceneLightsPanel.ts`): show the section always (the panel exists only in Present).

## Change 4 — Display section and the Shadows master to the Render panel (Present only); Material slimmed in Present

In a Present, the **Display section** (mode, matcap, colour, cavity where offered, smooth shading, wireframe — built by `MaterialControls` in `src/ui/Panel.ts`, heading "Display") moves from the Material panel into the **Render panel**, at the top of it (where the Output sections used to sit). The **Shadows master checkbox** (from the Lighting panel, Change 2) goes into the Render panel too, at the top of the Display section (the View menu's "Shadows" toggle and shift+s keep working as they do).

Mechanics:
- Add a `displayControls?: () => HTMLElement | null` option to `LookPanelsOptions`; `RenderPanel.build` appends it first, when provided.
- Sculpt's Present: the Material panel is the studio's shared `MaterialPanel` (used by Sculpt and Paint workspaces too). Move its Display section's DOM element into the Render panel while presenting and back on leaving: expose the `MaterialControls` root from `MaterialPanel` (e.g. `displayRoot` getter) plus a `setDisplayHosted(hosted)` that hides the section in the Material panel body while it is hosted (the panel body is then empty). Pass `displayControls: () => materialPanel.displayHosted ? null : materialPanel.displayRoot`-style logic that hands the element to Render while hosted. On enter/leave of Present (mode.ts) toggle the hosted flag and dispatch `CONTROLS_REFRESH_EVENT` / rebuild so an open Render panel picks the element up. While hosting, the Material panel has nothing left in Present: remove `['material', 'Material']` from `panelsOf('present')` in `src/sculpt/workspaces.ts` and make sure an open Material panel is closed when Present is entered (check how `studio.panels?.go('present')` / `WorkspacePanels` handles panels that are not in the workspace's list; close it explicitly if needed).
- Frame Present: `src/present/workspace.ts` currently builds `new MaterialPanel(view, { sculpting: false, preview: true })` per view. Keep the Material panel with its **preview sphere only** (add a way for `MaterialPanel` to be built without the Display section, e.g. `display?: boolean` option, default true) and build a separate `MaterialControls(viewer, { sculpting: false, heading: 'Display' })` instance per view, passing its root through the new `displayControls` option (dispose it with the view).
- The public viewer is untouched (Material keeps its Display section, no Render panel there).

## Change 5 — restore the Output panel in both Presents

The Save image / turntable (Reel) sections currently sit at the top of the Render panel (`LookPanelsOptions.outputSections`, `OutputSections` in `src/present/OutputPanel.ts`, `PresentMode.outputEl` in `src/sculpt/ui/Present.ts`). Move them back into their own **Output panel**: a `SidePanel` with `id: 'output'`, `title: 'Output'`, `side: 'right'`, `variant: 'panel--output'` — the pre-merge shape is in git history: `git show 8e5526f^:src/present/OutputPanel.ts`.

- Frame Present: revive `OutputPanel` as a SidePanel in `src/present/OutputPanel.ts` (Reel + Image sections, as it was), build it in `src/present/workspace.ts` per view (it is a per-view part like Material), dispose it in `takeDown`, track its open state like `materialWasOpen`/`renderWasOpen`, and drop the `outputSections` wiring from the `look:` option.
- Sculpt's Present: a new Output panel (same id/title/side/variant) in `src/sculpt/mode.ts` that hosts `present?.outputEl` (lazily, the element is created by `PresentMode`; append it to the panel body when it is ready, as `outputSections` was read each build). Remove `outputSections` from the `LookPanels` options in mode.ts, and delete the now-unused `outputSections` option from `LookPanelsOptions`/`RenderPanel` entirely.
- `RenderPanel.build` no longer appends output sections anywhere.
- View menus: add `['output', 'Output']` to the Present panel lists (`panelsOf('present')` in workspaces.ts and the `panels:` array in `src/present/workspace.ts`), and keep the existing "enabled only while there is a view" logic for the frame page.
- First-view default: Render stays the panel that opens first (both variants); Output opens when asked.

## Change 6 — hide the Reference panel in Present (Sculpt page)

The Reference panel is only needed in pose/sculpt/paint. In Present: remove `['reference', 'Reference']` from `panelsOf('present')` in `src/sculpt/workspaces.ts` and make sure an open Reference panel is closed when Present is entered (same mechanism as Change 4's Material close). Leave the View menu's "Show references" / "Arrange references" toggles and the reference pictures themselves as they are.

## Change 7 — docs, help, tests, version, handoff

- **Help**: update the affected help content to match (`src/help/content/panels.ts` — the Present sections for Scene/Lighting/Render/Material/Output and the light markers; `src/help/content/modes.ts` — the Present paragraph naming the left/right panels; anything else that names the old layout).
- **Tests**: the e2e suites in `tests/e2e/` that touch this: `present`, `presentLights`, `presentScene`, `presentEdges`, `framePresent`, `lookTabs`, `lightGizmo`, `spotLights`, `spotLine`, `materialPreview`, `viewerFrame`, `envBackground`, `studioShell`, `workspaceTabs`, `material`, `reference` — read the ones that fail, update assertions to the new layout, and ADD coverage for: (a) markers still drawn 3+ s after a pick in Present; (b) a press on an unpicked light's marker picks that light; (c) the Environment light section is in the Scene panel in Present and gone from Lighting; (d) the Output panel exists with Save image / turntable and Render no longer hosts them; (e) the public viewer's Lighting panel is unchanged (Environment light + Shadows still there).
- **HANDOFF** (`docs/HANDOFF.md`, under "## Open questions for Vidar"): add ONE new entry at the top of the list, dated 2026-12-04, checked, recording the decisions of this round (Vidar asked, this is the taken reading): "Present's lights and panels. Decided 2026-12-04: the light markers stay for as long as Present is up (they used to fade 1.5 s after a pick) and a tap on an unpicked light's marker picks that light; the Lighting panel is the picked light's properties (Rig section holds the Rotate rig; no Environment light, no Shadows); Environment light moves to the Scene panel in Present; the Display section and the Shadows master move to the Render panel in Present (the Material panel is hidden in Sculpt's Present and keeps only its preview sphere in the frame Present); the Save image and turntable sections return to their own Output panel in both Presents; the Reference panel is hidden in Present."
- **Version**: bump `package.json` to 0.7.42 (the repo bumps the version in its branch commit, e.g. commit 4142d46).

## Definition of done

- `npm run typecheck` passes (run `npm ci` first if `node_modules` is missing).
- `npm run e2e:build` then `npm run e2e -- present presentLights presentScene presentEdges framePresent lookTabs lightGizmo spotLights spotLine materialPreview viewerFrame envBackground studioShell workspaceTabs material reference` — all pass. Fix your code, not the intent of a test, when a test fails; only update a test where the task says the UI moved.
- `git status` clean: commit everything on `present-panels` (one or a few logical commits, ASCII messages, no em dashes). Do NOT push, do NOT touch `main`.
- Keep the public viewer behaviour intact (its tests must pass unchanged).
