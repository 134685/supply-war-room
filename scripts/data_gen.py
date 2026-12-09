# -*- coding: utf-8 -*-
"""
data_gen.py —— 供应链看板数据层生成脚本（对应决议 D-05）

只用 Python 标准库，不装任何第三方包。固定随机种子，可复现。

产出：data/ 下 8 张表
  suppliers.json          29 家虚构供应商（深莞惠16 / 中山佛山3 / 长三角6 / 华中4）
  materials.json          11 条物料（6 比价 + MLCC 瓶颈 + GPU/HBM 战略 + 钣金背景）
  material_supplier.json  34 条供料关系（核心表：AVL / 活跃 / 认证态 / 产能 / MOQ）
  sites.json              本厂：东莞整机组装厂
  routes.json             34 条路线（距离由 haversine × 公路系数，非真实路网）
  inventory.json          11 条库存（含刻意埋设的低覆盖物料）
  orders.json             约 800 行 12 个月成交流水（绩效指标的唯一来源）
  meta.json               版本 / 时间 / 种子 / 免责声明

设计原则（决议 D-02 / D-06）：
  - 每家物料不得出现"全面占优"的支配解
  - 同一物料内供应商必须"贵的地方不一样"
  - MLCC 刻意做成"在册 5 家、实际 85% 压一家"的名义多源陷阱
  - 3—4 家供应商兼供两种物料，用于构造单点失效传播
"""

import csv
import json
import math
import os
import random
from datetime import date, timedelta

SEED = 20261209
random.seed(SEED)

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(BASE, "data")
os.makedirs(DATA, exist_ok=True)

END_DATE = date(2026, 12, 9)
START_DATE = date(2025, 12, 10)

# ---------------------------------------------------------------- 本厂
SITE = {
    "site_id": "S01",
    "name": "东莞整机制造基地",
    "site_type": "工厂",
    "province": "广东",
    "city": "东莞",
    "lat": 23.0207,
    "lng": 113.7518,
    "daily_capacity_units": 20,      # 整机日产 20 台
    "unit_price_cny": 3000000.0,     # 单台售价 300 万
    "gross_margin": 0.15,            # 毛利率 15%
    "work_hours_per_day": 24,
}

# ---------------------------------------------------------------- 供应商
# 全部为虚构企业名（决议 D-02：不得用真实企业名搭配编造数据）
# (id, 名称, 城市, 省, lat, lng, 售后响应小时, 质保月, 账期天)
SUPPLIER_ROWS = [
    ("SUP01", "华辰精密", "东莞", "广东", 23.0470, 113.7390, 4, 24, 30),
    ("SUP02", "恒信热控", "深圳", "广东", 22.6420, 114.0300, 24, 18, 60),
    ("SUP03", "瑞通流体", "苏州", "江苏", 31.2990, 120.5850, 48, 12, 90),
    ("SUP04", "联科电子", "深圳", "广东", 22.7200, 113.8400, 8, 24, 45),
    ("SUP05", "晶合板业", "惠州", "广东", 23.1120, 114.4160, 24, 24, 60),
    ("SUP06", "越洋电路", "苏州", "江苏", 31.3200, 120.6200, 48, 18, 90),
    ("SUP07", "迅联连接", "深圳", "广东", 22.5500, 113.9500, 8, 24, 45),
    ("SUP08", "安拓互连", "东莞", "广东", 22.9800, 113.6900, 12, 18, 60),
    ("SUP09", "铭泰精密", "昆山", "江苏", 31.3850, 120.9800, 48, 18, 75),
    ("SUP10", "光讯联创", "武汉", "湖北", 30.5000, 114.4000, 24, 24, 60),
    ("SUP11", "华芯光电", "武汉", "湖北", 30.4800, 114.4200, 36, 18, 75),
    ("SUP12", "易通光联", "成都", "四川", 30.5700, 104.0600, 48, 18, 90),
    ("SUP13", "源盛电能", "东莞", "广东", 23.0100, 113.7800, 6, 24, 45),
    ("SUP14", "宝光电子", "惠州", "广东", 23.0800, 114.3800, 24, 24, 60),
    ("SUP15", "群辉电源", "深圳", "广东", 22.6800, 114.0100, 12, 18, 60),
    ("SUP16", "舒能科技", "苏州", "江苏", 31.2800, 120.5500, 48, 18, 90),
    ("SUP17", "星汉存储", "西安", "陕西", 34.2600, 108.9400, 24, 36, 30),
    ("SUP18", "铠芯半导体", "上海", "上海", 31.2300, 121.4700, 36, 36, 45),
    ("SUP19", "江城存储", "武汉", "湖北", 30.4700, 114.3900, 24, 36, 60),
    ("SUP20", "深存数码", "深圳", "广东", 22.5600, 114.0600, 12, 24, 45),
    ("SUP21", "禾田电子", "深圳", "广东", 22.5400, 113.9300, 12, 24, 45),
    ("SUP22", "风禾高科", "肇庆", "广东", 23.0500, 112.4700, 24, 24, 60),
    ("SUP23", "三瓷科技", "潮州", "广东", 23.6600, 116.6200, 36, 24, 60),
    ("SUP24", "巨容电子", "苏州", "江苏", 31.3100, 120.6100, 36, 24, 75),
    ("SUP25", "阳宇科技", "深圳", "广东", 22.6100, 114.0500, 24, 24, 60),
    ("SUP26", "盈长精密", "东莞", "广东", 22.9600, 113.7200, 12, 18, 60),
    ("SUP27", "鸿隼金属", "中山", "广东", 22.5200, 113.3900, 24, 18, 75),
    ("SUP28", "银峦精密", "深圳", "广东", 22.7000, 113.8900, 24, 18, 60),
    ("SUP29", "擎算半导体", "海外", "海外", 37.3700, -121.9600, 48, 36, 0),
]

