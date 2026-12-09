# -*- coding: utf-8 -*-
"""fetch_subgeo.py v2 — 市/区县边界+标注（D-04-r8）
范围升级：供应商省 ∪ 供应干线真实轨迹穿过的省（含本厂省）= "供应链路过省区"。
路过省区：地级市简化边界（dp 0.003°）+ 全部地级市的区县简化边界（dp 0.006°）+中心点；
其余省：仅地级市中心点+名称。直辖市省级直出区县（含边界）。
来源：阿里云 DataV 公开行政区划（与省界同源）。产出 assets/subgeo.json。
"""
import concurrent.futures as cf
import json
import os
import re
import sys
import urllib.request
import urllib.error

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from fetch_routes_tianditu import dp

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
URL = "https://geo.datav.aliyun.com/areas_v3/bound/%d_full.json"
SUF = re.compile(r"(维吾尔自治区|壮族自治区|回族自治区|自治区|特别行政区|省|市)$")


def norm(name):
    return SUF.sub("", name)


def load(p):
    with open(os.path.join(BASE, p), encoding="utf-8") as f:
        return json.load(f)


def get(adcode):
    for i in range(3):
        try:
            with urllib.request.urlopen(URL % adcode, timeout=40) as r:
                return json.loads(r.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            if e.code == 404:
                print("  404 skip", adcode, flush=True)
                return None
            if i == 2:
                raise
    return None


def rings_simplified(geom, tol):
    out = []
    t = geom.get("type")
    polys = geom["coordinates"] if t == "MultiPolygon" else [geom["coordinates"]]
    for poly in polys:
        for ring in poly[:1]:
            pts = [tuple(p) for p in ring]
            # 闭合环首尾重复会让 DP 基线退化→整环被丢；先开环简化再补闭合点
            if len(pts) > 1 and pts[0] == pts[-1]:
                pts = pts[:-1]
            if len(pts) < 4:
                continue
            s = dp(pts, tol)
            if len(s) >= 3:
                s = s + [s[0]]
                out.append([[round(p[0], 4), round(p[1], 4)] for p in s])
    return out


def pip(pt, rings):
    x, y = pt
    inside = False
    for ring in rings:
        n = len(ring)
        j = n - 1
        for i in range(n):
            xi, yi = ring[i]
            xj, yj = ring[j]
            if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / ((yj - yi) or 1e-12) + xi:
                inside = not inside
            j = i
    return inside


def traversed_provinces():
    china = load("assets/china.json")
    prov_rings = {}
    for f in china["features"]:
        p = f["properties"]
        if p.get("level") != "province":
            continue
        g = f["geometry"]
        polys = g["coordinates"] if g["type"] == "MultiPolygon" else [g["coordinates"]]
        prov_rings[norm(p["name"])] = [poly[0] for poly in polys]
    sups = load("data/suppliers.json")
    need = {s["province"] for s in sups if s["province"] != "海外"}
    rr = load("assets/real_routes.json")["routes"]
    pts = []
    for v in rr.values():
        cs = v.get("coords") or []
        if not cs:
            continue
        if v.get("kind") == "rail_schematic" and len(cs) == 2:
            # 铁路示意直线：插值采样，途经省同样算"路过"
            (x0, y0), (x1, y1) = cs
            cs = [[x0 + (x1 - x0) * i / 40, y0 + (y1 - y0) * i / 40] for i in range(41)]
        step = max(1, len(cs) // 40)
        pts.extend(cs[::step])
        pts.append(cs[-1])
    hit = set()
    for pt in pts:
        for name, rings in prov_rings.items():
            if name in hit:
                continue
            xs = [q[0] for q in rings[0]]
            ys = [q[1] for q in rings[0]]
            if not (min(xs) - .3 <= pt[0] <= max(xs) + .3 and min(ys) - .3 <= pt[1] <= max(ys) + .3):
                continue
            if any(pip(pt, [r]) for r in rings):
                hit.add(name)
    return need | hit


def main():
    china = load("assets/china.json")
    need = traversed_provinces()
    print("供应链路过省区:", sorted(need), flush=True)
    provs = [(f["properties"]["adcode"], norm(f["properties"]["name"]))
             for f in china["features"]
             if f["properties"].get("level") == "province" and f["properties"]["adcode"] != 100000]
    out = {"source": "阿里云 DataV 公开行政区划；供应链路过省区含简化市界与区县界",
           "prov": {}, "dist": {}, "muni": [], "scoped": sorted(need)}

    def work_prov(item):
        adcode, pname = item
        g = get(adcode)
        if g is None:
            out["prov"][pname] = {"cities": []}
            return pname, 0, False
        cities = []
        muni = False
        scoped = pname in need
        for f in g["features"]:
            p = f["properties"]
            if p.get("level") == "district":
                muni = True
            c = {"name": norm(p["name"]), "adcode": p["adcode"],
                 "center": [round(x, 4) for x in (p.get("center") or p.get("centroid"))]}
            if scoped:
                c["poly"] = rings_simplified(f["geometry"], 0.003 if not muni else 0.006)
            cities.append(c)
        if muni:
            out["muni"].append(pname)
            out["dist"][str(adcode)] = [{"name": c["name"], "center": c["center"],
                                         "poly": c.get("poly", [])} for c in cities]
            cities = []
        out["prov"][pname] = {"cities": cities}
        return pname, len(cities), muni

    with cf.ThreadPoolExecutor(6) as ex:
        for r in ex.map(work_prov, provs):
            print("prov", r, flush=True)

    city_jobs = []
    for pname in sorted(need):
        for c in out["prov"].get(pname, {}).get("cities", []):
            city_jobs.append((pname, c["adcode"], c["name"]))

    def work_city(job):
        pname, adcode, cname = job
        g = get(adcode)
        if g is None:
            out["dist"][str(adcode)] = []
            return pname, cname, 0
        ds = []
        for f in g["features"]:
            p = f["properties"]
            ds.append({"name": norm(p["name"]),
                       "center": [round(x, 4) for x in (p.get("center") or p.get("centroid"))],
                       "poly": rings_simplified(f["geometry"], 0.006)})
        out["dist"][str(adcode)] = ds
        return pname, cname, len(ds)

    with cf.ThreadPoolExecutor(6) as ex:
        for r in ex.map(work_city, city_jobs):
            print("city", r, flush=True)

    p = os.path.join(BASE, "assets", "subgeo.json")
    with open(p, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    print("written", p, "%.1f KB" % (os.path.getsize(p) / 1024),
          "prov=", len(out["prov"]), "dist=", len(out["dist"]), flush=True)


if __name__ == "__main__":
    main()