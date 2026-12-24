// Browser smoke tests over the test build: smoke.mjs's suites,
// armatureProjects.mjs's, armatureSuspend.mjs's, armatureInPage.mjs's, askWindow.mjs's, sculptLayers.mjs's, detailsOverlay.mjs's, workspaceTabs.mjs's, wireAo.mjs's, latency.mjs's, shadows.mjs's, shadowsGroups.mjs's, hardening.mjs's,
// assetLibrary.mjs's, tweaks.mjs's, units.mjs's, viewerFrame.mjs's, viewerTools.mjs's, passkeyCheck.mjs's, stage.mjs's, stageEdges.mjs's,
// reference.mjs's, deviceStorage.mjs's, objNumbering.mjs's, shell.mjs's, brushCaps.mjs's, clayTabPen.mjs's, channelBox.mjs's,
// material.mjs's, calipers.mjs's, proportionGuide.mjs's, toolNames.mjs's, paint.mjs's, profileCurves.mjs's, tineRake.mjs's, quadRemesh.mjs's, surfaceSmooth.mjs's, strengthCm.mjs's, loopMask.mjs's, polyGroups.mjs's, zoomFocus.mjs's, webgpuHang.mjs's, and accounts.mjs's, community.mjs's, pages.mjs's and frameStage.mjs's (which start the
// real Functions of their own, with wrangler, beside the static server the
// rest use).
//
//   npm run build:test && node tests/e2e/run.mjs [suite ...]
//
// Serves dist/ on a free port, boots headless Chromium, runs every suite
// (or the named ones) on its own page, prints PASS/FAIL per check and exits
// non-zero on any failure. Page errors (uncaught exceptions in the app)
// fail the suite they happened in.
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { checks, launch, serve } from './lib.mjs';
import { suites as accounts } from './accounts.mjs';
import { suites as armatureControls } from './armatureControls.mjs';
import { suites as armatureInPage } from './armatureInPage.mjs';
import { suites as armatureScene } from './armatureScene.mjs';
import { suites as newScene } from './newScene.mjs';
import { suites as sceneState } from './sceneState.mjs';
import { suites as savedWork } from './savedWork.mjs';
import { suites as carve } from './carve.mjs';
import { suites as matcapInScene } from './matcapInScene.mjs';
import { suites as armatureHandles } from './armatureHandles.mjs';
import { suites as armatureHipFrame } from './armatureHipFrame.mjs';
import { suites as armatureTap } from './armatureTap.mjs';
import { suites as saveKey } from './saveKey.mjs';
import { suites as armatureProjects } from './armatureProjects.mjs';
import { suites as armatureSuspend } from './armatureSuspend.mjs';
import { suites as askWindow } from './askWindow.mjs';
import { suites as brushCaps } from './brushCaps.mjs';
import { suites as calipers } from './calipers.mjs';
import { suites as proportionGuide } from './proportionGuide.mjs';
import { suites as channelBox } from './channelBox.mjs';
import { suites as clarity } from './clarity.mjs';
import { suites as cavityShape } from './cavityShape.mjs';
import { suites as materialPhys } from './materialPhys.mjs';
import { suites as materialPreview } from './materialPreview.mjs';
import { suites as clayTabPen } from './clayTabPen.mjs';
import { suites as community } from './community.mjs';
import { suites as contrast } from './contrast.mjs';
import { suites as pages } from './pages.mjs';
import { suites as detailsOverlay } from './detailsOverlay.mjs';
import { suites as deviceStorage } from './deviceStorage.mjs';
import { suites as frameStage } from './frameStage.mjs';
import { suites as hardening } from './hardening.mjs';
import { suites as icons } from './icons.mjs';
import { suites as help } from './help.mjs';
import { suites as latency } from './latency.mjs';
import { suites as menuShape } from './menuShape.mjs';
import { suites as recentMenu } from './recentMenu.mjs';
import { suites as docScroll } from './docScroll.mjs';
import { suites as loopMask } from './loopMask.mjs';
import { suites as material } from './material.mjs';
import { suites as objNumbering } from './objNumbering.mjs';
import { suites as importModel } from './importModel.mjs';
import { suites as paint } from './paint.mjs';
import { suites as paintMath } from './paintMath.mjs';
import { suites as passkeyCheck } from './passkeyCheck.mjs';
import { suites as polyGroups } from './polyGroups.mjs';
import { suites as stage } from './stage.mjs';
import { suites as stageEdges } from './stageEdges.mjs';
import { suites as stageLights } from './stageLights.mjs';
import { suites as stageScene } from './stageScene.mjs';
import { suites as stageStill } from './stageStill.mjs';
import { suites as spotLights } from './spotLights.mjs';
import { suites as lightGizmo } from './lightGizmo.mjs';
import { suites as spotLine } from './spotLine.mjs';
import { suites as groundShadows } from './groundShadows.mjs';
import { suites as guidePerWorkspace } from './guidePerWorkspace.mjs';
import { suites as profileCurves } from './profileCurves.mjs';
import { suites as quadRemesh } from './quadRemesh.mjs';
import { suites as sculptLayers } from './sculptLayers.mjs';
import { suites as reference } from './reference.mjs';
import { suites as shadows } from './shadows.mjs';
import { suites as shell } from './shell.mjs';
import { suites as wireAo } from './wireAo.mjs';
import { suites as shadowsGroups } from './shadowsGroups.mjs';
import { suites as smoke } from './smoke.mjs';
import { suites as studyName } from './studyName.mjs';
import { suites as studioShell } from './studioShell.mjs';
import { suites as sliderScrub } from './sliderScrub.mjs';
import { suites as strengthCm } from './strengthCm.mjs';
import { suites as surfaceSmooth } from './surfaceSmooth.mjs';
import { suites as tineRake } from './tineRake.mjs';
import { suites as tweaks } from './tweaks.mjs';
import { suites as units } from './units.mjs';
import { suites as viewerFrame } from './viewerFrame.mjs';
import { suites as viewerTools } from './viewerTools.mjs';
import { suites as webgpuHang } from './webgpuHang.mjs';
import { suites as zoomFocus } from './zoomFocus.mjs';
import { suites as lookTabs } from './lookTabs.mjs';
import { suites as tint } from './tint.mjs';
import { suites as toolNames } from './toolNames.mjs';
import { suites as dock } from './dock.mjs';
import { suites as smoothMask } from './smoothMask.mjs';
import { suites as assetLibrary } from './assetLibrary.mjs';
import { suites as workspaceTabs } from './workspaceTabs.mjs';
import { suites as viewSnap } from './viewSnap.mjs';
import { suites as cameras } from './cameras.mjs';
import { suites as envBackground } from './envBackground.mjs';

