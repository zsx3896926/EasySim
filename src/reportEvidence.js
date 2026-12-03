const number = (value, digits = 2) => Number.isFinite(value) ? value.toFixed(digits) : null;
const reading = (value, unit, digits) => number(value, digits) === null ? null : `${number(value, digits)} ${unit}`;
const detail = (...values) => values.filter(Boolean).join(' / ') || '未记录';

export function buildReportEvidence({ run = {}, metrics, signoff, allRegAudit, bomCost, schematicDesignators = [] }) {
  const { evidenceInputs: input = {}, spice, pcbPhysics, powerTree, loopStability, si, emi, confidence, consistency } = run;
  const edge = powerTree?.edges?.[0];
  const byNode = spice?.op?.nodes || {};
  const opV = spice?.op?.converged && edge ? reading(byNode[edge.toRail.toUpperCase()], 'V', 4) : null;
  const hot = pcbPhysics?.thermal?.hotspots?.[0];
  const sourcePart = emi?.sourceSignal?.match(/^I\(([^()]+)\)$/i)?.[1];
  const sourceDes = schematicDesignators.find((des) => des.toUpperCase() === sourcePart?.toUpperCase())
    || (schematicDesignators.length === 0 && /^L[A-Z0-9_]+$/i.test(sourcePart || '') ? sourcePart : null);
  const inputRegulator = powerTree?.edges?.length === 1 ? edge : null;
  const stack = input.si;
  const row = (id, title, status, value, basis, next, des = null, workspace = 'SCH') => ({
    id, title, status: value == null && status === 'PASS' ? 'PENDING' : status,
    value: value ?? '未评估', basis, next, des, workspace,
  });
  const load = loopStability?.loadStep;
  const items = [
    row('op', '电源轨直流输出', opV ? 'INFO' : 'PENDING', opV && `${edge.toRail}: ${opV}`,
      detail('收敛的 SPICE 工作点，不是万用表读数', spice?.solverBackend, reading(input.spiceTemperatureC, '°C'), edge && `输入轨 ${edge.fromRail}`),
      '匹配输入电压和稳态负载，在指定输出测点用万用表核对。', edge?.des),
    row('thermal', '最高芯片结温', signoff.gates.thermal, reading(metrics.maxTjC, '°C'),
      detail('PCB 热网格与器件结温模型估算', hot?.des, hot?.powerSource && `热源 ${hot.powerSource}`, reading(hot?.powerW, 'W'),
        Number.isFinite(input.ambientC) && `环境 ${input.ambientC} °C`, reading(input.convectionH, 'W/m²K'), reading(input.copperOz, 'oz')),
      '在同等负载、环境和安装方向下测局部 PCB 温升；板温或外壳温度都不是结温。', hot?.des, 'PCB'),
    row('loop', '环路稳定性', signoff.gates.loop,
      allRegAudit?.regulators?.length ? `${allRegAudit.passCount}/${allRegAudit.regulators.length} 路通过` : reading(metrics.phaseMarginDeg, '°'),
      detail('小信号环路仿真', allRegAudit?.regulators?.length ? '全板单独复核' : loopStability?.solverBackend || '行为级环路模型',
        reading(loopStability?.gainMarginDb, 'dB') && `增益裕量 ${reading(loopStability.gainMarginDb, 'dB')}`),
      '确认反馈和补偿元件的真实值，在对应负载下复核环路。', loopStability?.regulatorDes || null),
    row('loadStep', '输出负载阶跃跌落', Number.isFinite(load?.droopMv) ? 'INFO' : 'PENDING', reading(load?.droopMv, 'mV'),
      detail('提取器件与平均模型，不是开关尖峰实测', load?.solverBackend,
        Number.isFinite(load?.vinV) && `输入 ${load.vinV} V`, Number.isFinite(load?.iHighA) && `${load.iLowA} → ${load.iHighA} A`,
        Number.isFinite(load?.riseUs) && `上升沿 ${load.riseUs} µs`),
      '用电子负载重现阶跃，用示波器记录同一输出节点。', loopStability?.regulatorDes || null),
    row('si', '层叠阻抗匹配', signoff.gates.si, reading(metrics.siMismatchPct, '%'),
      detail('基于层叠与截面的模型计算', stack?.stackupId, stack?.mode, reading(stack?.traceWidthMm, 'mm 线宽'),
        reading(stack?.traceGapMm, 'mm 间距'), reading(si?.results?.zTargetOhm, 'Ω 目标')),
      '核对实际板厂层叠、材料和线宽线距；需要时测阻抗测试条。'),
    row('emi', '传导 EMI 裕量', signoff.emi, reading(metrics.emiMarginDb, 'dB'),
      detail('模型预扫，不是 EMC 合规检测', emi?.method, emi?.sourceSignal, Number.isFinite(emi?.fftBinsUsed) && `${emi.fftBinsUsed} 个 FFT 频点`,
        reading(emi?.peakFreqKhz, 'kHz 最差点', 1), reading(emi?.peakDbuv, 'dBµV 模型幅度')),
      '优先复核输入回路及滤波器，在相同工况下做传导预扫。', sourceDes || inputRegulator?.des || null),
    row('bom', '立创基础库覆盖', signoff.gates.bom, bomCost?.totalCount > 0 ? reading(bomCost.basicRatioPct, '%', 0) : null,
      '本地 BOM 与器件库估算；不代表实时库存或订单报价。', '下单前复核 C 编号、库类别及实际库存。'),
    row('confidence', '仿真可信度', signoff.gates.conf, reading(confidence?.score, '/ 100', 0),
      '内部模型质量和输入完整性评分，不是板级准确率。', '补充模型参数与实测，并逐项核对自洽性告警。'),
  ];
  for (const finding of consistency?.findings || []) {
    items.push(row(finding.id, finding.message, finding.severity, finding.evidence || '参见工程说明',
      '物理域自洽性检查，不是实测。', finding.recommendation || finding.suggestion || '核查模型与原理图。', finding.des));
  }
  for (const check of run.dfmChecks || []) {
    items.push(row(check.id, check.title, check.status, check.measured,
      '规则检查或仿真结果，不是实测。', check.detail || '核对制造输入。'));
  }
  return items;
}

