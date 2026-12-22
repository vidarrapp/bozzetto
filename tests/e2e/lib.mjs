// Shared plumbing for the browser smoke tests: a static server over dist/,
// a headless Chromium, and the little assertion collector the suites use.
//
// Playwright is not a dependency of the app. The runner takes whichever is
// reachable: a local playwright / playwright-core, else the global npm
// install (npm i -g playwright). The browser is E2E_BROWSER if set, else the
// managed Chromium at /opt/pw-browsers/chromium when that exists, else
// whatever the Playwright package can find itself.
import { execSync, spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  cpSync,
  createReadStream,
  existsSync,
  mkdtempSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.glb': 'model/gltf-binary',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.txt': 'text/plain; charset=utf-8',
};

// Select-all as this platform's keyboard sends it. macOS binds select-all to
// Meta+a; pressing Control+a there moves the caret to the line start instead,
// and typed text then inserts into the old value rather than replacing it.
// Linux (CI) and Windows select all with Control+a.
export const SELECT_ALL = process.platform === 'darwin' ? 'Meta+a' : 'Control+a';

/**
 * Serve a folder on a free localhost port.
 *
 * `root` may be a function, asked on every request, so a suite can switch
 * the site to another build under the same origin - a deploy, as an
 * installed app meets one. `gone(pathname)` answers 404 for a file that is
 * there, and `delay(pathname)` holds an answer back that many milliseconds.
 */
export function serve(root, port = 0, { gone, delay } = {}) {
  const server = createServer(async (req, res) => {
    const base = resolve(typeof root === 'function' ? root() : root);
    const url = new URL(req.url ?? '/', 'http://localhost');
    let file = normalize(join(base, decodeURIComponent(url.pathname)));
    if (!file.startsWith(base)) {
      res.writeHead(403).end();
      return;
    }
    if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
    const wait = delay?.(url.pathname) ?? 0;
    if (wait > 0) await new Promise((ok) => setTimeout(ok, wait));
    if (!existsSync(file) || gone?.(url.pathname)) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      'content-type': MIME[extname(file)] ?? 'application/octet-stream',
      'cache-control': 'no-store',
    });
    createReadStream(file).pipe(res);
  });
  return new Promise((ok) => {
    server.listen(port, '127.0.0.1', () => {
      ok({ base: `http://127.0.0.1:${server.address().port}`, close: () => server.close() });
    });
  });
}

export function playwright() {
  const require = createRequire(import.meta.url);
  const names = ['playwright', 'playwright-core'];
  for (const name of names) {
    try {
      return require(name);
    } catch {
      /* not here */
    }
  }
  let root = process.env.NPM_GLOBAL_ROOT;
  if (!root) {
    try {
      root = execSync('npm root -g', { encoding: 'utf8' }).trim();
    } catch {
      /* no npm on the path */
    }
  }
  for (const name of names) {
    try {
      if (root) return require(join(root, name));
    } catch {
      /* not there either */
    }
  }
  throw new Error('Playwright not found: npm i -D playwright-core, or npm i -g playwright');
}

/**
 * Headless Chromium with software GL, which is what a CI box has. There the
 * page has no WebGPU adapter and the viewer draws through its WebGL2
 * fallback. `E2E_GPU=webgpu` adds the flags that give it a software WebGPU
 * adapter (SwiftShader's Vulkan), so a suite can be run on the path an iPad
 * and a desktop take: slower, and the place to look when something is right
 * here and wrong on a device.
 */
