# -*- coding: utf-8 -*-
"""
validate_diff.py —— 数据层四张验收检查（开发实现规格 §8）
不过不往下走。全部通过才允许进入前端开发。
"""
import sys
import os
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import engine

FAIL = []


def check(name, ok, detail=""):
    mark = "PASS" if ok else "FAIL"
    print(f"[{mark}] {name}  {detail}")
    if not ok:
        FAIL.append(name)


d = engine.build()
cm = engine.load("cost_model.yaml", engine.CONF)

# ---- 检查 1：TCO 极差 ≥ 8%（活跃供应商 ≥2 家的物料）
# 战略配额物料 M01/M02 不做极差检查：配额制无价格竞争，极差无意义（D-01-r1）
print("== 检查1：TCO 极差 ==")
for mid, m in d["materials"].items():
    if mid in ("M01", "M02"):
        continue
    rels = [r for r in d["relations"] if r["material_id"] == mid and r["is_active"]]
    if len(rels) < 2:
        continue
    tcos = [r["tco"]["tco"] for r in rels]
    spread = (max(tcos) - min(tcos)) / min(tcos)
    check(f"{mid} TCO极差", spread >= 0.08, f"{spread:.1%}（{min(tcos):.0f}~{max(tcos):.0f}）")

# ---- 检查 2：TCO 结构占比（各成本项真实存在，TCO≠单价）
print("\n== 检查2：成本结构 ==")
agg = {"freight": 0.0, "holding": 0.0, "quality": 0.0, "terms_benefit": 0.0, "landed_price": 0.0}
n = 0
for r in d["relations"]:
    if not r["is_active"]:
        continue
    n += 1
    for k in agg:
        agg[k] += r["tco"][k]
for k, v in agg.items():
    print(f"  {k:<14} 合计 {v:>14.0f}")
check("运费项非零", agg["freight"] > 0)
check("库存项非零", agg["holding"] > 0)
check("质量项非零", agg["quality"] > 0)
check("账期收益为负", agg["terms_benefit"] < 0)
dev = [abs(r["tco"]["tco"] / r["unit_price_cny"] - 1) for r in d["relations"] if r["is_active"]]
check("TCO偏离单价>0.5%（中位）", sorted(dev)[len(dev) // 2] > 0.005,
      f"中位偏离 {sorted(dev)[len(dev)//2]:.2%}")

# ---- 检查 3：系数 ±20% 敏感性（排名翻转可解释、无单系数支配）
print("\n== 检查3：±20% 敏感性 ==")
base_rank = {}
for r in d["relations"]:
    base_rank.setdefault(r["material_id"], []).append((r["supplier_id"], r["tco"]["tco"]))
base_rank = {m: [s for s, _ in sorted(v, key=lambda x: x[1])] for m, v in base_rank.items()}
keys = ["truck_rate_4_2m", "truck_rate_9_6m", "capital_cost_rate",
        "holding_rate_high_tech", "holding_rate_commodity",
        "quality_rework", "quality_critical_incident", "ltl_min_charge"]
max_swing = 0.0
flips = []
for k in keys:
    for factor in (0.8, 1.2):
        pert = engine.build({k: cm[k] * factor})
        swing = 0.0
        for r in pert["relations"]:
            b = next(x for x in d["relations"]
                     if x["material_id"] == r["material_id"] and x["supplier_id"] == r["supplier_id"])
            if b["tco"]["tco"]:
                swing = max(swing, abs(r["tco"]["tco"] / b["tco"]["tco"] - 1))
        max_swing = max(max_swing, swing)
        rank = {}
        for r in pert["relations"]:
            rank.setdefault(r["material_id"], []).append((r["supplier_id"], r["tco"]["tco"]))
        for m, v in rank.items():
            order = [s for s, _ in sorted(v, key=lambda x: x[1])]
            if m in base_rank and order != base_rank[m]:
                flips.append(f"{k}×{factor}: {m}")
check("单系数±20%最大TCO摆动<15%", max_swing < 0.15, f"最大 {max_swing:.1%}")
print(f"  排名翻转 {len(flips)} 处：{flips[:6]}{'…' if len(flips) > 6 else ''}")
check("排名翻转≤6处（可解释）", len(flips) <= 6)

# ---- 检查 4：无支配解（演示物料存在真实权衡）
print("\n== 检查4：无支配解 ==")
for mid in ("M05", "M04", "M10", "M07"):
    rels = [r for r in d["relations"] if r["material_id"] == mid and r["is_active"]]
    if len(rels) < 2:
        continue
    best_tco = min(rels, key=lambda r: r["tco"]["tco"])["supplier_id"]
    best_otif = max(rels, key=lambda r: r["metrics"]["otif"])["supplier_id"]
    best_q = min(rels, key=lambda r: r["metrics"]["defect_rate"])["supplier_id"]
    dominated = best_tco == best_otif == best_q
    check(f"{mid} 无支配解", not dominated,
          f"TCO最优={best_tco} OTIF最优={best_otif} 质量最优={best_q}")

print("\n" + ("全部通过 ✔" if not FAIL else f"未通过 {len(FAIL)} 项：{FAIL}"))
sys.exit(1 if FAIL else 0)
