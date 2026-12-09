# -*- coding: utf-8 -*-
"""
engine.py —— 确定性计算引擎（D-01 TCO / D-06 评分 / D-07 份额 / 风险与集中度）

所有数值计算在这里完成，AI 不参与（D-11）。
输出 data/derived.json 供前端直接渲染；前端调参时用同一公式在 JS 侧重算。
"""

import json
import math
import os
import statistics
import sys
from datetime import date

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(BASE, "data")
CONF = os.path.join(BASE, "config")

# 数据链路守卫：写 derived 前盖“数据指纹”，供 build_frontend 校验（D-06-r50）
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from data_guard import stamp  # noqa: E402


def load(name, folder=DATA):
    with open(os.path.join(folder, name), encoding="utf-8") as f:
        return json.load(f)


def r1(x):
    """half-up 舍入到 1 位小数（与 JS Math.round(x*10)/10 逐位一致，保证两端口径相同）"""
    return math.floor(x * 10 + 0.5) / 10


def r4(x):
    return math.floor(x * 10000 + 0.5) / 10000


def r0(x):
    return math.floor(x + 0.5)


# ---------------------------------------------------------------- 断供模拟（D-08，修订见决议 D-08-r1）
DISRUPTION_EVENTS = ["台风", "限电", "港口拥堵", "供应商事故"]


