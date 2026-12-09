# -*- coding: utf-8 -*-
"""fetch_tianditu.py — 天地图·国家地理信息公共服务平台 交通要素 WFS 抓取
数据源（公开 WFS，无密钥、AccessConstraints NONE）：
  http://gisserver.tianditu.gov.cn/TDTService/wfs
  LRDL 公路：RTEG='高' → 高速；RN LIKE 'G___' 且非高速 → 国道
  LRRL 铁路：GB 41xxxx（排除 43xxxx 城市轨道交通）
产出 assets/real_transport.json（简化后矢量，供离线打包）。
版权：数据来源天地图，界面与 README 须标注来源；本脚本仅做几何简化，不改变属性语义。
用法：python scripts/fetch_tianditu.py --hits   # 仅统计总量
      python scripts/fetch_tianditu.py          # 全量抓取+简化+落盘
"""
import argparse
import json
import math
import os
import sys
import time
import urllib.parse
import urllib.request

BASE = "http://gisserver.tianditu.gov.cn/TDTService/wfs"
BBOX_CN = (73.0, 17.0, 136.0, 55.0)
LAYERS = [
    ("hs", "TDTService:LRDL", "RTEG='高'"),
    ("gd", "TDTService:LRDL", "RN LIKE 'G___' AND RTEG<>'高'"),
    ("rail", "TDTService:LRRL", "GB>=410000 AND GB<420000"),
]
TOL = 0.008          # 简化容差（度，约 800m）
GRID = 6.0           # 分块边长（度）
OUT = os.path.join(os.path.dirname(__file__), "..", "assets", "real_transport.json")


def get(params, timeout=90, retries=3):
    url = BASE + "?" + urllib.parse.urlencode(params)
    for i in range(retries):
        try:
            with urllib.request.urlopen(url, timeout=timeout) as r:
                return json.loads(r.read().decode("utf-8"))
        except Exception as e:
            if i == retries - 1:
                raise
            time.sleep(2 + 2 * i)


def hits():
    for key, tn, cql in LAYERS:
        d = get({"service": "WFS", "version": "2.0.0", "request": "GetFeature",
                 "typeNames": tn, "outputFormat": "application/json",
                 "resultType": "hits", "CQL_FILTER": cql,
                 "bbox": "%f,%f,%f,%f,EPSG:4326" % BBOX_CN})
        print(key, tn, cql, "->", d.get("numberMatched"), flush=True)


def dp(points, tol):
    """Douglas-Peucker 简化（度空间）"""
    if len(points) < 3:
        return points
    keep = [False] * len(points)
    keep[0] = keep[-1] = True
    stack = [(0, len(points) - 1)]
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


def simplify_geom(geom, tol):
    t = geom.get("type")
    if t == "LineString":
        return [dp(geom["coordinates"], tol)]
    if t == "MultiLineString":
        return [dp(c, tol) for c in geom["coordinates"]]
    return []


def fetch():
    out = {"source": "天地图·国家地理信息公共服务平台 交通要素 WFS（LRDL/LRRL），几何经简化",
           "url": BASE, "tol_deg": TOL, "layers": {}}
    x0, y0, x1, y1 = BBOX_CN
    cells = []
    x = x0
    while x < x1:
        y = y0
        while y < y1:
            cells.append((x, y, min(x + GRID, x1), min(y + GRID, y1)))
            y += GRID
        x += GRID
    for key, tn, cql in LAYERS:
        seen = set()
        feats = []
        t0 = time.time()
        for ci, (a, b, c, d) in enumerate(cells):
            params = {"service": "WFS", "version": "2.0.0", "request": "GetFeature",
                      "typeNames": tn, "outputFormat": "application/json",
                      "CQL_FILTER": cql, "count": 1000000,
                      "bbox": "%f,%f,%f,%f,EPSG:4326" % (a, b, c, d)}
            try:
                resp = get(params)
            except Exception as e:
                print("  cell fail", key, ci, e, flush=True)
                continue
            for f in resp.get("features", []):
                oid = f["properties"].get("OBJECTID")
                if oid in seen:
                    continue
                seen.add(oid)
                lines = simplify_geom(f.get("geometry") or {}, TOL)
                lines = [ln for ln in lines if len(ln) >= 2]
                if not lines:
                    continue
                feats.append({"id": oid,
                              "rn": f["properties"].get("RN") or "",
                              "name": f["properties"].get("NAME") or "",
                              "lines": [[[round(p[0], 4), round(p[1], 4)] for p in ln] for ln in lines]})
            if ci % 10 == 0:
                print("  %s cell %d/%d feats=%d %.0fs" % (key, ci + 1, len(cells), len(feats), time.time() - t0), flush=True)
        out["layers"][key] = feats
        print(key, "done feats=", len(feats), "%.0fs" % (time.time() - t0), flush=True)
    with open(OUT, "w", encoding="utf-8") as fp:
        json.dump(out, fp, ensure_ascii=False, separators=(",", ":"))
    print("written", OUT, "%.1f MB" % (os.path.getsize(OUT) / 1e6), flush=True)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--hits", action="store_true")
    a = ap.parse_args()
    if a.hits:
        hits()
    else:
        fetch()