// One suite file per line, so two branches adding a file do not collide.
const suites = {
  ...smoke,
  ...armatureControls,
  ...armatureInPage,
  ...armatureScene,
  ...newScene,
  ...sceneState,
  ...savedWork,
  ...carve,
  ...matcapInScene,
  ...armatureHandles,
  ...armatureHipFrame,
  ...armatureTap,
  ...saveKey,
  ...armatureProjects,
  ...armatureSuspend,
  ...latency,
  ...shadows,
  ...shadowsGroups,
  ...hardening,
  ...tweaks,
  ...units,
  ...viewerTools,
  ...passkeyCheck,
  ...paint,
  ...paintMath,
  ...stage,
  ...stageEdges,
  ...stageLights,
  ...stageScene,
  ...stageStill,
  ...spotLights,
  ...lightGizmo,
  ...spotLine,
  ...groundShadows,
  ...guidePerWorkspace,
  ...objNumbering,
  ...importModel,
  ...brushCaps,
  ...clayTabPen,
  ...channelBox,
  ...profileCurves,
  ...tineRake,
  ...quadRemesh,
  ...surfaceSmooth,
  ...strengthCm,
  ...loopMask,
  ...polyGroups,
  ...zoomFocus,
  ...webgpuHang,
  ...help,
  ...shell,
  ...menuShape,
  ...recentMenu,
  ...docScroll,
  ...accounts,
  ...community,
  ...pages,
  ...contrast,
  ...icons,
  ...frameStage,
  ...viewerFrame,
  ...wireAo,
  ...deviceStorage,
  ...material,
  ...sliderScrub,
  ...askWindow,
  ...reference,
  ...clarity,
  ...cavityShape,
  ...materialPhys,
  ...materialPreview,
  ...calipers,
  ...proportionGuide,
  ...studyName,
  ...studioShell,
  ...sculptLayers,
  ...lookTabs,
  ...tint,
  ...toolNames,
  ...dock,
  ...smoothMask,
  ...assetLibrary,
  ...workspaceTabs,
  ...viewSnap,
  ...cameras,
  ...detailsOverlay,
  ...envBackground,
};

const dist = resolve('dist');
if (!existsSync(join(dist, 'index.html'))) {
  console.error('dist/index.html missing - run `npm run build:test` first');
  process.exit(2);
}
const wanted = process.argv.slice(2);
const chosen = Object.entries(suites).filter(([name]) => !wanted.length || wanted.includes(name));
if (!chosen.length) {
  console.error(`no such suite; have: ${Object.keys(suites).join(', ')}`);
  process.exit(2);
}

const server = await serve(dist);
const browser = await launch();
// Adaptive quality off in every page, contexts the suites make themselves
// included: software frames here miss every refresh, and the ladder would
// lighten frames under suites that compare them. The latency suites turn
// it back on where they test it.
//
// The first-visit question about keeping things on the device (ui/deviceChoice)
// would block every suite that starts from an empty context, so every context
// starts with the choice already stored as "keep", seeded before the app
// loads. The one suite about the question opts out with
// `newContext({ askAboutDevice: true })`; the option is ours and is not
// passed on to Playwright.
const newContext = browser.newContext.bind(browser);
browser.newContext = async ({ askAboutDevice = false, ...options } = {}) => {
  const ctx = await newContext(options);
  await ctx.addInitScript(() => {
    window.__bozzettoAdaptiveOff = true;
  });
  if (!askAboutDevice) {
    await ctx.addInitScript(() => {
      try {
        if (location.protocol.startsWith('http')) localStorage.setItem('bozzetto-device-choice', 'keep');
      } catch {
        /* no storage on this page */
      }
    });
  }
  // The boot splash plays once per session and lies over the canvas while it
  // does, and every suite here wants the canvas: the seen flag is pre-seeded,
  // so no suite meets the splash and none races it. Suites that once opted out
  // with ?nosplash=1 keep working; the flag is belt and braces for them.
  await ctx.addInitScript(() => {
    try {
      if (location.protocol.startsWith('http')) sessionStorage.setItem('bozzetto-splash-seen', '1');
    } catch {
      /* no storage on this page */
    }
  });
  return ctx;
};
let failed = 0;
try {
  for (const [name, fn] of chosen) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, askAboutDevice: name.startsWith('deviceStorage') });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    const t = checks(name);
    try {
      await fn(page, server.base, t);
    } catch (e) {
      t.ok(false, `threw: ${e?.stack ?? e}`);
    }
    t.ok(!errors.length, `no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
    failed += t.report();
    await ctx.close();
  }
} finally {
  await browser.close();
  server.close();
}
console.log(failed ? `${failed} check(s) failed` : 'all suites passed');
process.exit(failed ? 1 : 0);