def simulate_disruption(d, derived, target, days, event):
    """target: {"type": "supplier"|"city"|"province", "id": str}
    days: 中断天数 T；event: 事件类型。
    返回逐物料八步链 + 产线级损失汇总。所有金额 half-up 取整到元，天数 1 位小数。
    """
    cm, sc = d["cm"], d["sc"]
    site = d["site"]
    util = sc["capacity_utilization"]
    drel = {(r["material_id"], r["supplier_id"]): r for r in derived["relations"]}

    # ① 影响范围：目标区域内全部供应商（含 AVL 未下单者——区域灾害不认台账）
    if target["type"] == "supplier":
        sids = {target["id"]}
        target_name = d["suppliers"][target["id"]]["name"]
    elif target["type"] == "city":
        sids = {s["supplier_id"] for s in d["suppliers"].values() if s["city"] == target["id"]}
        target_name = target["id"]
    else:
        sids = {s["supplier_id"] for s in d["suppliers"].values() if s["province"] == target["id"]}
        target_name = target["id"]
    affected_sup = [{"supplier_id": s, "name": d["suppliers"][s]["name"], "city": d["suppliers"][s]["city"]}
                    for s in sorted(sids)
                    if any(r["supplier_id"] == s and r["is_active"] for r in d["relations"])]

    by_mid = {}
    for r in d["relations"]:
        if r["supplier_id"] in sids and r["is_active"]:
            by_mid.setdefault(r["material_id"], []).append(r)

    loss_per_hour = (site["daily_capacity_units"] * site["unit_price_cny"]
                     * site["gross_margin"] / site["work_hours_per_day"])
    mats_out = []
    line_dt_raw = 0.0
    switch_cost_sum = 0.0

    for mid in sorted(by_mid):
        aff = by_mid[mid]
        mat, inv = d["materials"][mid], d["inventory"][mid]
        affected_share = sum(r["allocated_share"] for r in aff)
        # ② 覆盖天数：未受影响供应商继续供货，净消耗 = 日耗 × 受影响份额
        #    在途已发货照常到货；港口拥堵事件下受影响供应商的在途被堵，不计入
        net_daily = inv["daily_usage"] * affected_share
        counted_transit = sum(t["qty"] for t in inv.get("in_transit", [])
                              if t["eta_day"] <= days
                              and not (event == "港口拥堵" and t["supplier_id"] in sids))
        available = inv["current_stock"] + counted_transit
        coverage = available / net_daily if net_daily > 0 else float("inf")
        # ③ 断线日 = 覆盖天数（第 coverage 天库存耗尽）
        monthly_gap = mat["annual_demand"] / 12.0 * affected_share

        # ④ 备选三筛：认证态 × 产能余量 × MOQ（已认证优先，其次 QCDS 分，再次 TCO）
        cands = []
        rejected = []
        for r in d["relations"]:
            if r["material_id"] != mid or r["supplier_id"] in sids or not r["on_avl"]:
                continue
            dr = drel[(mid, r["supplier_id"])]
            if r["cert_status"] == "未认证":
                rejected.append({"supplier_id": r["supplier_id"], "name": dr["supplier_name"],
                                 "reason": "未认证，不可用"})
                continue
            committed = mat["annual_demand"] / 12.0 * r["allocated_share"] if r["is_active"] else 0.0
            headroom = r["monthly_capacity"] * util - committed
            cands.append({"r": r, "dr": dr, "headroom": headroom})
        cands.sort(key=lambda c: (0 if c["r"]["cert_status"] == "已认证" else 1,
                                  -(c["dr"]["score"]["weighted"] if c["dr"]["score"]["weighted"] is not None else -1),
                                  c["dr"]["tco"]["tco"]))
        chosen = []
        remaining = monthly_gap
        for c in cands:
            if remaining <= 1e-6:
                break
            take = min(c["headroom"], remaining)
            if take < c["r"]["moq"]:
                rejected.append({"supplier_id": c["r"]["supplier_id"], "name": c["dr"]["supplier_name"],
                                 "reason": f"可承接量 {r0(take)} < MOQ {c['r']['moq']}"})
                continue
            # ⑤ 切换耗时：已认证 = 0（现货/加急直发）；需验证 = 认证周期
            sw = 0 if c["r"]["cert_status"] == "已认证" else c["r"]["cert_lead_weeks"] * 7
            chosen.append({"supplier_id": c["r"]["supplier_id"], "name": c["dr"]["supplier_name"],
                           "cert_status": c["r"]["cert_status"], "take_monthly": r0(take),
                           "headroom_monthly": r0(c["headroom"]), "switch_days": sw,
                           "_take": take, "_dr": c["dr"], "_r": c["r"]})
            remaining -= take
        full = remaining <= 1e-6
        covered_share = affected_share * (1 - remaining / monthly_gap) if monthly_gap > 0 else 0.0

        switch_days = max(c["switch_days"] for c in chosen) if (chosen and full) else None
        # ⑥ 切换成本 = 验证投入 + 加急运费 + 新供溢价（首月） + 首月质量爬坡
        switch_cost = None
        if chosen:
            aff_price = sum(r["unit_price"] * r["fx_rate"] * r["allocated_share"] for r in aff) / affected_share
            verify = sum(cm["cert_verify_cost"][mat["criticality"]]
                         for c in chosen if c["cert_status"] == "需验证")
            expedite = sum(c["_take"] * c["_dr"]["tco"]["freight"] * cm["expedite_premium"] for c in chosen)
            price_delta = sum(c["_take"] * (c["_dr"]["unit_price_cny"] - aff_price) for c in chosen)
            ramp = sum(c["_take"] * c["_dr"]["unit_price_cny"] * cm["ramp_scrap_rate"] for c in chosen)
            switch_cost = {"verify": r0(verify), "expedite": r0(expedite),
                           "price_delta": r0(price_delta), "ramp": r0(ramp),
                           "total": r0(verify + expedite + price_delta + ramp)}
            switch_cost_sum += verify + expedite + price_delta + ramp

        # ⑦ 停线天数（产线口径逐料计算，汇总取最大）：
        #    有全额备选：max(0, min(T, 切换耗时) − 覆盖)；无备选/部分覆盖：max(0, T − 覆盖)
        if chosen and full:
            dt = max(0.0, min(days, switch_days) - coverage)
        else:
            dt = max(0.0, days - coverage)
        line_dt_raw = max(line_dt_raw, dt)

        # ⑧ 结论三档
        if not chosen or not full:
            tier = "无解"
            if chosen:
                pct = r0(covered_share / affected_share * 100)
                note = f"备选仅能覆盖缺口 {pct}%，不足 MOQ/产能，需开新源或客户特批替代料"
            else:
                reasons = "；".join(sorted({x["reason"] for x in rejected})) or "区域内无在册备选"
                note = f"无可用备选（{reasons}），需开新源或客户特批替代料"
        elif switch_days <= days:
            tier = "可切换"
            names = "、".join(c["name"] for c in chosen)
            note = (f"备选 {names} 可全额承接，切换耗时 {switch_days} 天"
                    + (f"，切换期停线 {r1(dt):.1f} 天" if dt > 0 else "，库存可覆盖至切换完成"))
        else:
            tier = "中断期内无法切换"
            names = "、".join(c["name"] for c in chosen)
            note = f"备选 {names} 需完成认证，第 {switch_days} 天才能切换；中断 {days} 天内库存仅覆盖 {r1(coverage):.1f} 天"
        if tier != "可切换" and coverage >= days:
            note += "（库存可覆盖本次中断期，期内不停线）"

        mats_out.append({
            "material_id": mid, "name": mat["name"], "criticality": mat["criticality"],
            "affected_share": r4(affected_share),
            "affected_suppliers": [d["suppliers"][r["supplier_id"]]["name"] for r in aff],
            "coverage_days": r1(coverage), "stockout_day": r1(coverage),
            "in_transit_counted": counted_transit,
            "backups": [{k: c[k] for k in ("supplier_id", "name", "cert_status",
                                           "take_monthly", "headroom_monthly", "switch_days")} for c in chosen],
            "rejected": rejected,
            "covered_share": r4(covered_share),
            "switch_days": switch_days, "earliest_switch_day": switch_days,
            "switch_cost": switch_cost,
            "downtime_days": r1(dt), "tier": tier, "note": note,
            "alternate_path": mat["alternate_path"],
        })

    # 产线级：任一物料缺料即停线，取最大停线天数
    dt = line_dt_raw
    lost_units = dt * site["daily_capacity_units"]
    nominal_margin = dt * site["work_hours_per_day"] * loss_per_hour
    # 追产：24h 连续生产无加班空间，靠效率提升/外协总装腾出 uplift 产能，窗口 30 天（D-08-r1 假设）
    catchup_rate = site["daily_capacity_units"] * cm["catchup_uplift"]
    catchup_cap = catchup_rate * cm["catchup_window_days"]
    recoverable = min(lost_units, catchup_cap)
    unrecoverable = lost_units - recoverable
    catchup_days = recoverable / catchup_rate if catchup_rate > 0 else 0.0
    margin_loss = unrecoverable * site["unit_price_cny"] * site["gross_margin"]
    # 违约金：逾期台数 × 单台售价 × 日费率 × 逾期天数（停线天数 + 追产天数），受封顶约束
    late_days = dt + catchup_days
    penalty_raw = lost_units * site["unit_price_cny"] * cm["penalty_daily_rate"] * late_days
    cap_amt = lost_units * site["unit_price_cny"] * cm["penalty_cap"]
    penalty = min(penalty_raw, cap_amt)

    tier_rank = {"可切换": 0, "中断期内无法切换": 1, "无解": 2}
    worst_tier = max((m["tier"] for m in mats_out), key=lambda t: tier_rank[t]) if mats_out else "可切换"

    return {
        "target": {"type": target["type"], "id": target["id"], "name": target_name},
        "days": days, "event": event,
        "affected_suppliers": affected_sup,
        "materials": mats_out,
        "line": {
            "downtime_days": r1(dt), "lost_units": r1(lost_units),
            "nominal_margin_loss": r0(nominal_margin),
            "recoverable_units": r1(recoverable), "unrecoverable_units": r1(unrecoverable),
            "catchup_days": r1(catchup_days), "margin_loss": r0(margin_loss),
            "late_days": r1(late_days), "penalty": r0(penalty),
            "penalty_cap_hit": penalty_raw > cap_amt, "penalty_cap_amount": r0(cap_amt),
            "switch_cost_total": r0(switch_cost_sum),
            "total_hard_loss": r0(margin_loss + penalty),
        },
        "worst_tier": worst_tier,
    }


