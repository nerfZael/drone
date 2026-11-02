const H = require('./harness.cjs');
const REPO = H.REPO_LABEL;
const slowMs = Number(process.argv[2] || 0);
const slowGets = process.argv[3] === 'gets';
const only = process.argv[4] ? process.argv[4].split(',') : null;
const tag = Date.now().toString(36).slice(-4);
const SIDE = `const side = document.querySelector('[data-drone-sidebar-root="true"]');`;
const hasLabel = (prefix) => `${SIDE} return [...side.querySelectorAll('[aria-label]')].some(e => e.getAttribute('aria-label').startsWith(${JSON.stringify(prefix)}));`;
const noLabel = (prefix) => `${SIDE} return ![...side.querySelectorAll('[aria-label]')].some(e => e.getAttribute('aria-label').startsWith(${JSON.stringify(prefix)}));`;
const droneText = (name) => `[...side.querySelectorAll('[data-sidebar-drone-unit="true"]')].filter(u => (u.querySelector('[data-sidebar-node-anchor-id]')||u).innerText.split('\\n')[0].trim() === ${JSON.stringify(name)})`;
const results = [];
let PAGE = null;
const record = async (name, fn) => {
  try { if (PAGE && process.env.FAIL === '1') PAGE.__failWrites = true; const r = await fn(); if (PAGE) PAGE.__failWrites = false;
    if (PAGE) { r.dialogs = await PAGE.evaluate(() => [...document.querySelectorAll('[role="dialog"],[role="alertdialog"]')].map(d => d.innerText.replace(/\s+/g, ' ').slice(0, 90))); for (let i = 0; i < 3; i++) { const ok = PAGE.getByRole('dialog').getByRole('button', { name: /^(OK|Close|Dismiss)$/ }); if (await ok.count()) { await ok.first().click().catch(() => {}); await PAGE.waitForTimeout(200); } } } results.push({ action: name, ...r }); console.log(name, JSON.stringify(r)); }
  catch (e) { results.push({ action: name, error: String(e.message).split('\n')[0] }); console.log(name, 'ERROR', String(e.message).split('\n')[0]); }
};
(async () => {
  const { b, p, net } = await H.open({ slowMs, slowGets });
  PAGE = p;
  const side = p.locator('[data-drone-sidebar-root="true"]').first();
  const droneRow = (n) => side.getByText(n, { exact: true }).first();
  const netSince = (t) => net.filter((n) => n.at >= t && n.method !== 'GET').map((n) => `${n.method} ${n.path.replace(/[0-9a-f-]{36}/g, ':id')} ${n.ms}ms`);
  const run = (name) => !only || only.includes(name);
  const failMode = process.env.FAIL === '1';
  // Failure mode: each write fails; dialogs that report it are dismissed between steps.
  const dismiss = async () => { for (let i = 0; i < 3; i++) { const ok = p.getByRole('dialog').getByRole('button', { name: /^(OK|Close|Dismiss)$/ }); if (await ok.count()) { await ok.first().click().catch(() => {}); await p.waitForTimeout(200); } } };
  await H.expand(p, 'Ungrouped');
  const T = await p.evaluate((REPO) => {
    const side = document.querySelector('[data-drone-sidebar-root="true"]');
    const units = [...side.querySelectorAll('[data-sidebar-drone-unit="true"]')].map(u => {
      const name = (u.querySelector('[data-sidebar-node-anchor-id]') || u).innerText.split('\n')[0].trim();
      const folder = u.closest('[data-sidebar-folder-node]');
      const fname = folder ? folder.innerText.split('\n')[0].trim() : '';
      const chats = [...u.querySelectorAll('[aria-label]')].map(e => e.getAttribute('aria-label')).filter(l => l.startsWith(name + ' / ')).map(l => l.slice(name.length + 3));
      return { name, fname, chats };
    }).filter(u => /^d\d{3}$/.test(u.name) && u.fname === REPO);
    const single = units.filter(u => u.chats.length === 0).map(u => u.name);
    const withChat1 = units.filter(u => u.chats.includes('chat-1')).map(u => u.name);
    return { single, withChat1 };
  }, REPO);
  console.log('targets', JSON.stringify({ single: T.single.slice(0, 8), withChat1: T.withChat1.slice(0, 3) }));
  const [tChat, tAway, tMove, tReA, tReC, tDel] = [T.single[0], T.single[1], T.single[2], T.single[3], T.single[6], T.single[7]];
  const tDelChat = T.withChat1[0];

  if (run('createChat') || run('draftAway')) await record('createChat', async () => {
    const t = Date.now();
    await droneRow(tChat).scrollIntoViewIfNeeded(); await droneRow(tChat).click({ button: 'right' });
    await p.getByRole('menuitem', { name: /^Create chat$/ }).waitFor();
    await H.arm(p, hasLabel(tChat + ' / Untitled'));
    await p.getByRole('menuitem', { name: /^Create chat$/ }).click();
    return { ...(await H.result(p, 'click')), net: netSince(t) };
  });
  if (run('draftAway')) await record('draftAway', async () => {
    const t = Date.now();
    await H.arm(p, noLabel(tChat + ' / Untitled'));
    await droneRow(tAway).click();
    return { ...(await H.result(p, 'click')), net: netSince(t) };
  });
  if (run('createGroup')) await record('createGroup', async () => {
    const t = Date.now(); const g = `Perf ${tag}`;
    await side.getByText(REPO, { exact: true }).first().click({ button: 'right' });
    await p.getByRole('menuitem', { name: /^New group$/ }).click();
    const input = p.locator('[data-sidebar-group-draft-input="true"], [aria-label="Group name"]').first();
    await input.waitFor(); await input.fill(g);
    await H.arm(p, `${SIDE} return !side.querySelector('[data-sidebar-group-draft-input="true"], input[aria-label="Group name"]') && [...side.querySelectorAll('[data-sidebar-folder-node]')].some(f => f.innerText.split('\\n')[0].trim().startsWith(${JSON.stringify(g)}));`);
    await p.keyboard.press('Enter');
    return { ...(await H.result(p, 'keydown')), net: netSince(t) };
  });
  if (run('moveToGroup')) await record('moveToGroup', async () => {
    const t = Date.now();
    await H.expand(p, 'Group 0');
    const src = droneRow(tMove);
    const dst = side.locator('[aria-expanded][aria-label^="Group 0"]').first();
    await p.setViewportSize({ width: 1600, height: 6000 }); await p.waitForTimeout(300);
    await src.scrollIntoViewIfNeeded();
    const sb = await src.boundingBox(); const db = await dst.boundingBox();
    await p.mouse.move(sb.x + 20, sb.y + sb.height / 2); await p.mouse.down();
    for (let i = 1; i <= 15; i++) { await p.mouse.move(sb.x + 20 + (db.x + 40 - sb.x - 20) * i / 15, sb.y + sb.height / 2 + (db.y + db.height / 2 - sb.y - sb.height / 2) * i / 15); await p.waitForTimeout(16); }
    await p.waitForTimeout(250);
    await H.arm(p, `${SIDE} const f = [...side.querySelectorAll('[data-sidebar-folder-node]')].find(f => f.innerText.split('\\n')[0].trim().startsWith('Group 0')); return !!f && [...f.querySelectorAll('[data-sidebar-drone-unit="true"]')].some(u => u.innerText.split('\\n')[0].trim() === ${JSON.stringify(tMove)});`);
    await p.mouse.up();
    const r = await H.result(p, 'pointerup');
    await p.setViewportSize({ width: 1600, height: 1000 });
    return { ...r, net: netSince(t) };
  });
  if (run('reorder')) await record('reorder', async () => {
    const t = Date.now();
    const a = droneRow(tReA); const c = droneRow(tReC);
    await c.scrollIntoViewIfNeeded();
    const ord = () => p.evaluate(([x, y]) => { const o = document.querySelector('[data-drone-sidebar-root="true"]').innerText.split('\n').map(s => s.trim()); return o.indexOf(y) < o.indexOf(x) ? `${y} above ${x}` : `${x} above ${y}`; }, [tReA, tReC]);
    const order0 = await ord();
    const ab = await a.boundingBox(); const cb = await c.boundingBox();
    await p.mouse.move(cb.x + 20, cb.y + cb.height / 2); await p.mouse.down();
    for (let i = 1; i <= 15; i++) { await p.mouse.move(cb.x + 20, cb.y + cb.height / 2 + ((ab.y + 2) - (cb.y + cb.height / 2)) * i / 15); await p.waitForTimeout(16); }
    await p.waitForTimeout(200);
    await H.arm(p, `const o = document.querySelector('[data-drone-sidebar-root="true"]').innerText.split('\\n').map(s => s.trim()); return o.indexOf(${JSON.stringify(tReC)}) < o.indexOf(${JSON.stringify(tReA)});`);
    await p.mouse.up();
    const r = await H.result(p, 'pointerup');
    return { ...r, order: `${order0} -> ${await ord()}`, net: netSince(t) };
  });
  if (run('deleteChat')) await record('deleteChat', async () => {
    const t = Date.now();
    await side.getByRole('button', { name: tDelChat + ' / chat-1' }).click();
    await p.keyboard.press('Delete');
    const confirm = p.getByRole('dialog').getByRole('button', { name: /^(Delete|Trash) chat$/ });
    await confirm.waitFor();
    await H.arm(p, noLabel(tDelChat + ' / chat-1'));
    await confirm.click();
    return { ...(await H.result(p, 'click')), net: netSince(t) };
  });
  if (run('deleteDrone')) await record('deleteDrone', async () => {
    const t = Date.now();
    await droneRow(tDel).scrollIntoViewIfNeeded(); await droneRow(tDel).click();
    await p.keyboard.press('Delete');
    const confirm = p.getByRole('dialog').getByRole('button', { name: /^(Delete|Trash) 1 drone$/ });
    await confirm.waitFor();
    await H.arm(p, `${SIDE} return ${droneText(tDel)}.length === 0;`);
    await confirm.click();
    return { ...(await H.result(p, 'click')), net: netSince(t) };
  });
  if (run('createDrone')) await record('createDrone', async () => {
    const t = Date.now();
    const before = await p.evaluate(() => [...document.querySelectorAll('[data-drone-sidebar-root="true"] [data-sidebar-drone-unit="true"]')].map(u => u.innerText.split('\n')[0].trim()).filter(n => /^Untitled/.test(n)).length);
    await side.getByText('Ungrouped', { exact: true }).first().click({ button: 'right' });
    await p.getByRole('menuitem', { name: /^New drone$/ }).click();
    await p.getByRole('button', { name: /^Container/ }).first().click().catch(() => {});
    await p.getByRole('menuitemradio', { name: /Host/ }).first().click().catch(async () => { await p.getByText(/^Host/).first().click().catch(() => {}); });
    await p.locator('textarea').first().fill('perf test drone');
    await H.arm(p, `${SIDE} return [...side.querySelectorAll('[data-sidebar-drone-unit="true"]')].map(u => u.innerText.split('\\n')[0].trim()).filter(n => /^Untitled/.test(n)).length > ${before};`);
    await p.locator('textarea').first().press('Enter');
    return { ...(await H.result(p, 'keydown', 30000)), net: netSince(t) };
  });
  if (process.env.OUT_DIR) require('fs').writeFileSync(`${process.env.OUT_DIR}/results-${slowMs}${process.env.FAIL === '1' ? '-fail' : ''}.json`, JSON.stringify(results, null, 1));
  await b.close();
})();
