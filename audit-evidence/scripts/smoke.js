const { scenario, api, save } = require('./lib');
(async () => {
  const s = await scenario('smoke', { members: 1, target: 50000 });
  const sum = await api('GET', `${s.base}/summary`, { token: s.admin.token });
  console.log(JSON.stringify(sum.json).slice(0, 600));
  save('00-smoke', { scenario: { workspaceId: s.workspaceId, containerId: s.containerId } });
})().catch((e) => { console.error(e); process.exit(1); });
