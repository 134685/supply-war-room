# -*- coding: utf-8 -*-
"""calibrate_route_distance.py —— 用天地图驾车规划校准「计费里程」（D-06-r35）

原口径：routes.json 的 distance_km = 球面直线 × 1.28（示意值，meta 里写明“非真实路网”）。
新口径：
- 公路线（高速/零担/专车）：改用天地图驾车规划实测里程与真实轨迹（style=0 最快，天然走高速）；
- 铁路线：改用「沿铁路走廊的径路长度」（route_rail_corridors.py 算出的 rail_km + 两端短驳）；
  天地图驾车不覆盖铁路，实测公路里程仅作参考写入 api_km。
- 里程变了，duration 仍按原公式（<300km 62km/h，否则 55km/h，+1.5h 装卸）重算，便于对比口径。

结果：写回 data/routes.json；公路线同时刷新 assets/real_routes.json 的 coords/real_km；
缓存 assets/drive_cache.json（按 供应商→本厂 键，重复运行不再请求）。
用法：python scripts/calibrate_route_distance.py [--dry]
"""
import json, os, sys, time, urllib.parse, urllib.request
import xml.etree.ElementTree as ET

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from fetch_routes_tianditu import dp, TOL

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(BASE, "data")
ASSETS = os.path.join(BASE, "assets")
KEY = open(os.path.join(BASE, "config", "tianditu_key.txt"), encoding="utf-8").read().strip()
CACHE = os.path.join(ASSETS, "drive_cache.json")


def load(p):
    with open(p, encoding="utf-8") as f:
        return json.load(f)


def drive(orig, dest):
    ps = {"orig": "%.6f,%.6f" % tuple(orig), "dest": "%.6f,%.6f" % tuple(dest), "style": "0"}
    url = "http://api.tianditu.gov.cn/drive?" + urllib.parse.urlencode(
        {"postStr": json.dumps(ps, separators=(",", ":")), "type": "search", "tk": KEY})
    with urllib.request.urlopen(url, timeout=90) as r:
        raw = r.read().decode("utf-8", "replace")
    root = ET.fromstring(raw)
    km = root.find(".//distance")
    rl = root.find(".//routelatlon")
    if km is None or rl is None or not rl.text:
        raise RuntimeError("drive api bad response: " + raw[:200])
    pts = []
    for tok in rl.text.split(";"):
        tok = tok.strip()
        if tok:
            x, y = tok.split(",")
            pts.append((float(x), float(y)))
    return float(km.text), pts


def main():
    dry = "--dry" in sys.argv
    sup = {s["supplier_id"]: s for s in load(os.path.join(DATA, "suppliers.json"))}
    site = load(os.path.join(DATA, "sites.json"))[0]
    routes = load(os.path.join(DATA, "routes.json"))
    real = load(os.path.join(ASSETS, "real_routes.json"))
    cache = load(CACHE) if os.path.exists(CACHE) else {}

    print("%-6s %-4s %-3s %-6s %8s %8s %6s  %s" %
          ("route", "sup", "prov", "mode", "旧km", "新km", "变化", "口径"))
    changed = 0
    for rt in routes:
        s = sup[rt["supplier_id"]]
        if s["province"] == "海外":
            continue
        key = "%s->%s" % (rt["supplier_id"], rt["site_id"])
        r = real["routes"].get(rt["route_id"], {})
        api_km = None

        if rt["mode"] == "铁路":
            # 铁路运价里程 = 沿走廊径路长度（rail_km + 起驳 + 末驳）；天地图不覆盖铁路，不请求
            if r.get("kind") == "rail_corridor":
                new_km = round(r["rail_km"] + r["lead_km"] + r["tail_km"], 1)
            else:
                new_km = round(r.get("real_km") or rt["distance_km"], 1)
            basis = "走廊径路"
        else:
            # 公路线：优先用已抓取的天地图驾车实测里程（2026-12-09 抓取），缺失才补请求
            if r.get("real_km"):
                new_km = round(r["real_km"], 1)
                api_km = new_km
                basis = "天地图驾车"
            elif key in cache:
                new_km = cache[key]["km"]; api_km = new_km; basis = "天地图驾车"
            else:
                km, pts = drive([s["lng"], s["lat"]], [site["lng"], site["lat"]])
                cache[key] = {"km": round(km, 1),
                              "coords": [[round(p[0], 4), round(p[1], 4)] for p in dp(pts, TOL)]}
                new_km = cache[key]["km"]; api_km = new_km; basis = "天地图驾车"
                time.sleep(0.35)
        old = rt["distance_km"]

        rt["distance_km"] = new_km
        speed = 62.0 if new_km < 300 else 55.0
        rt["transit_hours"] = round(new_km / speed + 1.5, 1)
        pct = (new_km - old) / old * 100 if old else 0
        extra = "" if api_km is None else "（天地图驾车 %.1f km）" % api_km
        print("%-6s %-4s %-3s %-6s %8.1f %8.1f %5.1f%%  %s%s" %
              (rt["route_id"], s["short_name"], s["province"], rt["mode"], old, new_km, pct, basis, extra))
        changed += 1

    if dry:
        print("\n[dry] 未写文件，%d 条待校准" % changed)
        return

    with open(os.path.join(DATA, "routes.json"), "w", encoding="utf-8") as f:
        json.dump(routes, f, ensure_ascii=False, indent=1)
    with open(os.path.join(ASSETS, "real_routes.json"), "w", encoding="utf-8") as f:
        json.dump(real, f, ensure_ascii=False, separators=(",", ":"))
    with open(CACHE, "w", encoding="utf-8") as f:
        json.dump(cache, f, ensure_ascii=False, separators=(",", ":"))
    # meta 口径说明同步
    meta_p = os.path.join(DATA, "meta.json")
    meta = load(meta_p)
    meta["distance_note"] = ("公路线计费里程＝天地图驾车规划实测（style=0，2026-12-10 抓取）；"
                             "铁路线＝沿铁路走廊径路长度（示意走廊，两端含公路短驳）；海外为固定估算。")
    with open(meta_p, "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, indent=1)
    print("\n已校准 %d 条（routes.json / real_routes.json / drive_cache.json / meta.json）" % changed)


if __name__ == "__main__":
    main()
