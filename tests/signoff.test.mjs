import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assessSignoff, signoffMetrics } from '../src/signoffStatus.js';
import { buildReportEvidence, evidenceDisclaimer, matchBuckReport, diagnoseBuckReport, compareBaseline, splitEvidence } from '../src/reportEvidence.js';

const fixture = {
  pcbPhysics: { thermal: { maxJunctionC: 55 } }, siResult: { results: { mismatchPct: 0 } },
  loopStability: { phaseMarginDeg: 61, status: 'PASS' }, bomCost: { basicRatioPct: 90, totalCostCny: 0, totalCount: 1 },
  emiResult: { marginDb: 8, status: 'PASS' }, confidence: { score: 85 }, consistency: { findings: [] }, dfmChecks: [{ status: 'PASS' }],
};
function assess(overrides = {}) {
  const data = { ...fixture, ...overrides };
  return assessSignoff({ ...data, metrics: signoffMetrics(data) });
}

test('only complete, clean checks pass; an actual zero remains a valid metric', () => {
  assert.equal(assess().status, 'PASS');
  assert.equal(assess().passCount, 5);
  assert.equal(signoffMetrics(fixture).bomCostCny, 0);
  assert.equal(assess({ dfmChecks: [] }).status, 'PENDING');
  assert.equal(assess({ consistency: null }).status, 'PENDING');
  assert.equal(assess({ loopStability: null, allRegAudit: { regulators: [] } }).gates.loop, 'PENDING');
  assert.equal(assess({ bomCost: { basicRatioPct: 100, totalCount: 0 } }).gates.bom, 'PENDING');
});

test('EMI risk and consistency findings prevent a clean verdict', () => {
  assert.equal(assess({ consistency: { findings: [{ severity: 'WARN' }] } }).status, 'WARN');
  assert.equal(assess({ emiResult: { marginDb: -1, status: 'PASS' } }).status, 'CRITICAL');
  assert.equal(assess({ loopStability: { phaseMarginDeg: 60, status: 'WARN' } }).gates.loop, 'WARN');
});

test('EMI evidence ties model result to its inputs and never claims hardware verification', () => {
  const emi = { marginDb: -6.69, status: 'CRITICAL', sourceSignal: 'I(L1)', method: 'LISN-FFT-Coupled', fftBinsUsed: 15, peakFreqKhz: 190 };
  const metrics = signoffMetrics({ ...fixture, emiResult: emi });
  const evidence = buildReportEvidence({ run: { emi }, metrics, signoff: assess({ emiResult: emi }), bomCost: fixture.bomCost });
  const row = evidence.find((item) => item.id === 'emi');
  assert.equal(row.value, '-6.69 dB');
  assert.equal(row.status, 'CRITICAL');
  assert.match(row.basis, /LISN-FFT-Coupled.*I\(L1\).*190/);
  assert.equal(row.des, 'L1');
  assert.equal(evidence.find((item) => item.id === 'op').status, 'PENDING');
  assert.match(evidenceDisclaimer, /\u672a\u5173\u8054\u5b9e\u677f\u6d4b\u8bd5/);
});

const boardSha = 'a'.repeat(64);
const model = {
  netlistSha256: 'b'.repeat(64), geometrySha256: 'c'.repeat(64), vendorLibrarySha256: 'd'.repeat(64),
  ambientC: 25, spiceTemperatureC: 27, convectionH: 10, copperOz: 1, railLoadsW: { VOUT: 5, VIN: 0 },
};
function buckReport() {
  return {
    kind: 'easysim-buck-bench', schemaVersion: 1, hardwareSignoff: false,
    boardSha256: boardSha, netlistSha256: model.netlistSha256, modelInputs: structuredClone(model),
    boardUnit: 'synthetic unit test only', regulator: 'U1', recordedAt: '2026-12-03T01:00:00Z',
    rows: [
      { quantity: 'voutV', unit: 'V', simulated: 4.99, measured: 5, status: 'withinTolerance', mismatches: [],
        evidence: { instrument: 'synthetic', location: 'VOUT', artifact: 'test.csv', artifactSha256: 'e'.repeat(64) } },
      { quantity: 'droopMv', unit: 'mV', simulated: 61, measured: null, status: 'awaitingMeasurement', mismatches: [] },
      { quantity: 'pcbRiseC', unit: 'degC', simulated: null, measured: null, status: 'awaitingMeasurement', mismatches: [] },
    ],
  };
}

