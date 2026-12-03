import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const child = spawn(process.execPath, ['server/index.mjs', '--prod'], {
  cwd: root,
  env: { ...process.env, EASYSIM_OFFLINE: '1', EASYSIM_API_PORT: '0', PYTHONUTF8: '1' },
  stdio: ['ignore', 'pipe', 'inherit'],
});
const lines = createInterface({ input: child.stdout });
const ready = new Promise((resolve, reject) => {
  const watchdog = setTimeout(() => reject(new Error('Production server did not become ready')), 30_000);
  lines.on('line', (line) => {
    const url = line.match(/Backend ready at (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
    if (url) { clearTimeout(watchdog); resolve(url); }
  });
  child.on('error', (err) => { clearTimeout(watchdog); reject(err); });
  child.on('exit', (code) => { clearTimeout(watchdog); reject(new Error(`Server exited: ${code}`)); });
});
try {
  const base = await ready;
  const get = (suffix, opts = {}) => fetch(base + suffix, { signal: AbortSignal.timeout(40_000), ...opts });
  const json = async (suffix, body) => {
    const response = await get(suffix, body ? {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    } : {});
    assert.ok(response.ok, `${suffix}: ${response.status} ${response.statusText}`);
    return response.json();
  };
  const page = await get('/');
  assert.ok(page.ok);
  const script = (await page.text()).match(/src="(\/assets\/[^" ]+\.js)"/)?.[1];
  assert.ok(script);
  assert.ok((await get(script)).ok, 'production JS bundle');
  const health = await json('/api/health');
  assert.equal(health.ok, true);
  assert.equal(health.gateway.configured, false);
  assert.equal(health.gateway.source, 'offline');
  assert.equal(health.ngspice.available, true);
  const { localCandidates } = await json('/api/projects');
  assert.ok(localCandidates.some((c) => c.name === 'EasySim-Synthetic-Buck.epro2'));
  for (const name of ['JLC-RC-LowPass-Demo.epro2', 'EasySim-Synthetic-Buck.epro2']) {
    const { project } = await json('/api/import/path', { path: path.join(root, 'samples', name) });
    assert.ok(project.sheets.length && project.bom.length);
    const sim = await json('/api/simulate/full', { projectId: project.id });
    assert.equal(sim.spice.op.converged, true);
    assert.ok(sim.spice.tran && sim.spice.ac && sim.pcbPhysics && sim.si);
    assert.match(sim.evidenceInputs.netlistSha256, /^[a-f0-9]{64}$/);
    if (name.includes('Buck')) {
      const browserRun = await json('/api/simulate/full', { project });
      assert.equal(browserRun.evidenceInputs.geometrySha256, sim.evidenceInputs.geometrySha256,
        'Imported project must retain the same fingerprint after a JavaScript JSON round trip');
      assert.ok(sim.powerTree.edges.some((edge) => edge.des === 'U1' && edge.toRail === 'VOUT'));
      assert.ok(Math.abs(sim.spice.op.nodes.VOUT - 5) < 0.05);
      assert.ok(sim.loopStability.loadStep?.supported);
      assert.ok(sim.pcbPhysics.thermal.hotspots.some((hot) => hot.des === 'U1' && Number.isFinite(hot.tBoardC)));
    }
    console.log(`${name}: imported and simulated`);
  }
  const benchmark = await json('/api/benchmark/run?baseline=1');
  assert.equal(benchmark.failCount, 0);
  assert.equal(benchmark.passCount, 9);
  assert.equal(benchmark.cases.filter((c) => c.skipped).length, 0);
  console.log('Offline production smoke: both fixtures, model provenance, and 9/9 solver benchmarks passed.');
} finally {
  lines.close();
  child.kill();
}