# ---------------------------------------------------------------- 需求驱动（D-09）
def evaluate_requirement(d, derived, mid, weights, qty, arrival_days, cert_required, label="自定义"):
    """硬约束淘汰先于软权重排序，顺序不可反。weights: {Q,C,D,S}（归一化后使用）。"""
    sc = d["sc"]
    util = sc["capacity_utilization"]
    mat = d["materials"][mid]
    drel = {(r["material_id"], r["supplier_id"]): r for r in derived["relations"]}
    wsum = sum(weights.values())
    w = {k: (v / wsum if wsum > 0 else 0.25) for k, v in weights.items()}

    excluded, survivors = [], []
    for r in d["relations"]:
        if r["material_id"] != mid or not r["on_avl"]:
            continue
        dr = drel[(mid, r["supplier_id"])]
        reasons = []
        if r["moq"] > qty:
            reasons.append(f"MOQ {r['moq']} > 需求量 {qty}")
        capq = r["monthly_capacity"] * util
        if capq < qty:
            reasons.append(f"月产能上限 {r0(capq)} < 需求量 {qty}")
        if cert_required and r["cert_status"] != "已认证":
            reasons.append("认证要求：仅已认证")
        lead_days = r["promised_lead_weeks"] * 7
        if lead_days > arrival_days:
            reasons.append(f"承诺交期 {lead_days} 天 > 到货窗口 {arrival_days} 天")
        if dr["score"]["weighted"] is None:
            reasons.append("无成交记录，绩效不可评")
        elif dr["score"]["grade"] == "淘汰":
            # D-09-r1：门槛淘汰属资格约束，与 D-06"门槛优先于分数"一致，先于软权重排除
            reasons.append("门槛淘汰：" + ("；".join(dr["score"]["gate_hits"]) or "总分低于60"))
        if reasons:
            excluded.append({"supplier_id": r["supplier_id"], "name": dr["supplier_name"],
                             "reason": "；".join(reasons)})
            continue
        s = dr["score"]
        scen = r1(s["Q"] * w["Q"] + s["C"] * w["C"] + s["D"] * w["D"] + s["S"] * w["S"])
        survivors.append({"r": r, "dr": dr, "base": s["weighted"], "scen": scen})

    base_order = sorted(survivors, key=lambda x: -x["base"])
    scen_order = sorted(survivors, key=lambda x: -x["scen"])
    base_rank = {x["r"]["supplier_id"]: i + 1 for i, x in enumerate(base_order)}
    ranking = []
    for i, x in enumerate(scen_order):
        sid = x["r"]["supplier_id"]
        ranking.append({"supplier_id": sid, "name": x["dr"]["supplier_name"],
                        "grade": x["dr"]["score"]["grade"],
                        "base_score": x["base"], "scen_score": x["scen"],
                        "base_rank": base_rank[sid], "scen_rank": i + 1,
                        "delta": base_rank[sid] - (i + 1)})

    cands = [{"rel": x["r"], "sup": d["suppliers"][x["r"]["supplier_id"]],
              "score": {**x["dr"]["score"], "weighted": x["scen"]},
              "tco": x["dr"]["tco"], "metrics": x["dr"]["metrics"]} for x in scen_order]
    alloc = allocate(mat, cands, sc)

    return {
        "material_id": mid, "weights": {k: r4(v) for k, v in w.items()},
        "qty": qty, "arrival_days": arrival_days, "cert_required": cert_required,
        "excluded": excluded, "ranking": ranking, "allocation": alloc,
        "qualifier": f"在「{label}」权重假设下",
    }


