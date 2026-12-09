# -*- coding: utf-8 -*-
"""
renumber_materials_r45.py —— D-06-r45 一次性物料编号迁移（勿重复运行）

背景：左侧物料栏按 Kraljic 分类（战略＞瓶颈＞杠杆＞一般）＋同档年采购额降序排序，
而 M01–M11 原编号沿用数据文件生成顺序，导致编号与左栏从上至下不一致（如 B300 在
左栏第 1 位却编号 M10）。本脚本按左栏实际顺序重排编号：

  新 M01 = B300 GPU加速卡（旧 M10）
  新 M02 = HBM3e显存（旧 M11）
  新 M03 = 26层HDI计算板（旧 M01）
  新 M04 = 液冷UQD快接头（旧 M03）
  新 M05 = 液冷冷板（旧 M02）
  新 M06 = 高速背板连接器（旧 M04）
  新 M07 = 高端MLCC（旧 M08）
  新 M08 = 800G光模块（旧 M05）
  新 M09 = 企业级NVMe SSD（旧 M07）
  新 M10 = CRPS电源模块（旧 M06）
  新 M11 = 机箱钣金与散热模组（旧 M09）

做法：对白名单文本文件做单遍正则替换（占位映射，避免 M01→M03 与 M03→M04 链式覆盖）；
materials.json / materials.csv 额外按新编号排序，使文件顺序与编号、左栏三者一致。
js/ai.js、js/app.js 含需人工修正的别名表/深链兼容，不在本脚本内；
js/data.js 由 build_frontend.py 重新打包，不手改。
"""
import json
import os
import re
import sys

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

OLD_TO_NEW = {
    "M01": "M03", "M02": "M05", "M03": "M04", "M04": "M06", "M05": "M08",
    "M06": "M10", "M07": "M09", "M08": "M07", "M09": "M11", "M10": "M01", "M11": "M02",
}

# 前后不能是字母/数字，避免误伤 echarts 压缩代码里的 M10 之类标识符
PAT = re.compile(r"(?<![A-Za-z0-9])M(?:0[1-9]|1[01])(?![0-9])")

WHITELIST = [
    "config/cost_model.yaml",
    "data/derived.json",
    "data/inventory.json",
    "data/material_supplier.csv",
    "data/material_supplier.json",
    "data/materials.csv",
    "data/materials.json",
    "data/orders.csv",
    "data/orders.json",
    "data/routes.json",
    "data/sim_cases.json",
    "js/core.js",
    "scripts/data_gen.py",
    "scripts/engine.py",
    "scripts/test_core_parity.js",
    "scripts/validate_diff.py",
]


def migrate_text(text):
    return PAT.sub(lambda m: OLD_TO_NEW[m.group(0)], text)


def main():
    dry = "--dry" in sys.argv
    total = 0
    for rel in WHITELIST:
        p = os.path.join(BASE, rel.replace("/", os.sep))
        with open(p, "r", encoding="utf-8", newline="") as f:
            raw = f.read()
        n = len(PAT.findall(raw))
        total += n
        new = migrate_text(raw)
        if not dry and new != raw:
            with open(p, "w", encoding="utf-8", newline="") as f:
                f.write(new)
        print(f"{'[dry] ' if dry else ''}{rel}: {n} 处")

    # materials.json：按新编号排序数组（保持原文件 1 空格缩进、CRLF、无尾换行）
    mp = os.path.join(BASE, "data", "materials.json")
    with open(mp, "r", encoding="utf-8", newline="") as f:
        mats = json.load(f)
    mats.sort(key=lambda x: x["material_id"])
    out = json.dumps(mats, ensure_ascii=False, indent=1).replace("\n", "\r\n")
    if not dry:
        with open(mp, "w", encoding="utf-8", newline="") as f:
            f.write(out)
    print("materials.json 数组已按 M01..M11 排序" if not dry else "[dry] materials.json 将排序")

    # materials.csv：数据行按首列编号排序，保留 CRLF 与末尾换行
    cp = os.path.join(BASE, "data", "materials.csv")
    with open(cp, "r", encoding="utf-8", newline="") as f:
        lines = f.read().splitlines()
    header, rows = lines[0], lines[1:]
    rows.sort(key=lambda ln: ln.split(",", 1)[0])
    cout = "\r\n".join([header] + rows) + "\r\n"
    if not dry:
        with open(cp, "w", encoding="utf-8", newline="") as f:
            f.write(cout)
    print("materials.csv 数据行已按 M01..M11 排序" if not dry else "[dry] materials.csv 将排序")

    print(f"合计替换 {total} 处（不含排序）")


if __name__ == "__main__":
    main()
