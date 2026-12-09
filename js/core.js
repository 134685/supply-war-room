/* ------------------------------------------------------------------
 * Supply War Room · 供应链战情室 —— B300 整机供应链沙盘
 * © 2026 H-N（GitHub: 134685）· 保留所有权利
 * 作品集展示仓库，仅供查看与学习；再分发、商用需作者书面许可（见 LICENSE）。
 * 仓库指纹：SWR-134685-HN-20261211-a7f3
 * 若在其他仓库/作品里看到本指纹或上述署名，说明内容源自本仓库。
 * ------------------------------------------------------------------ */
/* core.js —— 纯计算核心（无 DOM 依赖，可在 Node 中校验与 Python 引擎的一致性）
 * 口径镜像 scripts/engine.py：TCO / QCDS / 硬门槛 / 份额分配。
 */
window.BOARD_CORE = (function () {
  "use strict";
  // 仓库指纹：本字符串只应出现在 134685/Supply-War-Room 这一处，被抄时用于举证（同 index.html 的 meta[name=swr-signature]）
  const SWR_SIGNATURE = "SWR-134685-HN-20261211-a7f3";
  const B = window.BOARD;
  const DER = B.derived;
  const SC = B.sc;

  const SUP = {}, MAT = {}, ROUTE = {}, INV = {}, DREL = {};
  B.suppliers.forEach(s => SUP[s.supplier_id] = s);
  B.materials.forEach(m => MAT[m.material_id] = m);
  B.routes.forEach(r => ROUTE[r.material_id + "|" + r.supplier_id] = r);
  B.inventory.forEach(i => INV[i.material_id] = i);
  DER.relations.forEach(r => DREL[r.material_id + "|" + r.supplier_id] = r);
  const SITE = B.sites[0];

  function normProv(n) {
    return n.replace(/(壮族|回族|维吾尔)?自治区|省|市|特别行政区/g, "");
  }

  function computeTCO(rel, mat, sup, route, inv, cm) {
    const price = rel.unit_price * rel.fx_rate;
    const landed = price * (1 + cm.tariff_rate);
    let freight;
    const monthly = mat.annual_demand * rel.allocated_share / 12;
    if (sup.province === "海外") {
      freight = cm.overseas_freight_per_unit;
    } else if (mat.transport_mode === "零担") {
      const eff = Math.max(rel.moq, monthly, 1);
      const shipment = Math.max(cm.ltl_min_charge, eff * mat.unit_weight_kg * route.distance_km * cm.ltl_rate_kg_km);
      freight = shipment / eff;
    } else {
      const rate = route.truck_type === "4.2m厢车" ? cm.truck_rate_4_2m : cm.truck_rate_9_6m;
      let trip = rate * route.distance_km * 2;
      if (route.distance_km < 100) trip += cm.load_fee_under_100km;
      const eff = Math.min(route.load_qty_per_trip, Math.max(rel.moq, monthly, 1));
      freight = trip / eff;
    }
    const hr = cm.high_tech_materials.includes(mat.material_id) ? cm.holding_rate_high_tech : cm.holding_rate_commodity;
    const safetyDays = inv.daily_usage ? inv.safety_stock / inv.daily_usage : 0;
    const pipeline = rel.promised_lead_weeks * 7;
    const holding = price * hr * (pipeline + safetyDays) / 365;
    const d = DREL[rel.material_id + "|" + rel.supplier_id];
    const defect = (d && d.metrics.defect_rate) || 0;
    let uq = cm.quality_rework + cm.quality_return_logistics;
    if (mat.criticality === "A") uq += cm.quality_critical_incident;
    const quality = defect * uq;
    const terms = -(sup.payment_terms_days / 365) * cm.capital_cost_rate * price;
    return {
      landed_price: landed, freight, holding, quality, terms_benefit: terms,
      tco: landed + freight + holding + quality + terms, transit_days: pipeline
    };
  }

  function segScore(v, segs, lowerBetter = true) {
    for (const [t, s] of segs) {
      if (lowerBetter ? v <= t : v >= t) return s;
    }
    return segs[segs.length - 1][1];
  }

  // half-up 舍入（与 engine.py 的 r1 逐位一致：Math.round(y) === floor(y+0.5)）
  function pyRound1(x) {
    return Math.round(x * 10) / 10;
  }

  function scoreQCDS(metrics, premium, sup, rel) {
    if (!metrics || metrics.n_lines === 0)
      return { Q: null, C: null, D: null, S: null, weighted: null, grade: "未评价", gate_hits: ["无成交记录，绩效不可评"] };
    const Q = segScore(metrics.defect_rate, SC.q_segments);
    const D = segScore(metrics.otif, SC.d_segments_otif, false);
    const S = segScore(sup.after_sales_hours, SC.s_segments_hours);
    const C = segScore(premium, SC.c_segments_premium);
    const w = SC.qcds_weights;
    const weighted = pyRound1(Q * w.Q + C * w.C + D * w.D + S * w.S);
    const g = SC.hard_gates, hits = [];
    if (metrics.otif < g.otif_min) hits.push(`OTIF ${(metrics.otif * 100).toFixed(1)}% < ${(g.otif_min * 100).toFixed(0)}%`);
    if (metrics.defect_rate > g.defect_max) hits.push(`不合格率 ${(metrics.defect_rate * 100).toFixed(2)}% > ${(g.defect_max * 100).toFixed(0)}%`);
    if (rel.cert_status === g.cert_block) hits.push("认证关键缺项（未认证）");
    let grade;
    if (hits.length) grade = "淘汰";
    else if (weighted >= SC.grade_thresholds["优选"]) grade = "优选";
    else if (weighted >= SC.grade_thresholds["合格"]) grade = "合格";
    else if (weighted >= SC.grade_thresholds["观察"]) grade = "观察";
    else grade = "淘汰";
    if (rel.cert_status === "需验证" && (grade === "优选" || grade === "合格")) grade = "观察";
    return { Q, C, D, S, weighted, grade, gate_hits: hits };
  }

  function allocate(mat, candidates) {
    const monthly = mat.annual_demand / 12;
    const ok = [], excluded = [];
    candidates.forEach(c => {
      if (c.score.grade === "淘汰")
        excluded.push({ sid: c.rel.supplier_id, name: c.sup.name, reason: c.score.gate_hits.join("；") || "总分低于60" });
      else ok.push(c);
    });
    ok.sort((a, b) => b.score.weighted - a.score.weighted);
    const notes = [];
    if (!ok.length) return { allocations: [], excluded, gap: 1, notes: ["无可用供应商：全部被门槛淘汰，需开新源"] };
    const stepsFor = n => SC.share_steps[String(n)] || Array(n).fill(1 / n);
    let steps0 = SC.share_steps[String(ok.length)];
    if (!steps0) { steps0 = Array(ok.length).fill(1 / ok.length); notes.push("供应商数超出预设台阶，均分（需人工复核）"); }
    let shares = steps0.map(s => Math.min(s, SC.single_supplier_cap));
    let tot = shares.reduce((a, b) => a + b, 0);
    shares = shares.map(s => s / tot);
    const keep = [];
    ok.forEach((c, i) => {
      if (monthly * shares[i] < c.rel.moq)
        excluded.push({ sid: c.rel.supplier_id, name: c.sup.name, reason: `月度分得 ${Math.round(monthly * shares[i])} < MOQ ${c.rel.moq}` });
      else keep.push(c);
    });
    if (!keep.length) return { allocations: [], excluded, gap: 1, notes: ["全部候选不满足 MOQ，需合并采购或开新源"] };
    let sh2 = stepsFor(keep.length).map(s => Math.min(s, SC.single_supplier_cap));
    const t2 = sh2.reduce((a, b) => a + b, 0);
    sh2 = sh2.map(s => s / t2);
    const util = SC.capacity_utilization, cap = SC.single_supplier_cap;
    const alloc = []; let overflow = 0; const headroom = [];
    keep.forEach((c, i) => {
      const annualQty = mat.annual_demand * sh2[i];
      const capQty = c.rel.monthly_capacity * 12 * util;
      let sh = sh2[i];
      if (annualQty > capQty) {
        overflow += (annualQty - capQty) / mat.annual_demand;
        sh = capQty / mat.annual_demand; headroom.push(0);
      } else headroom.push((capQty - annualQty) / mat.annual_demand);
      alloc.push({ c, share: sh });
    });
    alloc.forEach((a, i) => {
      if (overflow <= 1e-9) return;
      const take = Math.min(overflow, headroom[i], cap - a.share);
      if (take > 0) { a.share += take; headroom[i] -= take; overflow -= take; notes.push("产能超限部分回填给 " + a.c.sup.name); }
    });
    const gap = Math.round(overflow * 10000) / 10000;
    if (gap > 0.001) notes.push("产能缺口 " + (gap * 100).toFixed(1) + "%：现有供应基础无法覆盖，需开新源或外协");
    return {
      allocations: alloc.map(a => ({ supplier_id: a.c.rel.supplier_id, name: a.c.sup.name, share: Math.round(a.share * 10000) / 10000 })),
      excluded, gap, notes
    };
  }

  function recompute(cm) {
    const rels = B.relations.map(rel => {
      const mid = rel.material_id, sid = rel.supplier_id;
      const d = DREL[mid + "|" + sid];
      const mat = MAT[mid], sup = SUP[sid];
      const tco = computeTCO(rel, mat, sup, ROUTE[mid + "|" + sid], INV[mid], cm);
      return { rel, mat, sup, d, tco, metrics: d.metrics };
    });
    const byMat = {};
    rels.forEach(r => (byMat[r.rel.material_id] = byMat[r.rel.material_id] || []).push(r));
    const materials = {};
    Object.keys(byMat).forEach(mid => {
      const list = byMat[mid];
      const active = list.filter(r => r.rel.is_active);
      const tcoMin = Math.min(...(active.length ? active : list).map(r => r.tco.tco));
      const cands = [];
      list.forEach(r => {
        const premium = tcoMin ? r.tco.tco / tcoMin - 1 : 0;
        r.premium = premium;
        r.score = scoreQCDS(r.metrics, premium, r.sup, r.rel);
        if (r.rel.is_active) cands.push(r);
      });
      const dm = DER.materials[mid];
      const allocation = (mid === "M01" || mid === "M02") ? dm.allocation : allocate(MAT[mid], cands);
      materials[mid] = Object.assign({}, dm, { allocation, tcoMin });
    });
    return { rels, byMat, materials };
  }

  // half-up 取整到元 / 1 位小数 / 4 位小数（与 engine.py r0/r1/r4 逐位一致）
  function pyRound0(x) { return Math.floor(x + 0.5); }
  function pyRound4(x) { return Math.round(x * 10000) / 10000; }

  // ---------------------------------------------------------------- 断供模拟（D-08，镜像 engine.simulate_disruption）
  // 评分/运费/单价取基准派生台账（DREL），cm 只影响违约金/追产/切换成本系数。
  function simulateDisruption(target, days, event, cm) {
    cm = cm || B.cm;
    const util = SC.capacity_utilization;
    let sids, targetName;
    if (target.type === "supplier") { sids = new Set([target.id]); targetName = SUP[target.id].name; }
    else if (target.type === "city") { sids = new Set(B.suppliers.filter(s => s.city === target.id).map(s => s.supplier_id)); targetName = target.id; }
    else { sids = new Set(B.suppliers.filter(s => s.province === target.id).map(s => s.supplier_id)); targetName = target.id; }
    const affectedSup = [...sids].sort()
      .filter(s => B.relations.some(r => r.supplier_id === s && r.is_active))
      .map(s => ({ supplier_id: s, name: SUP[s].name, city: SUP[s].city }));
    const byMid = {};
    B.relations.forEach(r => { if (sids.has(r.supplier_id) && r.is_active) (byMid[r.material_id] = byMid[r.material_id] || []).push(r); });
    const lossPerHour = SITE.daily_capacity_units * SITE.unit_price_cny * SITE.gross_margin / SITE.work_hours_per_day;
    const mats = []; let lineDt = 0, switchSum = 0;
    Object.keys(byMid).sort().forEach(mid => {
      const aff = byMid[mid], mat = MAT[mid], inv = INV[mid];
      const affectedShare = aff.reduce((a, r) => a + r.allocated_share, 0);
      const netDaily = inv.daily_usage * affectedShare;
      const counted = (inv.in_transit || []).reduce((a, t) =>
        a + ((t.eta_day <= days && !(event === "港口拥堵" && sids.has(t.supplier_id))) ? t.qty : 0), 0);
      const coverage = netDaily > 0 ? (inv.current_stock + counted) / netDaily : Infinity;
      const monthlyGap = mat.annual_demand / 12 * affectedShare;
      const cands = [], rejected = [];
      B.relations.forEach(r => {
        if (r.material_id !== mid || sids.has(r.supplier_id) || !r.on_avl) return;
        const dr = DREL[mid + "|" + r.supplier_id];
        if (r.cert_status === "未认证") { rejected.push({ supplier_id: r.supplier_id, name: dr.supplier_name, reason: "未认证，不可用" }); return; }
        const committed = r.is_active ? mat.annual_demand / 12 * r.allocated_share : 0;
        cands.push({ r, dr, headroom: r.monthly_capacity * util - committed });
      });
      cands.sort((a, b) => {
        const ca = a.r.cert_status === "已认证" ? 0 : 1, cb = b.r.cert_status === "已认证" ? 0 : 1;
        if (ca !== cb) return ca - cb;
        const wa = a.dr.score.weighted == null ? -1 : a.dr.score.weighted;
        const wb = b.dr.score.weighted == null ? -1 : b.dr.score.weighted;
        if (wa !== wb) return wb - wa;
        return a.dr.tco.tco - b.dr.tco.tco;
      });
      const chosen = []; let remaining = monthlyGap;
      for (const c of cands) {
        if (remaining <= 1e-6) break;
        const take = Math.min(c.headroom, remaining);
        if (take < c.r.moq) { rejected.push({ supplier_id: c.r.supplier_id, name: c.dr.supplier_name, reason: `可承接量 ${pyRound0(take)} < MOQ ${c.r.moq}` }); continue; }
        const sw = c.r.cert_status === "已认证" ? 0 : c.r.cert_lead_weeks * 7;
        chosen.push({
          supplier_id: c.r.supplier_id, name: c.dr.supplier_name, cert_status: c.r.cert_status,
          take_monthly: pyRound0(take), headroom_monthly: pyRound0(c.headroom), switch_days: sw,
          _take: take, _dr: c.dr
        });
        remaining -= take;
      }
      const full = remaining <= 1e-6;
      const coveredShare = monthlyGap > 0 ? affectedShare * (1 - remaining / monthlyGap) : 0;
      const switchDays = (chosen.length && full) ? Math.max(...chosen.map(c => c.switch_days)) : null;
      let switchCost = null;
      if (chosen.length) {
        const affPrice = aff.reduce((a, r) => a + r.unit_price * r.fx_rate * r.allocated_share, 0) / affectedShare;
        const verify = chosen.reduce((a, c) => a + (c.cert_status === "需验证" ? cm.cert_verify_cost[mat.criticality] : 0), 0);
        const expedite = chosen.reduce((a, c) => a + c._take * c._dr.tco.freight * cm.expedite_premium, 0);
        const priceDelta = chosen.reduce((a, c) => a + c._take * (c._dr.unit_price_cny - affPrice), 0);
        const ramp = chosen.reduce((a, c) => a + c._take * c._dr.unit_price_cny * cm.ramp_scrap_rate, 0);
        switchCost = { verify: pyRound0(verify), expedite: pyRound0(expedite), price_delta: pyRound0(priceDelta), ramp: pyRound0(ramp), total: pyRound0(verify + expedite + priceDelta + ramp) };
        switchSum += verify + expedite + priceDelta + ramp;
      }
      const dt = (chosen.length && full) ? Math.max(0, Math.min(days, switchDays) - coverage) : Math.max(0, days - coverage);
      lineDt = Math.max(lineDt, dt);
      let tier, note;
      if (!chosen.length || !full) {
        tier = "无解";
        if (chosen.length) {
          note = `备选仅能覆盖缺口 ${pyRound0(coveredShare / affectedShare * 100)}%，不足 MOQ/产能，需开新源或客户特批替代料`;
        } else {
          const reasons = [...new Set(rejected.map(x => x.reason))].sort().join("；") || "区域内无在册备选";
          note = `无可用备选（${reasons}），需开新源或客户特批替代料`;
        }
      } else if (switchDays <= days) {
        tier = "可切换";
        const names = chosen.map(c => c.name).join("、");
        note = `备选 ${names} 可全额承接，切换耗时 ${switchDays} 天` + (dt > 0 ? `，切换期停线 ${pyRound1(dt).toFixed(1)} 天` : "，库存可覆盖至切换完成");
      } else {
        tier = "中断期内无法切换";
        const names = chosen.map(c => c.name).join("、");
        note = `备选 ${names} 需完成认证，第 ${switchDays} 天才能切换；中断 ${days} 天内库存仅覆盖 ${pyRound1(coverage).toFixed(1)} 天`;
      }
      if (tier !== "可切换" && coverage >= days) note += "（库存可覆盖本次中断期，期内不停线）";
      mats.push({
        material_id: mid, name: mat.name, criticality: mat.criticality,
        affected_share: pyRound4(affectedShare),
        affected_suppliers: aff.map(r => SUP[r.supplier_id].name),
        coverage_days: pyRound1(coverage), stockout_day: pyRound1(coverage),
        in_transit_counted: counted,
        backups: chosen.map(c => ({ supplier_id: c.supplier_id, name: c.name, cert_status: c.cert_status, take_monthly: c.take_monthly, headroom_monthly: c.headroom_monthly, switch_days: c.switch_days })),
        rejected, covered_share: pyRound4(coveredShare),
        switch_days: switchDays, earliest_switch_day: switchDays,
        switch_cost: switchCost, downtime_days: pyRound1(dt), tier, note,
        alternate_path: mat.alternate_path
      });
    });
    const dt = lineDt;
    const lostUnits = dt * SITE.daily_capacity_units;
    const nominalMargin = dt * SITE.work_hours_per_day * lossPerHour;
    const catchupRate = SITE.daily_capacity_units * cm.catchup_uplift;
    const catchupCap = catchupRate * cm.catchup_window_days;
    const recoverable = Math.min(lostUnits, catchupCap);
    const unrecoverable = lostUnits - recoverable;
    const catchupDays = catchupRate > 0 ? recoverable / catchupRate : 0;
    const marginLoss = unrecoverable * SITE.unit_price_cny * SITE.gross_margin;
    const lateDays = dt + catchupDays;
    const penaltyRaw = lostUnits * SITE.unit_price_cny * cm.penalty_daily_rate * lateDays;
    const capAmt = lostUnits * SITE.unit_price_cny * cm.penalty_cap;
    const penalty = Math.min(penaltyRaw, capAmt);
    const tierRank = { "可切换": 0, "中断期内无法切换": 1, "无解": 2 };
    const worstTier = mats.length ? mats.reduce((w, m) => tierRank[m.tier] > tierRank[w] ? m.tier : w, mats[0].tier) : "可切换";
    return {
      target: { type: target.type, id: target.id, name: targetName },
      days, event, affected_suppliers: affectedSup, materials: mats,
      line: {
        downtime_days: pyRound1(dt), lost_units: pyRound1(lostUnits),
        nominal_margin_loss: pyRound0(nominalMargin),
        recoverable_units: pyRound1(recoverable), unrecoverable_units: pyRound1(unrecoverable),
        catchup_days: pyRound1(catchupDays), margin_loss: pyRound0(marginLoss),
        late_days: pyRound1(lateDays), penalty: pyRound0(penalty),
        penalty_cap_hit: penaltyRaw > capAmt, penalty_cap_amount: pyRound0(capAmt),
        switch_cost_total: pyRound0(switchSum), total_hard_loss: pyRound0(marginLoss + penalty)
      },
      worst_tier: worstTier
    };
  }

  // ---------------------------------------------------------------- 需求驱动（D-09，镜像 engine.evaluate_requirement）
  function evaluateRequirement(mid, weights, qty, arrivalDays, certRequired, label) {
    label = label || "自定义";
    const util = SC.capacity_utilization, mat = MAT[mid];
    const wsum = weights.Q + weights.C + weights.D + weights.S;
    const w = {};
    ["Q", "C", "D", "S"].forEach(k => w[k] = wsum > 0 ? weights[k] / wsum : 0.25);
    const excluded = [], survivors = [];
    B.relations.forEach(r => {
      if (r.material_id !== mid || !r.on_avl) return;
      const dr = DREL[mid + "|" + r.supplier_id];
      const reasons = [];
      if (r.moq > qty) reasons.push(`MOQ ${r.moq} > 需求量 ${qty}`);
      const capq = r.monthly_capacity * util;
      if (capq < qty) reasons.push(`月产能上限 ${pyRound0(capq)} < 需求量 ${qty}`);
      if (certRequired && r.cert_status !== "已认证") reasons.push("认证要求：仅已认证");
      const leadDays = r.promised_lead_weeks * 7;
      if (leadDays > arrivalDays) reasons.push(`承诺交期 ${leadDays} 天 > 到货窗口 ${arrivalDays} 天`);
      if (dr.score.weighted == null) reasons.push("无成交记录，绩效不可评");
      else if (dr.score.grade === "淘汰") reasons.push("门槛淘汰：" + (dr.score.gate_hits.join("；") || "总分低于60"));
      if (reasons.length) { excluded.push({ supplier_id: r.supplier_id, name: dr.supplier_name, reason: reasons.join("；") }); return; }
      const s = dr.score;
      const scen = pyRound1(s.Q * w.Q + s.C * w.C + s.D * w.D + s.S * w.S);
      survivors.push({ r, dr, base: s.weighted, scen });
    });
    const baseOrder = survivors.slice().sort((a, b) => b.base - a.base);
    const scenOrder = survivors.slice().sort((a, b) => b.scen - a.scen);
    const baseRank = {};
    baseOrder.forEach((x, i) => baseRank[x.r.supplier_id] = i + 1);
    const ranking = scenOrder.map((x, i) => ({
      supplier_id: x.r.supplier_id, name: x.dr.supplier_name, grade: x.dr.score.grade,
      base_score: x.base, scen_score: x.scen,
      base_rank: baseRank[x.r.supplier_id], scen_rank: i + 1, delta: baseRank[x.r.supplier_id] - (i + 1)
    }));
    const cands = scenOrder.map(x => ({
      rel: x.r, sup: SUP[x.r.supplier_id],
      score: Object.assign({}, x.dr.score, { weighted: x.scen }),
      tco: x.dr.tco, metrics: x.dr.metrics
    }));
    const alloc = allocate(mat, cands);
    return {
      material_id: mid,
      weights: { Q: pyRound4(w.Q), C: pyRound4(w.C), D: pyRound4(w.D), S: pyRound4(w.S) },
      qty, arrival_days: arrivalDays, cert_required: certRequired,
      excluded, ranking, allocation: alloc,
      qualifier: `在「${label}」权重假设下`
    };
  }

  return { B, DER, SC, SUP, MAT, ROUTE, INV, DREL, SITE, SWR_SIGNATURE, normProv, computeTCO, segScore, scoreQCDS, allocate, recompute, simulateDisruption, evaluateRequirement };
})();