# ---------------------------------------------------------------- 主流程


def load_all():
    return {
        "suppliers": {s["supplier_id"]: s for s in load("suppliers.json")},
        "materials": {m["material_id"]: m for m in load("materials.json")},
        "relations": load("material_supplier.json"),
        "routes": {(r["material_id"], r["supplier_id"]): r for r in load("routes.json")},
        "inventory": {i["material_id"]: i for i in load("inventory.json")},
        "orders": load("orders.json"),
        "site": load("sites.json")[0],
        "cm": load("cost_model.yaml", CONF),
        "sc": load("score_config.yaml", CONF),
    }


# ---------------------------------------------------------------- 绩效派生（D-05）
def derive_metrics(orders, mid, sid):
    rows = [o for o in orders if o["material_id"] == mid and o["supplier_id"] == sid]
    n = len(rows)
    if n == 0:
        return {"n_lines": 0, "otd": None, "otif": None, "defect_rate": None, "lead_std_days": None}
    ontime = [o for o in rows if o["actual_date"] <= o["promised_date"]]
    otif = [o for o in ontime if o["received_full"]]
    qty = sum(o["qty"] for o in rows)
    defect = sum(o["qty_defect"] for o in rows)
    devs = [(date.fromisoformat(o["actual_date"]) - date.fromisoformat(o["promised_date"])).days
            for o in rows]
    return {
        "n_lines": n,
        "otd": round(len(ontime) / n, 4),
        "otif": round(len(otif) / n, 4),
        "defect_rate": round(defect / qty, 5) if qty else 0.0,
        "lead_std_days": round(statistics.pstdev(devs), 2) if n > 1 else 0.0,
    }


# ---------------------------------------------------------------- TCO（D-01）
def compute_tco(rel, mat, sup, route, inv, cm):
    price = rel["unit_price"] * rel["fx_rate"]
    landed = price * (1 + cm["tariff_rate"])

    # 运费：包车模型（往返×2，<100km 加装卸费），海外走固定估算
    # 实际装载量 = min(车厢容量, 该供应商月度需求量与MOQ的较大者)
    # —— 小批量拼不满整车时，单位运费上升（D-01 的反直觉细节）
    if sup["province"] == "海外":
        freight = cm["overseas_freight_per_unit"]
    elif mat.get("transport_mode") == "零担":
        # 标准小件走零担：每票最低收费 + 重量×距离费率，摊到本批数量
        monthly = mat["annual_demand"] * rel["allocated_share"] / 12.0
        eff_load = max(rel["moq"], monthly, 1)
        shipment = max(cm["ltl_min_charge"],
                       eff_load * mat["unit_weight_kg"] * route["distance_km"] * cm["ltl_rate_kg_km"])
        freight = shipment / eff_load
    else:
        rate = cm["truck_rate_4_2m"] if route["truck_type"] == "4.2m厢车" else cm["truck_rate_9_6m"]
        trip = rate * route["distance_km"] * 2
        if route["distance_km"] < 100:
            trip += cm["load_fee_under_100km"]
        monthly = mat["annual_demand"] * rel["allocated_share"] / 12.0
        eff_load = min(route["load_qty_per_trip"], max(rel["moq"], monthly, 1))
        freight = trip / eff_load

    # 库存持有：管道库存 = 承诺交期（生产+运输）+ 安全库存天数
    #  distant supplier 的长交期在这里变成真实成本
    holding_rate = (cm["holding_rate_high_tech"] if mat["material_id"] in cm["high_tech_materials"]
                    else cm["holding_rate_commodity"])
    safety_days = inv["safety_stock"] / inv["daily_usage"] if inv["daily_usage"] else 0
    pipeline_days = rel["promised_lead_weeks"] * 7
    holding = price * holding_rate * (pipeline_days + safety_days) / 365.0

    # 质量成本：处理单价法（禁用倍数法）
    defect = rel.get("_defect_rate", 0.0)
    unit_q = cm["quality_rework"] + cm["quality_return_logistics"]
    if mat["criticality"] == "A":
        unit_q += cm["quality_critical_incident"]
    quality = defect * unit_q

    # 账期收益（负数 = 收益）
    terms_benefit = -(sup["payment_terms_days"] / 365.0) * cm["capital_cost_rate"] * price

    total = landed + freight + holding + quality + terms_benefit
    return {
        "landed_price": round(landed, 2),
        "freight": round(freight, 2),
        "holding": round(holding, 2),
        "quality": round(quality, 2),
        "terms_benefit": round(terms_benefit, 2),
        "tco": round(total, 2),
        "transit_days": round(pipeline_days, 2),
    }


