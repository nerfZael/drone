const { chromium } = require('playwright-core');
const U = process.env.HUB_URL;
if (!U) throw new Error('HUB_URL is not set (run.sh sets it)');
const REPO_LABEL = process.env.REPO_LABEL || 'drone';
exports.U = U;
exports.REPO_LABEL = REPO_LABEL;
const INIT = () => {
  window.__perf = { last: {}, longTasks: [] };
  for (const t of ['pointerdown', 'pointerup', 'keydown', 'click']) {
    window.addEventListener(t, () => { window.__perf.last[t] = performance.now(); }, true);
  }
  try {
    new PerformanceObserver((list) => { for (const e of list.getEntries()) window.__perf.longTasks.push({ start: e.startTime, dur: e.duration }); })
      .observe({ type: 'longtask', buffered: true });
  } catch {}
};
exports.open = async ({ slowMs = 0, slowGets = false } = {}) => {
  const b = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', headless: true });
  const ctx = await b.newContext({ viewport: { width: 1600, height: 1000 } });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => console.log('PAGEERR', e.message));
  await p.addInitScript(INIT);
  const net = [];
  p.on('requestfinished', (r) => {
    if (!r.url().includes('/api/')) return;
    const t = r.timing();
    net.push({ method: r.method(), path: new URL(r.url()).pathname, ms: Math.round(t.responseEnd), at: Date.now() });
  });
  if (slowMs > 0) {
    await p.route('**/api/**', async (route) => {
      const req = route.request();
      const accept = req.headers()['accept'] || '';
      if (accept.includes('text/event-stream')) return route.continue();
      if (req.method() !== 'GET' || slowGets) await new Promise((r) => setTimeout(r, slowMs));
      return route.continue();
    });
  }
  p.__failWrites = false;
  await p.route('**/api/**', async (route) => {
    const req = route.request();
    if (p.__failWrites && req.method() !== 'GET' && !req.url().includes('/ui-preferences')) {
      await new Promise((r) => setTimeout(r, 300));
      return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'simulated failure' }) });
    }
    return route.fallback();
  });
  // A fresh browser reloads once at startup to adopt the Hub's profile (storage is scoped by it);
  // load twice so nothing set up here lands in the pre-reload scope.
  await p.goto(U, { waitUntil: 'load' });
  await p.waitForTimeout(3000);
  await p.goto(U, { waitUntil: 'load' });
  await p.waitForTimeout(2500);
  for (const t of [/continue to hub/i, /skip all/i]) { const l = p.getByRole('button', { name: t }); if (await l.count()) { await l.first().click(); await p.waitForTimeout(800); } }
  await p.waitForSelector('[data-drone-sidebar-root="true"] [aria-expanded]', { timeout: 60000 });
  // The scenarios use the "repositories as groups" sidebar (what the Hub's main user runs).
  if (!(await p.locator(`[data-drone-sidebar-root="true"] [aria-expanded][aria-label^="${REPO_LABEL}"]`).count())) {
    await p.getByRole('button', { name: 'Sidebar options' }).click();
    await p.getByText('Show repositories as groups').first().click();
    await p.keyboard.press('Escape');
    await p.waitForTimeout(1000);
  }
  await exports.expand(p, REPO_LABEL);
  await exports.expand(p, 'Ungrouped');
  await p.waitForSelector('[data-drone-sidebar-root="true"] [data-sidebar-drone-unit="true"]', { timeout: 60000 });
  await p.waitForTimeout(1500);
  return { b, p, net };
};
/** Arms a watcher for `predicate` (a function body string evaluated in the page, returning boolean). */
exports.arm = (p, predicate) => p.evaluate((src) => {
  const fn = new Function(src);
  const state = window.__watch = { at: null, paintAt: null, armedAt: performance.now(), ltBefore: window.__perf.longTasks.length };
  const check = () => {
    if (state.at !== null) return;
    let ok = false; try { ok = !!fn(); } catch {}
    if (ok) { state.at = performance.now(); requestAnimationFrame(() => requestAnimationFrame(() => { state.paintAt = performance.now(); })); }
  };
  // After it shows, keep watching: an optimistic change that is lost and comes back is a flicker.
  const watchAfter = () => {
    if (state.at === null || state.done) return;
    let ok = false; try { ok = !!fn(); } catch {}
    if (!ok) { state.lost = (state.lost || 0) + 1; state.lostAt = state.lostAt ?? Math.round(performance.now() - state.at); state.okNow = false; }
    else state.okNow = true;
  };
  const mo2 = new MutationObserver(watchAfter);
  mo2.observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true });
  setTimeout(() => { state.done = true; mo2.disconnect(); mo.disconnect(); }, 6000);
  const mo = new MutationObserver(check);
  mo.observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true });
  const loop = () => { check(); if (state.at === null) requestAnimationFrame(loop); };
  loop();
}, predicate);
/** Waits for the armed watcher; returns latency from the last `inputType` event. */
exports.result = async (p, inputType, timeoutMs = 15000) => {
  await p.waitForFunction(() => window.__watch && window.__watch.paintAt !== null, null, { timeout: timeoutMs, polling: 50 }).catch(() => {});
  await p.waitForTimeout(Number(process.env.SETTLE_MS || 1500)); // let follow-up work (refreshes) land
  return p.evaluate((type) => {
    const w = window.__watch; const t0 = window.__perf.last[type];
    const lts = window.__perf.longTasks.slice(w.ltBefore).filter((t) => t.start >= t0 - 5);
    return {
      latencyMs: w.at === null ? null : Math.round(w.at - t0),
      paintedMs: w.paintAt === null ? null : Math.round(w.paintAt - t0),
      lostAfterShownMs: w.lostAt ?? null, endsShown: w.okNow !== false,
      longTasks: lts.length, longTaskMs: Math.round(lts.reduce((s, t) => s + t.dur, 0)), maxLongTaskMs: Math.round(Math.max(0, ...lts.map((t) => t.dur))),
    };
  }, inputType);
};

exports.expand = async (p, label) => {
  const f = p.locator(`[data-drone-sidebar-root="true"] [aria-expanded][aria-label^="${label}"]`).first();
  if (!(await f.count())) return false;
  if ((await f.getAttribute('aria-expanded')) === 'false') { await f.click(); await p.waitForTimeout(400); }
  return true;
};