suppliers = []
for sid, name, city, prov, lat, lng, asr, wm, pt in SUPPLIER_ROWS:
    suppliers.append({
        "supplier_id": sid,
        "name": name,
        "short_name": name[:2],
        "province": prov,
        "city": city,
        "lat": lat,
        "lng": lng,
        "after_sales_hours": asr,
        "warranty_months": wm,
        "payment_terms_days": pt,
        "established_year": random.randint(1998, 2018),
    })
SUP = {s["supplier_id"]: s for s in suppliers}

# ---------------------------------------------------------------- 物料
# (id, 名称, 规格, kraljic, 关键度, 单位, 单机用量, 年需求, 单重kg, 体积重系数, 替代路径)
# D-06-r45：编号顺序与左侧栏（Kraljic 分类＋年采购额降序）一致，M01..M11 即左栏从上至下
MATERIAL_ROWS = [
    ("M01", "B300 GPU加速卡", "NVIDIA B300 288GB HBM3e", "战略", "A", "只", 8, 1920, 1.50, 1.5, "none"),
    ("M02", "HBM3e显存", "HBM3e 12hi 288GB 堆叠", "战略", "A", "只", 8, 1920, 0.03, 1.2, "none"),
    ("M03", "26层HDI计算板", "26层HDI / M8级CCL / 服务器计算板", "瓶颈", "A", "块", 8, 1920, 0.85, 1.6, "none"),
    ("M04", "液冷UQD快接头", "UQD-04 不锈钢无滴漏快接头 / 配CDU歧管", "瓶颈", "B", "只", 16, 3840, 0.35, 1.5, "compatible"),
    ("M05", "液冷冷板", "铜基微通道冷板 / 8卡GPU直触", "瓶颈", "A", "套", 8, 1920, 1.20, 1.8, "none"),
    ("M06", "高速背板连接器", "224G高速背板连接器 + 内部铜缆", "瓶颈", "A", "套", 1, 240, 2.40, 1.5, "none"),
    ("M07", "高端MLCC", "0201/0402 高容MLCC 车规级", "瓶颈", "C", "千只", 12, 2880, 0.02, 1.2, "compatible"),
    ("M08", "800G光模块", "800G OSFP DR8 光模块", "杠杆", "B", "只", 8, 1920, 0.12, 1.4, "direct"),
    ("M09", "企业级NVMe SSD", "E3.S 3.84TB PCIe5.0 企业级", "杠杆", "C", "只", 8, 1920, 0.09, 1.3, "direct"),
    ("M10", "CRPS电源模块", "CRPS 5.5kW 钛金 冗余电源", "杠杆", "B", "只", 8, 1920, 2.10, 1.5, "direct"),
    ("M11", "机箱钣金与散热模组", "8U机箱钣金 + 风墙散热模组", "一般", "C", "套", 1, 240, 38.0, 2.6, "direct"),
]

