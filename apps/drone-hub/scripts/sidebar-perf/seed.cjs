#!/usr/bin/env node
// Seeds an isolated Hub to about a busy real one: chats skewed like a real hub (one drone with 50),
// up to ten groups in the middle of the list, the rest ungrouped. Drones are created with the CLI (host runtime) by run.sh.
const U = process.env.HUB_URL;
const req = async (path, body) => {
  const r = await fetch(U + path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${path}: ${r.status} ${await r.text()}`);
  return r.json();
};
(async () => {
  const listed = await req('/api/drones');
  const drones = (listed.drones ?? listed).slice().sort((a, b) => a.name.localeCompare(b.name));
  const plan = [];
  drones.forEach((drone, i) => {
    const n = i === 0 ? 50 : i === 1 ? 19 : i === 2 ? 14 : i % 3 === 0 ? 2 : 1;
    for (const name of ['default', ...Array.from({ length: n - 1 }, (_, k) => `chat-${k + 1}`)]) plan.push([drone.id, name]);
  });
  for (let i = 0; i < plan.length; i += 8) {
    await Promise.all(plan.slice(i, i + 8).map(([id, name]) => req(`/api/drones/${id}/chats`, { name })));
  }
  // Groups take the middle of the list; the first 10 and the last 40 stay ungrouped for the scenarios.
  const grouped = drones.slice(10, Math.max(10, drones.length - 40));
  const size = Math.ceil(grouped.length / 10);
  let groups = 0;
  for (let g = 0; g < 10 && size > 0; g++) {
    const ids = grouped.slice(g * size, (g + 1) * size).map((d) => d.id);
    if (ids.length === 0) break;
    await req('/api/drones/group-set', { droneIds: ids, group: `Group ${g}` });
    groups += 1;
  }
  // One drone outside any repository, so the sidebar has its "Ungrouped" folder (create drone uses it).
  await req('/api/drones', { name: 'loose', runtime: 'host', repoPath: '' }).catch((error) => console.warn('loose drone:', error.message));
  console.log(`seeded ${drones.length} drones, ${plan.length} chats, ${groups} groups`);
})().catch((error) => { console.error(error); process.exit(1); });
