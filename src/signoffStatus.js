export function signoffMetrics({ spiceOp, pcbPhysics, siResult, emiResult, loopStability, bomCost }) {
  return {
    maxTjC: pcbPhysics?.thermal?.maxJunctionC ?? null,
    totalPowerMw: Number.isFinite(spiceOp?.totalPowerW) ? spiceOp.totalPowerW * 1000 : null,
    pdnPeakZOhm: pcbPhysics?.pdnImpedance?.peakZOhm ?? null,
    siMismatchPct: siResult?.results?.mismatchPct ?? null,
    emiMarginDb: emiResult?.marginDb ?? null,
    phaseMarginDeg: loopStability?.supported === false ? null : loopStability?.phaseMarginDeg ?? null,
    bomCostCny: bomCost?.totalCount > 0 ? bomCost.totalCostCny ?? null : null,
  };
}

const statusOf = (value) => value === 'FAIL' ? 'CRITICAL' :
  ['PASS', 'WARN', 'CRITICAL'].includes(value) ? value : 'PENDING';

function combineStatuses(statuses) {
  return ['CRITICAL', 'WARN', 'PENDING'].find((status) => statuses.includes(status)) || 'PASS';
}

export function assessSignoff({ metrics, dfmChecks, bomCost, loopStability, allRegAudit, confidence, consistency, emiResult }) {
  const { maxTjC, phaseMarginDeg, siMismatchPct, emiMarginDb } = metrics;
  const numberStatus = (value, isPass, isWarn = () => false) => !Number.isFinite(value) ? 'PENDING' :
    isPass(value) ? 'PASS' : isWarn(value) ? 'WARN' : 'CRITICAL';
  const regulators = allRegAudit?.regulators;
  const loop = Array.isArray(regulators) && regulators.length > 0
    ? combineStatuses(regulators.map((regulator) => statusOf(regulator.status)))
    : combineStatuses([
        numberStatus(phaseMarginDeg, (v) => v >= 45, (v) => v >= 30),
        statusOf(loopStability?.status),
      ]);
  const gates = {
    thermal: numberStatus(maxTjC, (v) => v <= 95, (v) => v <= 105),
    loop,
    si: numberStatus(siMismatchPct, (v) => Math.abs(v) <= 5, (v) => Math.abs(v) <= 10),
    bom: numberStatus(bomCost?.totalCount > 0 ? bomCost.basicRatioPct : null, (v) => v >= 75, () => true),
    conf: numberStatus(confidence?.score, (v) => v >= 70, (v) => v >= 50),
  };
  const findings = Array.isArray(consistency?.findings) ? consistency.findings : null;
  const emi = combineStatuses([
    numberStatus(emiMarginDb, (v) => v >= 0),
    statusOf(emiResult?.status),
  ]);
  const checklist = Object.values(gates);
  const checks = [
    ...checklist,
    ...(Array.isArray(dfmChecks) && dfmChecks.length ? dfmChecks.map((check) => statusOf(check.status)) : ['PENDING']),
    ...(findings ? findings.filter((f) => f.severity !== 'INFO').map((f) => statusOf(f.severity)) : ['PENDING']),
    emi,
  ];
  return {
    gates,
    emi,
    status: combineStatuses(checks),
    passCount: checklist.filter((status) => status === 'PASS').length,
    pendingCount: checklist.filter((status) => status === 'PENDING').length,
    checklistStatus: combineStatuses(checklist),
    checklistComplete: checklist.every((status) => status !== 'PENDING'),
    missingCount: checks.filter((status) => status === 'PENDING').length,
    issueCount: checks.filter((status) => status === 'WARN' || status === 'CRITICAL').length,
  };
}