export const WEBGPU_ARGS = ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader'];
export async function launch({ webgpu = process.env.E2E_GPU === 'webgpu' } = {}) {
  const pw = playwright();
  const managed = '/opt/pw-browsers/chromium';
  const executablePath = process.env.E2E_BROWSER ?? (existsSync(managed) ? managed : undefined);
  const browser = await pw.chromium.launch({
    headless: true,
    executablePath,
    args: [...(webgpu ? WEBGPU_ARGS : []), '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
  });
  // Every context gets the question bridge (below).
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (...args) => {
    const ctx = await newContext(...args);
    await bridgeAsks(ctx);
    return ctx;
  };
  return browser;
}

/**
 * The app asks its questions in its own window (ui/askWindow, class
 * .bz-ask), not with the browser's own question box, so Playwright's
 * 'dialog' event never sees them. This puts them back: each window that
 * opens is passed to the page's 'dialog' listeners as a stand-in dialog
 * (type 'confirm', or 'prompt' with a text line; message() is the heading
 * and the line under it; accept() presses the verb button, dismiss()
 * presses Cancel), so a test that answers questions keeps doing it the same
 * way. A page with no 'dialog' listener, or with `page.askBridge = false`,
 * has the window left alone, for a test that presses its buttons itself.
 */
async function bridgeAsks(ctx) {
  await ctx.exposeBinding('__bzAsk', async ({ page }, info) => {
    if (page.askBridge === false || page.listenerCount('dialog') === 0) return { leave: true };
    return new Promise((resolve) => {
      let done = false;
      const settle = (v) => {
        if (!done) {
          done = true;
          resolve(v);
        }
      };
      const dialog = {
        type: () => (info.field ? 'prompt' : 'confirm'),
        message: () => info.message,
        defaultValue: () => info.value ?? '',
        page: () => page,
        accept: async (text) => settle({ yes: true, text }),
        dismiss: async () => settle({ yes: false }),
      };
      page.emit('dialog', dialog);
      // Nobody answered in time: no.
      setTimeout(() => settle({ yes: false }), 20_000).unref?.();
    });
  });
  await ctx.addInitScript(() => {
    const seen = new WeakSet();
    const look = () => {
      for (const win of document.querySelectorAll('.bz-ask')) {
        if (seen.has(win)) continue;
        seen.add(win);
        const heading = win.querySelector('h2')?.textContent ?? '';
        const line = win.querySelector('p')?.textContent ?? '';
        const input = win.querySelector('.bz-ask-input');
        void window
          .__bzAsk({ message: `${heading} ${line}`.trim(), field: !!input, value: input?.value ?? '' })
          .then((r) => {
            if (r.leave) return;
            if (r.yes && input && typeof r.text === 'string') input.value = r.text;
            win.querySelector(r.yes ? '.bz-ask-yes' : '.bz-ask-cancel')?.click();
          });
      }
    };
    new MutationObserver(look).observe(document, { childList: true, subtree: true });
  });
}

/** Boot sculpt mode on a fresh page and wait for its console handle. */
export async function openSculpt(page, base, query = '') {
  // A new scene is empty; nearly every suite starts from the default sphere, which `start=sphere` asks for.
  if (!/[?&]start=/.test(query)) query += '&start=sphere';
  await page.goto(`${base}/?sculpt=1${query}`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => !!window.__sculpt, null, { timeout: 90_000 });
  await page.waitForTimeout(250);
}

/** The details overlay switched on, as a device that has chosen it keeps it: it is hidden until then. Before the page is opened. */
export function withDetails(page) {
  return page.addInitScript(() => {
    try {
      const at = JSON.parse(localStorage.getItem('bozzetto-settings') ?? '{}');
      // Once a page, so that a suite can switch it off and reload.
      if (sessionStorage.getItem('e2e-details')) return;
      sessionStorage.setItem('e2e-details', '1');
      localStorage.setItem('bozzetto-settings', JSON.stringify({ ...at, details: 'on' }));
    } catch {
      /* no storage on this page */
    }
  });
}

/**
 * A tool bar button by the tool's word id ("bz.clay"): the by-name twin of
 * finding one by the digit on its badge, which follows the bar's order and
 * the keys a person has set. Only the buttons on screen count.
 */
export function toolButton(page, id) {
  return page.locator(`.sculpt-toolbar__btn[data-tool="${id}"]:visible`);
}

/** Press a tool's button by its word id. */
export async function pickTool(page, id) {
  await toolButton(page, id).click();
}

/** Boot armature mode on a fresh page and wait for its console handle. */
export async function openArmature(page, base, query = '') {
  await page.goto(`${base}/?armature=1${query}`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => !!window.__armature, null, { timeout: 90_000 });
  await page.waitForTimeout(250);
}

/**
 * Tab and Esc over the interface, the same in every mode (owner decision):
 * with `panels` (selectors) open, Tab closes them all, Tab again hides the
 * interface (body.chrome-hidden, the panels' tabs, the bars and the top chips gone),
 * Tab again brings it back; hidden again, Esc brings it back. `transport`
 * says the viewer's transport is there, and must slide away with the rest; `keep` lists
 * selectors that must stay visible (an editor's own top row and sidebar).
 * Last, Tab in a text field in an open panel moves the focus and hides
 * nothing, while Tab on a focused button, checkbox or slider closes the
 * panels and drops the focus (Shift+Tab still moves it). Leaves the
 * interface showing and the panels closed.
 */
export async function chromeChecks(page, t, where, { panels, transport = false, keep = [] }) {
  const state = () =>
    page.evaluate(
      ([sels, keepSels]) => {
        const shown = (el) => !!el && getComputedStyle(el).visibility !== 'hidden' && el.getClientRects().length > 0;
        return {
          hidden: document.body.classList.contains('chrome-hidden'),
          open: sels.map((s) => {
            const p = document.querySelector(s);
            return !!p && !p.classList.contains('panel--collapsed');
          }),
          tabs: sels.map((s) => shown(document.querySelector(`${s} .panel__handle`))),
          // The viewer's Help chip; in Sculpt and Armature the strip's menus stand in its place (the old top row is hidden there).
          help: shown(document.querySelector('.help-toggle')) || [...document.querySelectorAll('.bz-menuname')].some(shown),
          menus: [...document.querySelectorAll('.bz-menuname, .bz-readout')].filter(shown).length,
          eye: shown(document.querySelector('.bz-strip__hide')),
          strip: !!document.querySelector('.bz-strip'),
          chips: [...document.querySelectorAll('body > .topbar .topchip')].filter(shown).map((c) => c.textContent.trim()),
          transport: shown(document.querySelector('.transport')),
          kept: keepSels.map((s) => shown(document.querySelector(s))),
          hint: document.querySelector('.chrome-hint')?.textContent ?? '',
        };
      },
      [panels, keep],
    );
  const settle = (pred) =>
    page
      .waitForFunction(pred, panels, { timeout: 3000 })
      .catch(() => {})
      .then(() => page.waitForTimeout(250));
  const whenHidden = () =>
    settle((sels) => document.body.classList.contains('chrome-hidden') && sels.every((s) => getComputedStyle(document.querySelector(`${s} .panel__handle`)).visibility === 'hidden'));
  const whenShown = () => settle(() => !document.body.classList.contains('chrome-hidden'));
  const openAll = async () => {
    await page.evaluate((sels) => {
      for (const s of sels) {
        const p = document.querySelector(s);
        if (p?.classList.contains('panel--collapsed')) p.querySelector('.panel__handle')?.click();
      }
      document.activeElement?.blur?.();
    }, panels);
    await settle((sels) => sels.every((s) => !document.querySelector(s)?.classList.contains('panel--collapsed')));
  };

  // No fades: a headless page that draws nothing new runs no transitions,
  // and the hidden state is what is being checked, not its fade.
  await page.addStyleTag({ content: '.panel, .panel *, .topbar, .topbar *, .bz-strip, .bz-strip *, .transport, .bz-edge, .sculpt-toolbar__brushes, .stage-bar, .fps-meter { transition: none !important; }' });
  await openAll();
  let s = await state();
  t.ok(s.open.every(Boolean) && !s.hidden, `${where}: the panels open (${s.open})`);
  await page.keyboard.press('Tab');
  await settle((sels) => sels.every((sel) => document.querySelector(sel)?.classList.contains('panel--collapsed')));
  s = await state();
  t.ok(s.open.every((o) => !o) && !s.hidden && s.tabs.every(Boolean), `${where}: Tab closes them all, their tabs still there (open ${s.open}, hidden ${s.hidden})`);
  await page.keyboard.press('Tab');
  await whenHidden();
  s = await state();
  t.ok(s.hidden && s.tabs.every((v) => !v) && !s.help && s.chips.length === 0 && s.menus === 0, `${where}: Tab again hides the interface: the panels' tabs, Help (or the strip's menus) and the top chips go (tabs ${s.tabs}, help ${s.help}, chips ${s.chips.join(', ') || 'none'}, strip menus ${s.menus})`);
  if (s.strip) t.ok(s.eye, `${where}: and the strip's hide button stays, to bring it back`);
  t.ok(/press Tab to bring it back/.test(s.hint), `${where}: and says how to bring it back ("${s.hint}")`);
  if (transport) t.ok(!s.transport, `${where}: the transport goes with it`);
  if (keep.length) t.ok(s.kept.every(Boolean), `${where}: the page's own ${keep.join(', ')} stay (${s.kept})`);
  await page.keyboard.press('Tab');
  await whenShown();
  s = await state();
  t.ok(!s.hidden && s.tabs.every(Boolean) && s.help, `${where}: Tab again brings it all back (tabs ${s.tabs}, help ${s.help})`);
  await page.keyboard.press('Tab');
  await whenHidden();
  const again = (await state()).hidden;
  await page.keyboard.press('Escape');
  await whenShown();
  s = await state();
  t.ok(again && !s.hidden && s.tabs.every(Boolean), `${where}: hidden again, Esc brings it back (${again} then ${s.hidden})`);

  // Tab on a text field is the browser's: the focus moves on. A panel
  // with none of its own gets a stand-in field, which is what the rule is
  // about (a field you type into), not which panel has one.
  await openAll();
  const focused = await page.evaluate((sel) => {
    const panel = document.querySelector(sel);
    let input = [...panel.querySelectorAll('input, textarea')].find(
      (i) => !i.disabled && i.getClientRects().length > 0 && (i.tagName === 'TEXTAREA' || !/^(checkbox|radio|range|button|submit|reset|color|file)$/.test(i.type)),
    );
    if (!input) {
      input = document.createElement('input');
      input.type = 'text';
      input.setAttribute('data-e2e-standin', '');
      // First in the panel, so there is somewhere for Tab to go after it.
      (panel.querySelector('.panel__body') ?? panel).prepend(input);
    }
    input.setAttribute('data-e2e-focus', '');
    input.focus();
    return document.activeElement === input;
  }, panels[0]);
  await page.keyboard.press('Tab');
  await page.waitForTimeout(250);
  const moved = await page.evaluate(() => {
    const input = document.querySelector('[data-e2e-focus]');
    input?.removeAttribute('data-e2e-focus');
    return document.activeElement !== input && document.activeElement !== document.body;
  });
  await page.evaluate(() => document.querySelector('[data-e2e-standin]')?.remove());
  s = await state();
  t.ok(focused && moved && !s.hidden && s.open.every(Boolean), `${where}: Tab in a text field moves the focus and leaves the panels and the interface alone (moved ${moved}, open ${s.open}, hidden ${s.hidden})`);

  // A button, checkbox or slider that kept focus after a click does not
  // keep Tab (owner call): Tab closes the panels and lets go of the focus.
  // Shift+Tab is still the browser's from anywhere.
  for (const kind of ['button', 'input[type="checkbox"]', 'input[type="range"]']) {
    await openAll();
    const had = await page.evaluate(
      ([sels, k]) => {
        for (const sel of sels) {
          const el = [...document.querySelectorAll(`${sel} ${k}`)].find((i) => !i.disabled && i.getClientRects().length > 0 && !i.classList.contains('panel__handle'));
          if (el) {
            el.setAttribute('data-e2e-focus', '');
            el.focus();
            return document.activeElement === el;
          }
        }
        return null;
      },
      [panels, kind],
    );
    if (had === null) continue; // this mode's panels have none
    await page.keyboard.press('Shift+Tab');
    await page.waitForTimeout(150);
    const back = await page.evaluate(() => {
      const el = document.querySelector('[data-e2e-focus]');
      const movedOn = document.activeElement !== el && document.activeElement !== document.body;
      el?.focus();
      return { movedOn, refocused: document.activeElement === el };
    });
    s = await state();
    t.ok(had && back.movedOn && !s.hidden && s.open.every(Boolean), `${where}: Shift+Tab on a focused ${kind} still moves the focus (moved ${back.movedOn}, open ${s.open})`);
    await page.keyboard.press('Tab');
    await settle((sels) => sels.every((sel) => document.querySelector(sel)?.classList.contains('panel--collapsed')));
    const after = await page.evaluate(() => {
      const el = document.querySelector('[data-e2e-focus]');
      el?.removeAttribute('data-e2e-focus');
      return { focusGone: document.activeElement === document.body || document.activeElement === null, still: document.activeElement === el };
    });
    s = await state();
    t.ok(back.refocused && s.open.every((o) => !o) && !s.hidden && after.focusGone, `${where}: Tab on a focused ${kind} closes the panels and lets go of the focus (open ${s.open}, focus gone ${after.focusGone})`);
  }
  await page.evaluate(() => document.activeElement?.blur?.());
  if ((await state()).open.some(Boolean)) {
    await page.keyboard.press('Tab');
    await settle((sels) => sels.every((sel) => document.querySelector(sel)?.classList.contains('panel--collapsed')));
  }
}

/** A suite's checks; report() prints them and returns the failure count. */
export function checks(name) {
  const lines = [];
  let failed = 0;
  const api = {
    ok(cond, msg) {
      lines.push(`${cond ? '  ok  ' : '  FAIL'} ${msg}`);
      if (!cond) failed++;
    },
    eq(actual, expected, msg) {
      api.ok(actual === expected, `${msg} (got ${JSON.stringify(actual)}, want ${JSON.stringify(expected)})`);
    },
    near(actual, expected, tol, msg) {
      api.ok(Math.abs(actual - expected) <= tol, `${msg} (got ${actual}, want ${expected} ±${tol})`);
    },
    report() {
      console.log(`${failed ? 'FAIL' : 'PASS'} ${name}`);
      for (const l of lines) console.log(l);
      return failed;
    },
  };
  return api;
}

// --- the real Functions, for the accounts suite -------------------------------------

/** The repository this file is in. */
const repo = fileURLToPath(new URL('../..', import.meta.url));

/** A free localhost port. Another harness may be starting servers at the same time, so none is fixed. */
export function freePort() {
  return new Promise((ok, fail) => {
    const s = createNetServer();
    s.once('error', fail);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });
}

const wranglerEnv = () => ({ ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false', NO_COLOR: '1' });

/**
 * `wrangler pages dev` over the built site, with the real Functions and a
 * local D1 (docs/accounts.md §10): what the accounts suite signs in to.
 * WebAuthn takes `localhost` as an RP ID but not an IP address, so the
 * suite's pages are at `base` (http://localhost:<port>), and the same
 * server answers at `ipBase` (127.0.0.1), where passkeys do not work.
 *
 * Its project directory is a throwaway, as the Functions check's is
 * (tests/functions/check.mjs): copies of functions/, shared/ (when there
 * is one) and migrations/, node_modules linked in, and a wrangler.toml of
 * its own with the variables that harness sets - accounts on, APP_ORIGIN,
 * RP_ID=localhost, a random AUTH_SECRET, the test hooks (the dev outbox,
 * where codes are read), ADMIN_EMAILS naming the owner Access would vouch
 * for - and Turnstile's secret and verify URL, at the fake `turnstileUrl`
 * names. No RESEND_API_KEY, so mail goes to the outbox. The migrations are
 * applied and `seed` (SQL) run before the server starts; the ports are
 * free ones.
 *
 * Resolves to {port, base, ipBase, call(method, path, {json, headers}),
 * outbox(to), log(), close()}.
 */
export async function startAccountsServer({ dist, seed = '', vars = {} } = {}) {
  const wrangler = join(repo, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
  if (!existsSync(wrangler)) throw new Error('wrangler is not installed (npm install)');
  const dir = mkdtempSync(join(tmpdir(), 'bozzetto-e2e-accounts-'));
  const run = (args, what) => {
    const r = spawnSync(process.execPath, [wrangler, ...args], { cwd: dir, env: wranglerEnv(), encoding: 'utf8', timeout: 120_000 });
    if (r.status !== 0) throw new Error(`could not ${what}:\n${r.stdout}\n${r.stderr}`);
  };
  const cleanup = () => {
    try {
      // The link first, so removing the directory cannot reach through it.
      unlinkSync(join(dir, 'node_modules'));
    } catch {
      /* never made */
    }
    rmSync(dir, { recursive: true, force: true });
  };
  let child = null;
  let log = '';
  try {
    cpSync(join(repo, 'functions'), join(dir, 'functions'), { recursive: true });
    if (existsSync(join(repo, 'shared'))) cpSync(join(repo, 'shared'), join(dir, 'shared'), { recursive: true });
    cpSync(join(repo, 'migrations'), join(dir, 'migrations'), { recursive: true });
    symlinkSync(join(repo, 'node_modules'), join(dir, 'node_modules'), 'junction');
    const port = await freePort();
    const all = {
      ACCOUNTS_ENABLED: 'true',
      APP_ORIGIN: `http://localhost:${port}`,
      RP_ID: 'localhost',
      AUTH_SECRET: randomBytes(32).toString('base64'),
      DEV_TEST_HOOKS: 'true',
      ADMIN_EMAILS: 'owner@example.com',
      ...vars,
    };
    const toml = [
      'name = "bozzetto-e2e"',
      'compatibility_date = "2024-11-01"',
      `pages_build_output_dir = ${JSON.stringify(resolve(dist))}`,
      '[[d1_databases]]',
      'binding = "DB"',
      'database_name = "bozzetto"',
      'database_id = "00000000-0000-0000-0000-000000000000"',
      '[[r2_buckets]]',
      'binding = "BUCKET"',
      'bucket_name = "bozzetto-assets"',
      '[vars]',
      ...Object.entries(all).map(([k, v]) => `${k} = ${JSON.stringify(v)}`),
      '',
    ].join('\n');
    writeFileSync(join(dir, 'wrangler.toml'), toml);
    run(['d1', 'migrations', 'apply', 'bozzetto', '--local'], 'apply the migrations');
    if (seed) {
      writeFileSync(join(dir, 'seed.sql'), seed);
      run(['d1', 'execute', 'bozzetto', '--local', '--file', 'seed.sql'], 'seed the database');
    }
    const inspector = String(await freePort());
    child = spawn(
      process.execPath,
      [wrangler, 'pages', 'dev', resolve(dist), '--port', String(port), '--ip', '127.0.0.1', '--inspector-port', inspector],
      { cwd: dir, env: wranglerEnv(), detached: true, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    child.stdout.on('data', (d) => (log += d));
    child.stderr.on('data', (d) => (log += d));
    const ipBase = `http://127.0.0.1:${port}`;
    const deadline = Date.now() + 90_000;
    for (;;) {
      if (child.exitCode !== null) throw new Error(`wrangler pages dev exited (${child.exitCode}) before it served:\n${log}`);
      if (Date.now() > deadline) throw new Error(`wrangler pages dev did not answer within 90 s:\n${log}`);
      try {
        if ((await fetch(`${ipBase}/api/config`)).ok) break;
      } catch {
        /* not listening yet */
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    const proc = child;
    /** A request from Node, as the harness's own: JSON both ways, through the loopback host. */
    const call = async (method, path, { json, headers = {} } = {}) => {
      const res = await fetch(`${ipBase}${path}`, {
        method,
        headers: { ...(json !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
        body: json !== undefined ? JSON.stringify(json) : undefined,
      });
      const text = await res.text();
      let body = null;
      try {
        body = JSON.parse(text);
      } catch {
        /* not JSON */
      }
      return { status: res.status, body, headers: res.headers };
    };
    return {
      port,
      base: `http://localhost:${port}`,
      ipBase,
      call,
      /** What the stub mailer wrote for an address, oldest first: {id, at, to, subject, body} each. */
      outbox: async (to) => (await call('GET', `/api/dev/outbox?to=${encodeURIComponent(to)}`)).body?.rows ?? [],
      log: () => log,
      close: () =>
        new Promise((ok) => {
          const done = () => {
            cleanup();
            ok();
          };
          if (proc.exitCode !== null) return done();
          const kill = (signal) => {
            try {
              // The whole group: wrangler runs workerd as a child of its own.
              process.kill(-proc.pid, signal);
            } catch {
              try {
                proc.kill(signal);
              } catch {
                /* gone */
              }
            }
          };
          const timer = setTimeout(() => {
            kill('SIGKILL');
            done();
          }, 5000);
          proc.once('exit', () => {
            clearTimeout(timer);
            done();
          });
          kill('SIGTERM');
        }),
    };
  } catch (err) {
    if (child && child.exitCode === null) {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        /* gone */
      }
    }
    cleanup();
    throw err;
  }
}