# ---------------------------------------------------------------- QCDS（D-06）
def seg_score(value, segments, lower_better=True):
    for threshold, score in segments:
        if lower_better:
            if value <= threshold:
                return score
        else:
            if value >= threshold:
                return score
    return segments[-1][1]


def score_qcds(metrics, tco_premium, sup, rel, sc):
    if metrics["n_lines"] == 0:
        return {"Q": None, "C": None, "D": None, "S": None, "weighted": None,
                "grade": "未评价", "gate_hits": ["无成交记录，绩效不可评"]}
    q = seg_score(metrics["defect_rate"], sc["q_segments"])
    d = seg_score(metrics["otif"], sc["d_segments_otif"], lower_better=False)
    s = seg_score(sup["after_sales_hours"], sc["s_segments_hours"])
    c = seg_score(tco_premium, sc["c_segments_premium"])
    w = sc["qcds_weights"]
    weighted = r1(q * w["Q"] + c * w["C"] + d * w["D"] + s * w["S"])

    gates = sc["hard_gates"]
    hits = []
    if metrics["otif"] < gates["otif_min"]:
        hits.append(f"OTIF {metrics['otif']:.1%} < {gates['otif_min']:.0%}")
    if metrics["defect_rate"] > gates["defect_max"]:
        hits.append(f"不合格率 {metrics['defect_rate']:.2%} > {gates['defect_max']:.0%}")
    # 注：TCO 溢价不做硬门槛（D-06-r1）——价格是要谈判的变量，不是资格门槛；
    # 溢价只进 C 维度扣分。否则价差 20% 的正常竞争会把优质主供误杀。
    if rel["cert_status"] == gates["cert_block"]:
        hits.append("认证关键缺项（未认证）")

    if hits:
        grade = "淘汰"
    elif weighted >= sc["grade_thresholds"]["优选"]:
        grade = "优选"
    elif weighted >= sc["grade_thresholds"]["合格"]:
        grade = "合格"
    elif weighted >= sc["grade_thresholds"]["观察"]:
        grade = "观察"
    else:
        grade = "淘汰"
    # 需验证供应商最高只能到"观察"（认证未完成不得主供）
    if rel["cert_status"] == "需验证" and grade in ("优选", "合格"):
        grade = "观察"
    return {"Q": q, "C": c, "D": d, "S": s, "weighted": weighted,
            "grade": grade, "gate_hits": hits}


