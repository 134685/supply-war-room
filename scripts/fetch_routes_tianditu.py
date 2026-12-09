# -*- coding: utf-8 -*-
"""fetch_routes_tianditu.py — 天地图驾车规划 API 取供应运输干线真实轨迹
密钥：config/tianditu_key.txt（服务端类型；仅本地脚本使用，不打包进前端/仓库）。
范围（用户决议 D-10-r3）：只做干线——mode=高速 的路线取真实驾车轨迹；
mode=铁路 保留示意直线（驾车 API 不覆盖铁路）；海运+空运（海外）不上图。
成本口径不变：routes.json 的 distance_km 仍为模型估算，真实里程仅作交叉校验存 meta。
运行：python scripts/fetch_routes_tianditu.py
"""
import json
import os
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
KEY = open(os.path.join(BASE, "config", "tianditu_key.txt"), encoding="utf-8").read().strip()
TOL = 0.004  # 简化容差（度，约 400m）


def load(p):
    with open(os.path.join(BASE, p), encoding="utf-8") as f:
        return json.load(f)


def dp(points, tol):
    if len(points) < 3:
        return points
    keep = [False] * len(points)
    keep[0] = keep[-1] = True
    stack = [(0, len(points) - 1)]
    import math
    while stack:
        a, b = stack.pop()
        if b <= a + 1:
            continue
        ax, ay = points[a]
        bx, by = points[b]
        dx, dy = bx - ax, by - ay
        norm = math.hypot(dx, dy) or 1e-12
        dmax, idx = -1.0, -1
        for i in range(a + 1, b):
            px, py = points[i]
            d = abs(dy * (px - ax) - dx * (py - ay)) / norm
            if d > dmax:
                dmax, idx = d, i
        if dmax > tol:
            keep[idx] = True
            stack.append((a, idx))
            stack.append((idx, b))
    return [p for p, k in zip(points, keep) if k]


def drive(orig, dest):
    ps = json.dumps({"orig": "%.6f,%.6f" % orig, "dest": "%.6f,%.6f" % dest, "style": "0"},
                    separators=(",", ":"))
    url = "http://api.tianditu.gov.cn/drive?" + urllib.parse.urlencode(
        {"postStr": ps, "type": "search", "tk": KEY})
    with urllib.request.urlopen(url, timeout=60) as r:
        raw = r.read().decode("utf-8", "replace")
    root = ET.fromstring(raw)
    dist = root.find(".//distance")
    rl = root.find(".//routelatlon")
    if dist is None or rl is None or not rl.text:
        raise RuntimeError("drive response missing distance/routelatlon: " + raw[:200])
    pts = []
    for tok in rl.text.split(";"):
        tok = tok.strip()
        if not tok:
            continue
        x, y = tok.split(",")
        pts.append((float(x), float(y)))
    return float(dist.text), pts


def main():
    sites = {s["site_id"]: s for s in load("data/sites.json")}
    sups = {s["supplier_id"]: s for s in load("data/suppliers.json")}
    routes = load("data/routes.json")
    out = {"source": "天地图·驾车规划 API（服务端密钥），2026-12-09 抓取，几何经 Douglas-Peucker 简化",
           "tol_deg": TOL, "routes": {}, "crosscheck": {}}
    devs = []
    for rt in routes:
        rid = rt["route_id"]
        sup = sups[rt["supplier_id"]]
        d_site = sites[rt["site_id"]]
        orig = (sup["lng"], sup["lat"])
        dest = (d_site["lng"], d_site["lat"])
        if rt["mode"] == "高速":
            km, pts = drive(orig, dest)
            simp = dp(pts, TOL)
            out["routes"][rid] = {"kind": "road_real", "real_km": round(km, 1),
                                  "coords": [[round(p[0], 4), round(p[1], 4)] for p in simp]}
            dev = abs(km - rt["distance_km"]) / rt["distance_km"] * 100
            devs.append(dev)
            print(rid, rt["supplier_id"], "real=%.1f model=%.1f dev=%.1f%% pts=%d" % (
                km, rt["distance_km"], dev, len(simp)), flush=True)
            time.sleep(0.35)
        elif rt["mode"] == "铁路":
            out["routes"][rid] = {"kind": "rail_schematic", "real_km": None,
                                  "coords": [[round(orig[0], 4), round(orig[1], 4)],
                                             [round(dest[0], 4), round(dest[1], 4)]]}
        else:
            out["routes"][rid] = {"kind": "overseas_skip", "real_km": None, "coords": []}
    if devs:
        devs.sort()
        out["crosscheck"] = {"n": len(devs), "mean_abs_dev_pct": round(sum(devs) / len(devs), 1),
                             "median_abs_dev_pct": round(devs[len(devs) // 2], 1),
                             "max_abs_dev_pct": round(devs[-1], 1)}
    p = os.path.join(BASE, "assets", "real_routes.json")
    with open(p, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    print("written", p, "%.1f KB" % (os.path.getsize(p) / 1024), out["crosscheck"], flush=True)


if __name__ == "__main__":
    main()