export const evidenceDisclaimer = '仅供投板前工程检查；本报告未关联实板测试，不可作为硬件签核。';
export const evidenceStatusLabels = { PASS: '达标', WARN: '待核查', CRITICAL: '未达标', FAIL: '未达标', PENDING: '未评估', INFO: '模型参考' };

export const buckStatusLabels = {
  awaitingMeasurement: '\u5f85\u5b9e\u6d4b', notComparable: '\u4e0d\u53ef\u6bd4',
  withinTolerance: '\u5bb9\u5dee\u5185', outsideTolerance: '\u8d85\u51fa\u5bb9\u5dee',
};

export function describeBuckRow(row) {
  const conditionUnits = { vinV: 'V', loadA: 'A', lowA: 'A', highA: 'A', ambientC: '°C', riseUs: 'µs', holdUs: 'µs' };
  const describe = (conditions) => Object.entries(conditionUnits)
    .filter(([key]) => Number.isFinite(conditions?.[key]))
    .map(([key, unit]) => `${key}=${conditions[key]} ${unit}`).join(', ');
  const modelConditions = describe(row.conditions);
  const measuredConditions = describe(row.evidence?.conditions);
  return [
    `${row.quantity}：模拟 ${row.simulated ?? '未评估'}，用户记录 ${row.measured ?? '未实测'} ${row.unit}；${buckStatusLabels[row.status]}。`,
    modelConditions && `模型工况：${modelConditions}。`,
    measuredConditions && `记录工况：${measuredConditions}。`,
    Number.isFinite(row.tolerance) && `比较容差：±${row.tolerance} ${row.unit}。`,
    row.mismatches.length > 0 && `不匹配：${row.mismatches.join(', ')}。`,
  ].filter(Boolean).join(' ');
}

const triagePriority = { CRITICAL: 0, FAIL: 0, WARN: 1, PENDING: 2 };

export function splitEvidence(items) {
  return {
    attention: items.filter(({ status }) => Object.hasOwn(triagePriority, status))
      .sort((a, b) => triagePriority[a.status] - triagePriority[b.status]),
    other: items.filter(({ status }) => !Object.hasOwn(triagePriority, status)),
  };
}