materials = []
# 运输方式（D-01 运费模型前提，D-01-r1 细化）：
#   专车 = 精密液冷件（冷板/快接头）需气垫防震专车 + 重型钣金按重量包车；
#          气垫车以9.6m为主，小批量也摊整车 —— 这是 M04"低价远供TCO反而最高"的物理来源
#   零担 = 标准电子件（板卡/连接器/光模块/电源/SSD/MLCC）走零担物流，
#          按最低票费+重量费率，运费占比很小（符合行业实际）
TRANSPORT_MODE = {"M03": "零担", "M06": "零担", "M08": "零担",
                  "M10": "零担", "M09": "零担", "M07": "零担"}
for mid, name, spec, kt, crit, unit, qps, dem, wt, vr, alt in MATERIAL_ROWS:
    materials.append({
        "material_id": mid, "name": name, "spec": spec,
        "kraljic_type": kt, "criticality": crit, "unit": unit,
        "qty_per_server": qps, "annual_demand": dem,
        "unit_weight_kg": wt, "volumetric_ratio": vr,
        "alternate_path": alt,
        "transport_mode": TRANSPORT_MODE.get(mid, "专车"),
    })
MAT = {m["material_id"]: m for m in materials}

# ---------------------------------------------------------------- 供料关系
# 字段顺序：物料, 供应商, 单价, 币种, MOQ, 月产能, 在册, 活跃, 份额,
#          认证态, 认证周期周, 承诺交期周, 目标不合格率, 目标准时率
RELATION_ROWS = [
    # M03 26层HDI计算板 —— 关键件，认证周期长，区域集中
    ("M03", "SUP04", 4200.0, "CNY", 50, 260, True, True, 0.55, "已认证", 16, 6, 0.004, 0.975),
    ("M03", "SUP05", 3860.0, "CNY", 80, 180, True, True, 0.30, "已认证", 16, 7, 0.009, 0.945),
    ("M03", "SUP06", 3420.0, "CNY", 150, 320, True, False, 0.0, "需验证", 16, 10, 0.016, 0.885),
    # M05 液冷冷板
    ("M05", "SUP01", 1180.0, "CNY", 100, 900, True, True, 0.55, "已认证", 14, 4, 0.003, 0.982),
    ("M05", "SUP02", 1040.0, "CNY", 150, 700, True, True, 0.30, "已认证", 14, 5, 0.008, 0.951),
    ("M05", "SUP03", 960.0, "CNY", 300, 1400, True, False, 0.0, "需验证", 16, 9, 0.014, 0.893),
    # M04 液冷UQD快接头（演示主角：三家全部活跃，TCO 结构差异最大化）
    ("M04", "SUP01", 1180.0, "CNY", 200, 8000, True, True, 0.55, "已认证", 12, 3, 0.003, 0.982),
    ("M04", "SUP02", 1090.0, "CNY", 100, 5000, True, True, 0.30, "已认证", 12, 5, 0.008, 0.945),
    ("M04", "SUP03", 960.0, "CNY", 150, 12000, True, True, 0.15, "需验证", 16, 8, 0.012, 0.890),
    # M06 高速背板连接器
    ("M06", "SUP07", 2650.0, "CNY", 30, 400, True, True, 0.55, "已认证", 14, 5, 0.003, 0.978),
    ("M06", "SUP08", 2410.0, "CNY", 50, 300, True, True, 0.30, "已认证", 14, 6, 0.009, 0.942),
    ("M06", "SUP09", 2180.0, "CNY", 100, 600, True, False, 0.0, "需验证", 18, 10, 0.015, 0.888),
    # M08 800G光模块
    ("M08", "SUP10", 5800.0, "CNY", 100, 5000, True, True, 0.60, "已认证", 10, 6, 0.004, 0.972),
    ("M08", "SUP11", 5250.0, "CNY", 150, 4000, True, True, 0.40, "已认证", 10, 8, 0.011, 0.936),
    ("M08", "SUP12", 4980.0, "CNY", 300, 6000, True, False, 0.0, "需验证", 12, 10, 0.017, 0.880),
    # M10 CRPS电源
    ("M10", "SUP13", 1560.0, "CNY", 100, 3000, True, True, 0.40, "已认证", 8, 4, 0.003, 0.980),
    ("M10", "SUP14", 1450.0, "CNY", 150, 2600, True, True, 0.30, "已认证", 8, 5, 0.007, 0.952),
    ("M10", "SUP15", 1390.0, "CNY", 200, 2200, True, True, 0.20, "已认证", 8, 6, 0.012, 0.925),
    ("M10", "SUP16", 1280.0, "CNY", 400, 3500, True, True, 0.10, "需验证", 10, 9, 0.018, 0.878),
    # M09 NVMe SSD（2 原厂 + 1 代理）
    ("M09", "SUP17", 3200.0, "CNY", 50, 4000, True, True, 0.40, "已认证", 6, 5, 0.002, 0.985),
    ("M09", "SUP18", 3050.0, "CNY", 80, 3500, True, True, 0.30, "已认证", 6, 6, 0.005, 0.962),
    ("M09", "SUP19", 2780.0, "CNY", 100, 3000, True, True, 0.20, "已认证", 6, 6, 0.010, 0.930),
    ("M09", "SUP20", 2650.0, "CNY", 150, 5000, True, True, 0.10, "已认证", 4, 4, 0.013, 0.905),
    # M07 MLCC —— 名义多源陷阱：在册 5 家，实际 85% 压在 SUP21
    ("M07", "SUP21", 46.0, "CNY", 200, 60000, True, True, 0.85, "已认证", 8, 5, 0.002, 0.986),
    ("M07", "SUP22", 39.0, "CNY", 300, 40000, True, True, 0.15, "已认证", 8, 6, 0.011, 0.928),
    ("M07", "SUP23", 37.0, "CNY", 500, 35000, True, False, 0.0, "需验证", 10, 8, 0.016, 0.895),
    ("M07", "SUP24", 35.0, "CNY", 800, 50000, True, False, 0.0, "需验证", 10, 9, 0.019, 0.882),
    ("M07", "SUP25", 36.0, "CNY", 400, 30000, True, False, 0.0, "未认证", 12, 10, 0.021, 0.870),
    # M11 机箱钣金（背景件，不参与核心排名）
    ("M11", "SUP26", 8600.0, "CNY", 20, 400, True, True, 0.65, "已认证", 4, 3, 0.006, 0.972),
    ("M11", "SUP27", 7800.0, "CNY", 30, 350, True, True, 0.35, "已认证", 4, 4, 0.013, 0.930),
    ("M11", "SUP28", 7400.0, "CNY", 50, 500, True, False, 0.0, "需验证", 6, 6, 0.020, 0.880),
    # M01 GPU —— 单一来源，配额制
    ("M01", "SUP29", 245000.0, "USD", 8, 200, True, True, 1.0, "已认证", 24, 26, 0.0005, 0.960),
    # M02 HBM —— 寡头，随 GPU 板载
    ("M02", "SUP29", 18000.0, "USD", 8, 200, True, True, 0.60, "已认证", 24, 26, 0.0005, 0.960),
    ("M02", "SUP17", 17200.0, "USD", 16, 150, True, True, 0.40, "已认证", 24, 24, 0.0008, 0.950),
]

