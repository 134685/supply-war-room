// test_core_parity.js —— 校验 JS 计算核心与 Python 引擎口径一致
// 运行：node scripts/test_core_parity.js
const fs = require("fs");
const path = require("path");
const BASE = path.dirname(__dirname);
global.window = {};
require(path.join(BASE, "js", "data.js"));
require(path.join(BASE, "js", "core.js"));
const C = window.BOARD_CORE;
const B = window.BOARD;
const DER = B.derived;

const live = C.recompute(B.cm);
let fails = 0;
function check(name, ok, detail) {
  if (!ok) { fails++; console.log(`[FAIL] ${name} ${detail || ""}`); }
}

// 1) TCO 逐项一致（容差 0.01 元）
for (const r of live.rels) {
  const base = r.d.tco;
  for (const k of ["landed_price", "freight", "holding", "quality", "terms_benefit", "tco"]) {
    const a = r.tco[k], b = base[k];
    check(`TCO ${r.rel.material_id}/${r.rel.supplier_id}.${k}`, Math.abs(a - b) < 0.011, `${a} vs ${b}`);
  }
}
// 2) QCDS 分数与等级一致
for (const r of live.rels) {
  const bs = r.d.score;
  check(`score ${r.rel.material_id}/${r.rel.supplier_id}`, r.score.weighted === bs.weighted && r.score.grade === bs.grade,
    `${r.score.weighted}/${r.score.grade} vs ${bs.weighted}/${bs.grade}`);
}
// 3) 份额建议一致
for (const mid of Object.keys(live.materials)) {
  const a = live.materials[mid].allocation, b = DER.materials[mid].allocation;
  const sa = a.allocations.map(x => x.supplier_id + ":" + x.share).sort().join(",");
  const sb = b.allocations.map(x => x.supplier_id + ":" + x.share).sort().join(",");
  check(`alloc ${mid}`, sa === sb && Math.abs(a.gap - b.gap) < 1e-6, `${sa} | gap ${a.gap} vs ${sb} | gap ${b.gap}`);
}
// 4) 系数扰动后 TCO 确实变化（实时重算有效）
const pert = C.recompute(Object.assign({}, B.cm, { truck_rate_9_6m: B.cm.truck_rate_9_6m * 1.2 }));
const r0 = live.rels.find(r => r.rel.material_id === "M04" && r.rel.supplier_id === "SUP03");
const r1 = pert.rels.find(r => r.rel.material_id === "M04" && r.rel.supplier_id === "SUP03");
check("系数扰动生效", r1.tco.tco > r0.tco.tco, `${r0.tco.tco} -> ${r1.tco.tco}`);

// 5) 断供模拟 / 需求驱动：与 Python 引擎用例逐字段比对（data/sim_cases.json）
function deepDiff(a, b, path, out) {
  if (out.length >= 8) return;
  if (typeof a === "number" && typeof b === "number") {
    if (Math.abs(a - b) > 1e-9) out.push(`${path}: JS ${a} vs PY ${b}`);
    return;
  }
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") {
    if (a !== b) out.push(`${path}: JS ${JSON.stringify(a)} vs PY ${JSON.stringify(b)}`);
    return;
  }
  if (Array.isArray(a) !== Array.isArray(b)) { out.push(`${path}: 类型不一致`); return; }
  if (Array.isArray(a)) {
    if (a.length !== b.length) { out.push(`${path}: 长度 ${a.length} vs ${b.length}`); return; }
    a.forEach((x, i) => deepDiff(x, b[i], `${path}[${i}]`, out));
    return;
  }
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) deepDiff(a[k], b[k], `${path}.${k}`, out);
}
const cases = JSON.parse(fs.readFileSync(path.join(BASE, "data", "sim_cases.json"), "utf-8"));
cases.sim.forEach((c, i) => {
  const t = c.input.target;
  const js = C.simulateDisruption(t, c.input.days, c.input.event, B.cm);
  const diffs = [];
  deepDiff(js, c.result, "sim", diffs);
  check(`断供用例${i + 1} ${t.type}:${t.id} ${c.input.days}天 ${c.input.event}`, diffs.length === 0, diffs.join(" | "));
});
cases.req.forEach((c, i) => {
  const p = c.input;
  const js = C.evaluateRequirement(p.mid, p.weights, p.qty, p.arrival_days, p.cert_required, p.label);
  const diffs = [];
  deepDiff(js, c.result, "req", diffs);
  check(`需求用例${i + 1} ${p.mid} ${p.label}`, diffs.length === 0, diffs.join(" | "));
});

console.log(fails === 0 ? "JS↔Python 口径一致性：全部通过 ✔" : `一致性检查失败 ${fails} 项`);
process.exit(fails ? 1 : 0);