# ---------------------------------------------------------------- 份额（D-07）
def allocate(mat, candidates, sc):
    """candidates: 达标且活跃的候选（含 metrics/score/tco）。返回份额与缺口。"""
    ok = []
    excluded = []
    monthly_demand = mat["annual_demand"] / 12.0
    for cand in candidates:
        if cand["score"]["grade"] == "淘汰":
            excluded.append({**cand, "reason": "；".join(cand["score"]["gate_hits"]) or "总分低于60"})
            continue
        ok.append(cand)
    ok.sort(key=lambda x: -x["score"]["weighted"])

    n = len(ok)
    steps = sc["share_steps"].get(str(n))
    result, notes = [], []
    if n == 0:
        return {"allocations": [], "excluded": excluded,
                "gap": 1.0, "notes": ["无可用供应商：全部被门槛淘汰，需开新源"]}
    if steps is None:
        steps = [1.0 / n] * n
        notes.append("供应商数超出预设台阶，均分（需人工复核）")

    cap = sc["single_supplier_cap"]
    util = sc["capacity_utilization"]
    shares = [min(s, cap) for s in steps]
    # 归一化到 1
    tot = sum(shares)
    shares = [s / tot for s in shares]

    # MOQ 检查：月度分得量 < MOQ → 出局
    keep = []
    for cand, sh in zip(ok, shares):
        if monthly_demand * sh < cand["rel"]["moq"]:
            excluded.append({**cand, "reason": f"月度分得 {monthly_demand*sh:.0f} < MOQ {cand['rel']['moq']}"})
        else:
            keep.append(cand)
    if not keep:
        return {"allocations": [], "excluded": excluded, "gap": 1.0,
                "notes": ["全部候选不满足 MOQ，需合并采购或开新源"]}
    # 重新套台阶
    steps2 = sc["share_steps"].get(str(len(keep)), [1.0 / len(keep)] * len(keep))
    shares2 = [min(s, cap) for s in steps2]
    tot2 = sum(shares2)
    shares2 = [s / tot2 for s in shares2]

    # 产能校验（按数量）+ 回填
    alloc = []
    overflow = 0.0
    headroom = []
    for (cand, sh) in zip(keep, shares2):
        annual_qty = mat["annual_demand"] * sh
        cap_qty = cand["rel"]["monthly_capacity"] * 12 * util
        if annual_qty > cap_qty:
            overflow += (annual_qty - cap_qty) / mat["annual_demand"]
            sh = cap_qty / mat["annual_demand"]
            headroom.append(0.0)
        else:
            headroom.append((cap_qty - annual_qty) / mat["annual_demand"])
        alloc.append({"cand": cand, "share": sh})
    # 回填：按 QCDS 序给有余量者
    for a in alloc:
        if overflow <= 1e-9:
            break
        idx = alloc.index(a)
        take = min(overflow, headroom[idx], cap - a["share"])
        if take > 0:
            a["share"] += take
            headroom[idx] -= take
            overflow -= take
            notes.append(f"产能超限部分回填给 {a['cand']['sup']['name']}")
    gap = r4(overflow)
    if gap > 0.001:
        notes.append(f"产能缺口 {gap:.1%}：现有供应基础无法覆盖，需开新源或外协")

    return {
        "allocations": [{"supplier_id": a["cand"]["rel"]["supplier_id"],
                         "name": a["cand"]["sup"]["name"],
                         "share": r4(a["share"])} for a in alloc],
        "excluded": [{"supplier_id": e["rel"]["supplier_id"], "name": e["sup"]["name"],
                      "reason": e["reason"]} for e in excluded],
        "gap": gap, "notes": notes,
    }


# ---------------------------------------------------------------- HHI / 风险（D-06）
def hhi(shares):
    v = sum((s * 100) ** 2 for s in shares)
    return round(v, 0)


def hhi_label(v, sc):
    t1, t2 = sc["hhi_thresholds"]
    return "分散" if v < t1 else ("中度集中" if v < t2 else "高度集中")


def risk_prob(rel, mat, hhi_v, region_share, lead_std, sc):
    w = sc["risk_prob_weights"]
    single = 1.0 if rel["allocated_share"] >= 0.99 else (0.6 if rel["allocated_share"] >= 0.5 else 0.2)
    hhi_n = min(hhi_v / 4000.0, 1.0)
    cert_n = min(rel["cert_lead_weeks"] / 24.0, 1.0)
    region_n = min(region_share, 1.0)
    lead_n = min((lead_std or 0) / 10.0, 1.0)
    p = (single * w["single_source"] + hhi_n * w["hhi"] + cert_n * w["cert_weeks"]
         + region_n * w["region"] + lead_n * w["lead_std"])
    return max(1, min(5, round(1 + p * 4)))


def risk_impact(annual_spend, sc):
    bands = sc["impact_bands_cny"]
    for i, b in enumerate(bands, start=1):
        if annual_spend < b:
            return i
    return 5