FX = {"CNY": 1.0, "USD": 7.15}

# MOQ 校准（决议 D-07：月度分得量必须 ≥ MOQ，否则该供应商无法活跃）
# 覆盖值按 年需求×份额/12 反推，保证基准份额可行；
# M04 保留较大 MOQ（150/80/40），用于演示"紧急小批量 120 只时主供因 MOQ 出局"。
MOQ_OVERRIDE = {
    ("M03", "SUP05"): 40,
    ("M05", "SUP01"): 80, ("M05", "SUP02"): 40,
    ("M04", "SUP01"): 150, ("M04", "SUP02"): 80, ("M04", "SUP03"): 40,
    ("M06", "SUP07"): 10, ("M06", "SUP08"): 5,
    ("M08", "SUP10"): 80, ("M08", "SUP11"): 60,
    ("M10", "SUP13"): 60, ("M10", "SUP14"): 40, ("M10", "SUP15"): 30, ("M10", "SUP16"): 15,
    ("M09", "SUP18"): 40, ("M09", "SUP19"): 30, ("M09", "SUP20"): 15,
    ("M07", "SUP22"): 30,
    ("M11", "SUP26"): 10, ("M11", "SUP27"): 5,
}
RELATION_ROWS = [
    (r[0], r[1], r[2], r[3], MOQ_OVERRIDE.get((r[0], r[1]), r[4]), *r[5:])
    for r in RELATION_ROWS
]