export function compareBaseline({ before, after, unit, betterLower }) {
  const format = (value) => reading(value, unit) ?? '未评估';
  const valid = Number.isFinite(before) && Number.isFinite(after);
  const delta = valid ? Number((after - before).toFixed(2)) : null;
  return {
    before: format(before), after: format(after),
    change: delta === null ? '不可比较' : delta === 0 ? '无变化' : `${delta > 0 ? '+' : ''}${delta.toFixed(2)} ${unit}`,
    trend: !delta ? 'neutral' : (betterLower ? delta < 0 : delta > 0) ? 'improved' : 'regressed',
  };
}

const hashValid = (hash) => typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash);
const nonempty = (value) => typeof value === 'string' && value.trim().length > 0;
const thermalInputs = { ambientC: '环境温度', spiceTemperatureC: 'SPICE 温度', convectionH: '对流系数', copperOz: '铜厚' };
const expectedQuantities = { voutV: 'V', droopMv: 'mV', pcbRiseC: 'degC' };
const sameLoads = (a, b) => JSON.stringify(Object.entries(a || {}).sort()) === JSON.stringify(Object.entries(b || {}).sort());

export function diagnoseBuckReport(record, sourceSha, model) {
  const problem = (code, message) => ({ code, message });
  if (!record || record.kind !== 'easysim-buck-bench' || record.schemaVersion !== 1 || record.hardwareSignoff !== false
      || !hashValid(record.boardSha256) || !hashValid(record.netlistSha256) || !record.modelInputs
      || record.netlistSha256 !== record.modelInputs.netlistSha256 || !hashValid(record.modelInputs.geometrySha256)) {
    return problem('schema', '不是有效的 EasySim Buck 对照报告。请使用台架对照命令生成的 report.json。');
  }
  const rows = record.rows;
  const rowsValid = Array.isArray(rows) && rows.length === 3
    && new Set(rows.map((row) => row?.quantity)).size === 3
    && rows.every((row) => row && Object.hasOwn(expectedQuantities, row.quantity) && row.unit === expectedQuantities[row.quantity]
      && (row.simulated === null || Number.isFinite(row.simulated)) && Array.isArray(row.mismatches) && row.mismatches.every((s) => typeof s === 'string')
      && Object.hasOwn(buckStatusLabels, row.status) && (row.status === 'awaitingMeasurement'
        ? row.measured === null
        : Number.isFinite(row.measured) && hashValid(row.evidence?.artifactSha256)
          && ['instrument', 'location', 'artifact'].every((key) => nonempty(row.evidence?.[key]))));
  if (!rowsValid) return problem('rows', '报告的测量项、单位或原始记录索引不完整。');
  if (!rows.some((row) => Number.isFinite(row.measured))) return problem('awaiting', '这份报告只有仿真结果，尚未录入实测。');
  if (![record.boardUnit, record.recordedAt, record.regulator].every(nonempty)) return problem('record', '台架记录缺少板号、采集时间或稳压器位号。');
  if (!hashValid(sourceSha) || !model) return problem('simulation', '请先导入对应 .epro2 并完成当前工况的联仿。');
  if (record.boardSha256 !== sourceSha) return problem('board', '工程版本不匹配：请导入生成对照报告时使用的 .epro2。');
  if (record.netlistSha256 !== model.netlistSha256) return problem('netlist', '仿真网表不匹配：请恢复报告所用网表，或用当前网表重新生成对照。');
  if (record.modelInputs.geometrySha256 !== model.geometrySha256) return problem('geometry', 'PCB、原理图或 BOM 不匹配：请确认当前工程有无改动。');
  if (model.vendorLibrarySha256 === undefined || record.modelInputs.vendorLibrarySha256 !== model.vendorLibrarySha256) {
    return problem('vendor', '器件模型库不匹配：请加载生成报告时使用的模型库。');
  }
  const changed = Object.entries(thermalInputs).filter(([key]) => !Number.isFinite(model[key]) || model[key] !== record.modelInputs[key]);
  if (changed.length) return problem('thermal', `热环境不匹配：${changed.map(([key, label]) => `${label}（报告 ${record.modelInputs[key] ?? '未记录'} / 当前 ${model[key] ?? '未记录'}）`).join('、')}。`);
  if (!sameLoads(record.modelInputs.railLoadsW, model.railLoadsW)) return problem('loads', '电源轨负载不匹配：请核对功耗表或恢复默认负载。');
  return null;
}

export function matchBuckReport(record, sourceSha, model) {
  return diagnoseBuckReport(record, sourceSha, model) === null;
}