# ---------------------------------------------------------------- 主流程
def build(cm_override=None):
    d = load_all()
    if cm_override:
        d["cm"].update(cm_override)
    cm, sc = d["cm"], d["sc"]
    orders = d["orders"]

    # 先派生绩效
    for rel in d["relations"]:
        m = derive_metrics(orders, rel["material_id"], rel["supplier_id"])
        rel["_metrics"] = m
        rel["_defect_rate"] = m["defect_rate"] or 0.0

    # TCO（按物料分组算溢价）
    by_mat = {}
    for rel in d["relations"]:
        mid, sid = rel["material_id"], rel["supplier_id"]
        mat, sup = d["materials"][mid], d["suppliers"][sid]
        route = d["routes"][(mid, sid)]
        inv = d["inventory"][mid]
        rel["_tco"] = compute_tco(rel, mat, sup, route, inv, cm)
        by_mat.setdefault(mid, []).append(rel)

    # 省份金额份额：风险地图用"可议价口径"（剔除 M01/M02 战略配额物料，
    # 否则 GPU 金额会把所有省份占比压到看不见 —— D-06-r2）；全口径另列展示。
    prov_spend = {}
    prov_spend_all = {}
    total_spend = 0.0
    negotiable_spend = 0.0
    for rel in d["relations"]:
        if not rel["is_active"]:
            continue
        spend = rel["unit_price"] * rel["fx_rate"] * d["materials"][rel["material_id"]]["annual_demand"] * rel["allocated_share"]
        prov = d["suppliers"][rel["supplier_id"]]["province"]
        prov_spend_all[prov] = prov_spend_all.get(prov, 0) + spend
        total_spend += spend
        if rel["material_id"] not in ("M01", "M02"):
            prov_spend[prov] = prov_spend.get(prov, 0) + spend
            negotiable_spend += spend
    prov_share = {k: v / negotiable_spend for k, v in prov_spend.items()}
    prov_share_all = {k: v / total_spend for k, v in prov_spend_all.items()}

    out_relations = []
    materials_out = {}
    for mid, rels in by_mat.items():
        mat = d["materials"][mid]
        active = [r for r in rels if r["is_active"]]
        tco_min = min(r["_tco"]["tco"] for r in active) if active else min(r["_tco"]["tco"] for r in rels)
        candidates = []
        mat_spend = sum(r["unit_price"] * r["fx_rate"] * mat["annual_demand"] * r["allocated_share"] for r in active)
        shares = [r["allocated_share"] for r in active]
        hhi_v = hhi(shares)
        for rel in rels:
            sid = rel["supplier_id"]
            sup = d["suppliers"][sid]
            premium = rel["_tco"]["tco"] / tco_min - 1 if tco_min else 0
            score = score_qcds(rel["_metrics"], premium, sup, rel, sc)
            region_share = prov_share.get(sup["province"], 0)
            p = risk_prob(rel, mat, hhi_v, region_share, rel["_metrics"]["lead_std_days"], sc)
            annual_spend = rel["unit_price"] * rel["fx_rate"] * mat["annual_demand"] * rel["allocated_share"]
            i = risk_impact(max(annual_spend, mat["annual_demand"] * rel["unit_price"] * rel["fx_rate"] * 0.1), sc)
            rv = p * i
            risk_label = "低" if rv <= 4 else ("中" if rv <= 9 else ("高" if rv <= 16 else "极高"))
            entry = {
                "relation_id": rel["relation_id"],
                "material_id": mid, "supplier_id": sid,
                "supplier_name": sup["name"], "city": sup["city"], "province": sup["province"],
                "unit_price_cny": round(rel["unit_price"] * rel["fx_rate"], 2),
                "moq": rel["moq"], "monthly_capacity": rel["monthly_capacity"],
                "on_avl": rel["on_avl"], "is_active": rel["is_active"],
                "allocated_share": rel["allocated_share"],
                "cert_status": rel["cert_status"], "cert_lead_weeks": rel["cert_lead_weeks"],
                "promised_lead_weeks": rel["promised_lead_weeks"],
                "distance_km": d["routes"][(mid, sid)]["distance_km"],
                "transit_hours": d["routes"][(mid, sid)]["transit_hours"],
                "metrics": rel["_metrics"], "tco": rel["_tco"],
                "tco_premium": round(premium, 4),
                "score": score,
                "risk": {"prob": p, "impact": i, "value": rv, "label": risk_label},
            }
            out_relations.append(entry)
            if rel["is_active"]:
                candidates.append({"rel": rel, "sup": sup, "score": score,
                                   "tco": rel["_tco"], "metrics": rel["_metrics"]})
        alloc = allocate(mat, candidates, sc) if mid not in ("M01", "M02") else {
            "allocations": [{"supplier_id": r["supplier_id"], "name": d["suppliers"][r["supplier_id"]]["name"],
                             "share": r["allocated_share"]} for r in active],
            "excluded": [], "gap": 0, "notes": ["战略物料：配额制，不做份额优化"]}
        materials_out[mid] = {
            **mat,
            "annual_spend_cny": round(mat_spend, 0),
            "spend_share_of_bom": round(mat_spend / total_spend, 4) if total_spend else 0,
            "hhi": hhi_v, "hhi_label": hhi_label(hhi_v, sc),
            "n_avl": sum(1 for r in rels if r["on_avl"]),
            "n_active": len(active),
            "allocation": alloc,
            "coverage_days": d["inventory"][mid]["coverage_days"],
        }

    derived = {
        "relations": out_relations,
        "materials": materials_out,
        "province_spend_share": {k: round(v, 4) for k, v in sorted(prov_share.items(), key=lambda x: -x[1])},
        "province_spend_share_all": {k: round(v, 4) for k, v in sorted(prov_share_all.items(), key=lambda x: -x[1])},
        "negotiable_spend_cny": round(negotiable_spend, 0),
        "province_hhi": hhi(list(prov_share.values())),
        "total_annual_spend_cny": round(total_spend, 0),
        "downtime_loss_per_hour_cny": round(d["site"]["daily_capacity_units"] * d["site"]["unit_price_cny"]
                                            * d["site"]["gross_margin"] / d["site"]["work_hours_per_day"], 0),
    }
    return derived