def haversine(lat1, lng1, lat2, lng2):
    """两点球面距离（km）。海外供应商不参与公路里程计算。"""
    r = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = p2 - p1
    dl = math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


relations = []
routes = []
targets = {}   # (material_id, supplier_id) -> (defect_rate, ontime_rate)

for i, row in enumerate(RELATION_ROWS, start=1):
    (mid, sid, price, cur, moq, cap, avl, active, share,
     cert, cert_weeks, lead_weeks, defect, ontime) = row
    rid = f"R{i:03d}"
    relations.append({
        "relation_id": rid,
        "material_id": mid,
        "supplier_id": sid,
        "unit_price": price,
        "currency": cur,
        "fx_rate": FX[cur],
        "moq": moq,
        "monthly_capacity": cap,
        "on_avl": avl,
        "is_active": active,
        "allocated_share": share,
        "cert_status": cert,
        "cert_lead_weeks": cert_weeks,
        "promised_lead_weeks": lead_weeks,
        "price_valid_from": "2026-01-01",
    })
    targets[(mid, sid)] = (defect, ontime)

    sup = SUP[sid]
    if sup["province"] == "海外":
        dist, hours, mode, truck, load = 0.0, lead_weeks * 7 * 24, "海运+空运", "海外", 0
    else:
        straight = haversine(sup["lat"], sup["lng"], SITE["lat"], SITE["lng"])
        dist = round(straight * 1.28, 1)          # 公路绕行系数 1.28（非真实路网）
        speed = 62.0 if dist < 300 else 55.0
        hours = round(dist / speed + 1.5, 1)      # 含装卸
        mode = "高速" if dist < 400 else ("国道" if dist < 900 else "铁路")
        truck = "4.2m厢车" if dist < 300 else "9.6m厢车"
        # 单趟装载量：按物料体积重与车厢容积估算（示意值）
        mat = MAT[mid]
        vol_per_unit = mat["unit_weight_kg"] * mat["volumetric_ratio"] / 1000.0
        box_vol = 18.0 if truck == "4.2m厢车" else 52.0
        load = max(1, int(box_vol / max(vol_per_unit, 0.0005)))
    routes.append({
        "route_id": f"RT{i:03d}",
        "supplier_id": sid,
        "site_id": "S01",
        "material_id": mid,
        "mode": mode,
        "distance_km": dist,
        "transit_hours": hours,
        "truck_type": truck,
        "load_qty_per_trip": load,
    })

