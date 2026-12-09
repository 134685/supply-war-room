# -*- coding: utf-8 -*-
"""gen_corridors_real.py — 命名交通走廊几何升级（折中方案 D-10-r4）
高速走廊：天地图驾车规划 style=0（最快，天然走高速）+ 途经城市作 waypoint 约束走向；
国道走廊：style=2（避开高速）+ waypoint 约束；
铁路走廊：驾车 API 不覆盖铁路，保留城市连线示意（界面标注）。
几何经 DP 简化 0.004°；整条带途经点失败时退化为逐城市对分段拼接。
产出 assets/corridors_real.json（schema 与 corridors.json 兼容，line 增加 geom 字段）。
密钥仅本地 config/tianditu_key.txt 使用，不打包。
"""
import json
import os
import sys
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from gen_corridors import EXPRESSWAY, NATIONAL, RAIL, NODES
from fetch_routes_tianditu import dp, TOL

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
KEY = open(os.path.join(BASE, "config", "tianditu_key.txt"), encoding="utf-8").read().strip()


def drive(orig, dest, mids, style):
    ps = {"orig": "%.6f,%.6f" % orig, "dest": "%.6f,%.6f" % dest, "style": str(style)}
    if mids:
        ps["mid"] = ";".join("%.6f,%.6f" % m for m in mids)
    url = "http://api.tianditu.gov.cn/drive?" + urllib.parse.urlencode(
        {"postStr": json.dumps(ps, separators=(",", ":")), "type": "search", "tk": KEY})
    with urllib.request.urlopen(url, timeout=90) as r:
        raw = r.read().decode("utf-8", "replace")
    root = ET.fromstring(raw)
    rl = root.find(".//routelatlon")
    if rl is None or not rl.text:
        raise RuntimeError("no routelatlon: " + raw[:160])
    pts = []
    for tok in rl.text.split(";"):
        tok = tok.strip()
        if tok:
            x, y = tok.split(",")
            pts.append((float(x), float(y)))
    return pts


def corridor_pts(cities, style):
    coords = [NODES[c] for c in cities]
    try:
        pts = drive(coords[0], coords[-1], coords[1:-1], style)
        time.sleep(0.3)
        return pts, "waypoint"
    except Exception as e:
        print("  waypoint fail, fallback pairwise:", e, flush=True)
    pts = []
    for a, b in zip(coords, coords[1:]):
        seg = drive(a, b, [], style)
        if pts and seg and pts[-1] == seg[0]:
            pts.extend(seg[1:])
        else:
            pts.extend(seg)
        time.sleep(0.3)
    return pts, "pairwise"


def build_real(lines, style):
    out = []
    for name, cities in lines:
        pts, how = corridor_pts(cities, style)
        simp = dp(pts, TOL)
        out.append({"name": name, "cities": cities, "geom": "road_real", "how": how,
                    "coords": [[round(p[0], 4), round(p[1], 4)] for p in simp]})
        print(name, how, "pts=%d" % len(simp), flush=True)
    return out


def build_schematic(lines):
    return [{"name": n, "cities": c, "geom": "schematic",
             "coords": [list(NODES[x]) for x in c]} for n, c in lines]


def main():
    obj = {
        "note": "命名交通走廊：高速/国道几何来自天地图驾车规划 API（途经城市 waypoint 约束，2026-12-09 抓取，经简化）；铁路为城市连线示意。非精确路网测绘。",
        "layers": {
            "expressway": {"label": "高速", "lines": build_real(EXPRESSWAY, 0)},
            "national": {"label": "国道", "lines": build_real(NATIONAL, 2)},
            "rail": {"label": "铁路", "lines": build_schematic(RAIL)},
        },
    }
    p = os.path.join(BASE, "assets", "corridors_real.json")
    with open(p, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, separators=(",", ":"))
    print("written", p, "%.1f KB" % (os.path.getsize(p) / 1024), flush=True)


if __name__ == "__main__":
    main()