if __name__ == "__main__":
    derived = build()
    stamp(derived)   # 记录本份 derived 是用哪一版源数据算出来的（build_frontend 会校验）
    p = os.path.join(DATA, "derived.json")
    with open(p, "w", encoding="utf-8") as f:
        json.dump(derived, f, ensure_ascii=False, indent=1)
    print("derived.json 已生成")

    # 双端一致性用例（test_core_parity.js 用同一输入在 JS 侧重算比对）
    d = load_all()
    sc = d["sc"]
    sim_inputs = [
        ({"type": "supplier", "id": "SUP01"}, 7, "台风"),
        ({"type": "city", "id": "东莞"}, 7, "台风"),
        ({"type": "province", "id": "广东"}, 7, "台风"),
        ({"type": "province", "id": "广东"}, 20, "限电"),
        ({"type": "supplier", "id": "SUP29"}, 30, "港口拥堵"),
        ({"type": "city", "id": "深圳"}, 10, "限电"),
        ({"type": "city", "id": "武汉"}, 14, "台风"),
    ]
    req_inputs = [
        ("M04", sc["scenarios"]["紧急保供"], 2000, 21, False, "紧急保供"),
        ("M04", sc["scenarios"]["年度降本"], 5000, 60, True, "年度降本"),
        ("M10", sc["scenarios"]["大批量铺货"], 3000, 45, False, "大批量铺货"),
        ("M07", sc["scenarios"]["质量优先"], 1000, 30, False, "质量优先"),
        ("M03", {"Q": .25, "C": .25, "D": .25, "S": .25}, 200, 50, True, "自定义"),
        ("M11", sc["scenarios"]["大批量铺货"], 500, 30, False, "大批量铺货"),
    ]
    cases = {
        "sim": [{"input": {"target": t, "days": T, "event": e},
                 "result": simulate_disruption(d, derived, t, T, e)} for t, T, e in sim_inputs],
        "req": [{"input": {"mid": m, "weights": w, "qty": q, "arrival_days": a,
                           "cert_required": c, "label": lb},
                 "result": evaluate_requirement(d, derived, m, w, q, a, c, lb)}
                for m, w, q, a, c, lb in req_inputs],
    }
    with open(os.path.join(DATA, "sim_cases.json"), "w", encoding="utf-8") as f:
        json.dump(cases, f, ensure_ascii=False, indent=1)
    print("sim_cases.json 已生成（断供 %d 例 / 需求 %d 例）" % (len(cases["sim"]), len(cases["req"])))
    demo = cases["sim"][2]["result"]
    print("\n演示用例：广东 台风 7 天 → 产线停线 %s 天，硬损失 %s 元，最差结论：%s"
          % (demo["line"]["downtime_days"], demo["line"]["total_hard_loss"], demo["worst_tier"]))
    for m in demo["materials"]:
        print("  %s %s：覆盖 %.1f 天 → %s（最早切换 %s 天）"
              % (m["material_id"], m["name"], m["coverage_days"], m["tier"],
                 m["earliest_switch_day"] if m["earliest_switch_day"] is not None else "—"))
    print("省份采购金额占比：", {k: f"{v:.1%}" for k, v in derived["province_spend_share"].items()})
    print("省份 HHI：", derived["province_hhi"])
    print("停线损失（元/小时）：", derived["downtime_loss_per_hour_cny"])
    for mid in ("M03", "M05", "M04", "M07"):
        m = derived["materials"][mid]
        print(f"\n{mid} {m['name']}  HHI={m['hhi']:.0f}({m['hhi_label']})  覆盖{m['coverage_days']}天")
        for r in derived["relations"]:
            if r["material_id"] == mid:
                t = r["tco"]
                print(f"  {r['supplier_name']:<6} 单价{r['unit_price_cny']:>9.0f} TCO{t['tco']:>9.1f} "
                      f"(运费{t['freight']:.1f}/库存{t['holding']:.1f}/质量{t['quality']:.1f}/账期{t['terms_benefit']:.1f}) "
                      f"OTIF={r['metrics']['otif']} 分{r['score']['weighted']} {r['score']['grade']}")