test('Buck attachment matches the board and current model, independent of rail-load key order', () => {
  const report = buckReport();
  assert.equal(matchBuckReport(report, boardSha, { ...model, railLoadsW: { VIN: 0, VOUT: 5 } }), true);
  assert.equal(matchBuckReport(report, '0'.repeat(64), model), false);
  for (const [key, value] of Object.entries({ ...model, railLoadsW: { VOUT: 6, VIN: 0 } })) {
    const changed = typeof value === 'string' ? 'f'.repeat(64) : typeof value === 'number' ? value + 1 : value;
    assert.equal(matchBuckReport(report, boardSha, { ...model, [key]: changed }), false, key);
  }
});

test('Buck attachment does not misrepresent an empty or invalid report as measured evidence', () => {
  const pending = buckReport();
  pending.rows[0] = { quantity: 'voutV', unit: 'V', simulated: 4.99, measured: null, status: 'awaitingMeasurement', mismatches: [] };
  assert.equal(matchBuckReport(pending, boardSha, model), false);
  assert.equal(matchBuckReport({ ...buckReport(), schemaVersion: 2 }, boardSha, model), false);
  assert.equal(matchBuckReport({ ...buckReport(), hardwareSignoff: true }, boardSha, model), false);
  const incomplete = buckReport();
  delete incomplete.rows[0].evidence.artifactSha256;
  assert.equal(matchBuckReport(incomplete, boardSha, model), false);
});


test('baseline comparisons distinguish zero, tiny deltas, and missing input', () => {
  const params = { unit: 'mV', betterLower: true };
  assert.deepEqual(compareBaseline({ ...params, before: null, after: 0 }), {
    before: '未评估', after: '0.00 mV', change: '不可比较', trend: 'neutral',
  });
  assert.equal(compareBaseline({ ...params, before: 1, after: Infinity }).change, '不可比较');
  assert.equal(compareBaseline({ ...params, before: 2, after: 0 }).trend, 'improved');
  assert.equal(compareBaseline({ ...params, before: 0, after: 1 }).trend, 'regressed');
  assert.equal(compareBaseline({ ...params, before: 0, after: 0.0001 }).change, '无变化');
});

test('triage prioritizes failures, warnings and missing input over pass and reference rows', () => {
  const statuses = ['WARN', 'PASS', 'PENDING', 'FAIL', 'INFO', 'CRITICAL'];
  const groups = splitEvidence(statuses.map((status) => ({ status })));
  assert.deepEqual(groups.attention.map((row) => row.status), ['FAIL', 'CRITICAL', 'WARN', 'PENDING']);
  assert.deepEqual(groups.other.map((row) => row.status), ['PASS', 'INFO']);
});

test('Buck diagnosis makes each mismatch actionable', () => {
  const report = buckReport();
  assert.equal(diagnoseBuckReport(report, boardSha, model), null);
  assert.equal(diagnoseBuckReport(report, boardSha, null).code, 'simulation');
  assert.equal(diagnoseBuckReport(report, '0'.repeat(64), model).code, 'board');
  assert.equal(diagnoseBuckReport(report, boardSha, { ...model, netlistSha256: '0'.repeat(64) }).code, 'netlist');
  assert.equal(diagnoseBuckReport(report, boardSha, { ...model, geometrySha256: '0'.repeat(64) }).code, 'geometry');
  assert.equal(diagnoseBuckReport(report, boardSha, { ...model, vendorLibrarySha256: null }).code, 'vendor');
  const thermal = diagnoseBuckReport(report, boardSha, { ...model, ambientC: 45, copperOz: 2 });
  assert.equal(thermal.code, 'thermal');
  assert.match(thermal.message, /环境温度.*25.*45.*铜厚/);
  assert.equal(diagnoseBuckReport(report, boardSha, { ...model, railLoadsW: {} }).code, 'loads');
});