# ---------------------------------------------------------------- 订单流水
# 绩效指标（OTD / OTIF / 不合格率 / 交期波动）全部从这里派生，禁止手填绩效值。
# 结构：框架批次（满足 MOQ）→ 分批叫料（release，行业常见的"框架合同+分批交付"）。
# 每条 release 是一个订单行，OTD/OTIF 按订单行统计（决议 D-05）。
base_orders = []
for rel in relations:
    mid, sid = rel["material_id"], rel["supplier_id"]
    mat = MAT[mid]
    defect_t, ontime_t = targets[(mid, sid)]

    if not rel["is_active"]:
        n_orders = 2 if rel["cert_status"] == "需验证" else 0
        annual_qty = mat["annual_demand"] * 0.02
    else:
        annual_qty = mat["annual_demand"] * rel["allocated_share"]
        # 批次量不低于 MOQ；批次数由年需求/MOQ 决定，上限双周批
        n_orders = max(3, min(26, int(annual_qty // max(rel["moq"], 1))))

    for k in range(n_orders):
        span = (END_DATE - START_DATE).days
        od = START_DATE + timedelta(days=int(span * (k + random.random()) / max(n_orders, 1)))
        lead_days = rel["promised_lead_weeks"] * 7
        promised = od + timedelta(days=lead_days)
        if promised > END_DATE:
            continue
        lot = max(1, int(round(annual_qty / max(n_orders, 1) * random.uniform(0.85, 1.15))))
        if not rel["is_active"]:
            lot = max(1, rel["moq"] // 4)
        base_orders.append((rel, od, promised, lot, defect_t, ontime_t))

# 分批叫料：把每个框架批次拆成若干 release，使总订单行接近 800（决议 D-05）
TARGET_LINES = 1000
n_release = max(2, min(8, round(TARGET_LINES / max(len(base_orders), 1))))

orders = []
oid = 0
for rel, od, promised, lot, defect_t, ontime_t in base_orders:
    # 大批次多拆、小批次少拆
    r = n_release if lot >= rel["moq"] else max(1, n_release // 2)
    per = max(1, lot // r)
    for j in range(r):
        oid += 1
        rel_od = od + timedelta(days=j * 7)
        rel_promised = promised + timedelta(days=j * 7)
        if rel_promised > END_DATE:
            continue
        qty = per if j < r - 1 else max(1, lot - per * (r - 1))
        orders.append({
            "order_id": f"PO{oid:05d}",
            "material_id": rel["material_id"],
            "supplier_id": rel["supplier_id"],
            "qty": qty,
            "order_date": rel_od.isoformat(),
            "promised_date": rel_promised.isoformat(),
            "actual_date": rel_promised.isoformat(),
            "qty_defect": 0,
            "received_full": True,
            "unit_price_at_order": rel["unit_price"],
            "_key": (rel["material_id"], rel["supplier_id"]),
            "_ontime_t": ontime_t,
            "_defect_t": defect_t,
        })

# 分层抽样校准：按关系组把迟到/短交/不合格精确落到目标比率附近，
# 避免小样本二项噪声让硬门槛随机误杀（演示数据必须可控、可复现）。
groups = {}
for o in orders:
    groups.setdefault(o["_key"], []).append(o)
for key, rows in groups.items():
    n = len(rows)
    ontime_t = rows[0]["_ontime_t"]
    defect_t = rows[0]["_defect_t"]
    idx = list(range(n))
    random.shuffle(idx)
    n_late = int(round(n * (1 - ontime_t)))
    n_short = int(round(n * (0.005 + (1 - ontime_t) * 0.15)))
    late_set = set(idx[:n_late])
    short_set = set(idx[n_late:n_late + n_short]) if n_late + n_short <= n else set(idx[:n_short])
    for i, o in enumerate(rows):
        pd = date.fromisoformat(o["promised_date"])
        if i in late_set:
            delay = random.randint(1, max(2, int(round((1 - ontime_t) * 45))))
        else:
            delay = random.randint(-3, 0)
        actual = pd + timedelta(days=delay)
        if actual > END_DATE:
            actual = END_DATE
        o["actual_date"] = actual.isoformat()
        o["received_full"] = i not in short_set
    # 不合格数：总量精确逼近 目标率×总数量，再按行分摊
    total_qty = sum(o["qty"] for o in rows)
    target_defect = int(round(total_qty * defect_t))
    for o in rows:
        o["qty_defect"] = int(o["qty"] * defect_t)
    remainder = target_defect - sum(o["qty_defect"] for o in rows)
    spread_idx = list(range(n))
    random.shuffle(spread_idx)
    k = 0
    while remainder > 0 and k < 10 * n:
        o = rows[spread_idx[k % n]]
        if o["qty_defect"] < o["qty"]:
            o["qty_defect"] += 1
            remainder -= 1
        k += 1
    for o in rows:
        del o["_key"], o["_ontime_t"], o["_defect_t"]

# ---------------------------------------------------------------- 库存
# 刻意埋钩子：M05 冷板、M04 快接头、M07 MLCC 覆盖天数偏低，用于断供演示
INVENTORY_ROWS = [
    # material, supplier(主供), safety, current, daily_usage
    ("M03", "SUP04", 96, 142, 6.4),
    ("M05", "SUP01", 80, 31, 6.4),    # 覆盖 4.8 天 —— 台风断供演示主料
    ("M04", "SUP01", 64, 51, 12.8),   # 覆盖 4.0 天 —— 断供演示
    ("M06", "SUP07", 12, 26, 0.8),
    ("M08", "SUP10", 120, 268, 6.4),
    ("M10", "SUP13", 110, 233, 6.4),
    ("M09", "SUP17", 130, 296, 6.4),
    ("M07", "SUP21", 360, 88, 9.6),   # 覆盖 9.2 天
    ("M11", "SUP26", 14, 33, 0.8),
    ("M01", "SUP29", 160, 402, 6.4),
    ("M02", "SUP29", 160, 418, 6.4),
]
# 在途库存（D-08：覆盖天数计入 arrival ≤ T 的在途）。
# 固定常量表，不走随机流——不影响 orders 等既有表的复现。
# eta_day = 距数据截至日（模拟第 0 天）的到货天数；已发货在途不因供应商停产而消失，
# 但"港口拥堵"事件下受影响供应商的在途被堵在港口，模拟时不计入（engine 内处理）。
IN_TRANSIT_ROWS = {
    "M03": [("SUP04", 45, 5)],
    "M05": [("SUP01", 32, 8)],    # 晚于 7 天演示窗口到货——保住断供钩子
    "M04": [("SUP01", 40, 9)],    # 同上
    "M06": [("SUP07", 6, 12)],
    "M08": [("SUP10", 45, 6)],
    "M10": [("SUP13", 45, 7)],
    "M09": [("SUP17", 45, 10)],
    "M07": [("SUP21", 60, 5)],
    "M11": [("SUP26", 6, 14)],
    "M01": [("SUP29", 96, 21)],
    "M02": [("SUP29", 96, 21)],
}
inventory = []
for mid, sid, ss, cs, du in INVENTORY_ROWS:
    inventory.append({
        "material_id": mid,
        "supplier_id": sid,
        "safety_stock": ss,
        "current_stock": cs,
        "daily_usage": du,
        "reorder_point": round(ss * 1.35, 1),
        "coverage_days": round(cs / du, 2),
        "in_transit": [{"supplier_id": s, "qty": q, "eta_day": e} for s, q, e in IN_TRANSIT_ROWS[mid]],
    })

# ---------------------------------------------------------------- 落盘
def dump(name, obj):
    p = os.path.join(DATA, name)
    with open(p, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=1)
    print(f"  {name:<26} {len(obj) if isinstance(obj, list) else 1:>5} 条")


print("生成数据层（seed=%d）" % SEED)
dump("suppliers.json", suppliers)
dump("materials.json", materials)
dump("material_supplier.json", relations)
dump("sites.json", [SITE])
dump("routes.json", routes)
dump("inventory.json", inventory)
dump("orders.json", orders)
dump("meta.json", {
    "data_version": "v1.0",
    "generated_at": END_DATE.isoformat(),
    "seed": SEED,
    "disclaimer": "模拟数据，企业名称为虚构，产业描述参照公开资料。仅用于方法演示，非真实企业信息。",
    "distance_note": "路线距离 = 球面直线距离 × 1.28 公路绕行系数，为示意值，非真实路网测算。",
})

# 同时导出 CSV，便于人工查看与将来对接 ERP 字段映射
for name, rows in [("suppliers", suppliers), ("materials", materials),
                   ("material_supplier", relations), ("orders", orders)]:
    if rows:
        p = os.path.join(DATA, name + ".csv")
        with open(p, "w", encoding="utf-8-sig", newline="") as f:
            w = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
            w.writeheader()
            w.writerows(rows)

print("\n关键校验点：")
print("  供应商 %d 家 / 物料 %d 条 / 关系 %d 条 / 订单 %d 行"
      % (len(suppliers), len(materials), len(relations), len(orders)))
gd = [s for s in suppliers if s["city"] in ("东莞", "深圳", "惠州")]
print("  深莞惠供应商 %d 家（集中度钩子）" % len(gd))
low = [i for i in inventory if i["coverage_days"] < 10]
print("  覆盖天数 <10 天的物料 %d 条：%s" % (len(low), ", ".join(i["material_id"] for i in low)))
multi = {}
for r in relations:
    multi.setdefault(r["supplier_id"], []).append(r["material_id"])
print("  兼供两种及以上物料的供应商：%s"
      % ", ".join(f"{k}({'/'.join(v)})" for k, v in multi.items() if len(v) > 1))
