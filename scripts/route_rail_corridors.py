# -*- coding: utf-8 -*-
"""route_rail_corridors.py —— 让外省铁路供货线沿“地图上已绘制的铁路走廊”走（D-06-r35）

原先 rail_schematic 只有两点直连，横穿省界像一条孤立的斜线，与图上灰色铁路走廊各走各的。
本脚本：
1) 读 assets/corridors_real.json 的 rail 折线（京广/京沪/京九/陇海/沪昆…），把顶点按同城合并成图；
2) 把供应商与本厂分别“投影”到最近的走廊线段上（阈值 60km，超出则退回最近顶点），
   这样两端只剩几十公里短驳，径路主体全部落在走廊上；
3) 在图上跑 Dijkstra，取「供应商→本厂」最短径路（可跨线换乘，如沪昆→京九在南昌换）；
4) 结果写回 assets/real_routes.json：kind=rail_corridor，coords=短驳+走廊径路+短驳，
   并记录 via（经由走廊序列）、rail_km、lead_km、tail_km。最后用 build_frontend.py 打包。

用法：python scripts/route_rail_corridors.py --dry   # 只看结果
      python scripts/route_rail_corridors.py         # 写回 assets/real_routes.json
"""
import heapq, json, math, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CORR = ROOT / "assets" / "corridors_real.json"
REAL = ROOT / "assets" / "real_routes.json"
DATA = ROOT / "data"
R = 6371.0
MAX_DANGLE = 60.0   # 端点投影/接入走廊的最大距离（km）
DANGLE_W = 4.0      # 短驳按 4 倍计入代价：公路短驳单价远高于铁路，避免为了少几十公里铁路而拉长卡车段


def hav(a, b):
    lon1, lat1 = a; lon2, lat2 = b
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = p2 - p1; dl = math.radians(lon2 - lon1)
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * R * math.asin(math.sqrt(h))


def proj_seg(pt, a, b):
    """把 pt 投影到线段 a-b（等距圆柱近似），返回 (距离km, t, 投影点)"""
    lat0 = math.radians((a[1] + b[1]) / 2)
    kx = math.cos(lat0)
    ax, ay = a[0] * kx, a[1]
    bx, by = b[0] * kx, b[1]
    px, py = pt[0] * kx, pt[1]
    vx, vy = bx - ax, by - ay
    L2 = vx * vx + vy * vy
    if L2 == 0:
        t = 0.0
    else:
        t = max(0.0, min(1.0, ((px - ax) * vx + (py - ay) * vy) / L2))
    q = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
    return hav(pt, q), t, q


def endpoint_cands(lines, pt, maxd):
    """端点→走廊的全部接入候选（每条线段一个投影，距离≤maxd），返回 [(dist,li,si,t,q)]"""
    cands = []
    for li, ln in enumerate(lines):
        cs = ln["coords"]
        for si in range(len(cs) - 1):
            d, t, q = proj_seg(pt, cs[si], cs[si + 1])
            if d <= maxd:
                cands.append((d, li, si, t, q))
    return cands


def refine(q, cs, si, snap_km=1.5):
    """投影点若紧贴线段端点（≤1.5km），直接吸附到该端点，避免生成微小楔点造成假换乘"""
    a, b = cs[si], cs[si + 1]
    if hav(q, a) <= snap_km:
        return a
    if hav(q, b) <= snap_km:
        return b
    return q


def insert_point(lines, li, si, t, q):
    """把投影点插入到对应线段，返回该点在 lines[li] 中的下标"""
    if t <= 1e-6:
        return si
    if t >= 1 - 1e-6:
        return si + 1
    cs = lines[li]["coords"]
    if hav(q, cs[si]) < 0.05:
        return si
    if hav(q, cs[si + 1]) < 0.05:
        return si + 1
    cs.insert(si + 1, [q[0], q[1]])
    return si + 1


def build_graph(lines, tol=0.02):
    nodes, adj = {}, {}

    def nid(lng, lat):
        key = (round(round(lng / tol) * tol, 3), round(round(lat / tol) * tol, 3))
        if key not in nodes:
            nodes[key] = [lng, lat]
        return key

    for ln in lines:
        ids = [nid(c[0], c[1]) for c in ln["coords"]]
        for i in range(len(ids) - 1):
            a, b = ids[i], ids[i + 1]
            if a == b:
                continue
            w = hav(nodes[a], nodes[b])
            adj.setdefault(a, []).append((b, w, ln["name"]))
            adj.setdefault(b, []).append((a, w, ln["name"]))
    return nodes, adj


def node_of(nodes, pt, tol=0.02):
    key = (round(round(pt[0] / tol) * tol, 3), round(round(pt[1] / tol) * tol, 3))
    return key if key in nodes else min(nodes, key=lambda n: hav(pt, nodes[n]))


def dijkstra(nodes, adj, starts, goals):
    dist = dict(starts); prev = {}
    pq = [(d, n) for n, d in starts.items()]
    heapq.heapify(pq)
    goal_set = set(goals)
    best_goal, best_cost = None, float("inf")
    while pq:
        d, n = heapq.heappop(pq)
        if d > dist.get(n, 1e18) + 1e-9:
            continue
        if d >= best_cost:
            break
        if n in goal_set and d + goals[n] < best_cost:
            best_cost, best_goal = d + goals[n], n
        for m, w, ln in adj.get(n, []):
            nd = d + w
            if nd < dist.get(m, 1e18) - 1e-9:
                dist[m] = nd; prev[m] = (n, ln)
                heapq.heappush(pq, (nd, m))
    if best_goal is None:
        return None, None, None
    path, elines, cur = [best_goal], [], best_goal
    while cur in prev:
        p, ln = prev[cur]
        path.append(p); elines.append(ln); cur = p
    path.reverse(); elines.reverse()
    return best_cost, path, elines


def dedupe_coords(coords):
    out = []
    for c in coords:
        if out and abs(out[-1][0] - c[0]) < 5e-4 and abs(out[-1][1] - c[1]) < 5e-4:
            continue
        out.append(c)
    return out


def corridor_seq(elines):
    seq = []
    for ln in elines:
        base = ln.replace("高铁", "铁路")
        if not seq or seq[-1] != base:
            seq.append(base)
    return seq


def main():
    dry = "--dry" in sys.argv
    corr = json.loads(CORR.read_text(encoding="utf-8"))
    real = json.loads(REAL.read_text(encoding="utf-8"))
    base_rail = corr["layers"]["rail"]["lines"]
    sups = {s["supplier_id"]: s for s in json.loads((DATA / "suppliers.json").read_text(encoding="utf-8"))}
    mats = {m["material_id"]: m for m in json.loads((DATA / "materials.json").read_text(encoding="utf-8"))}
    routes = json.loads((DATA / "routes.json").read_text(encoding="utf-8"))
    site = json.loads((DATA / "sites.json").read_text(encoding="utf-8"))[0]
    site_pt = [site["lng"], site["lat"]]

    print("%-6s %-4s %-3s %-5s %-18s %8s %7s %7s %7s  %s" %
          ("route", "sup", "prov", "mat", "name", "rail_km", "驳起km", "驳末km", "径路km", "经由走廊"))
    changed, report = 0, []
    for rt in routes:
        rid = rt["route_id"]; r = real["routes"].get(rid)
        if not r or r.get("kind") != "rail_schematic":
            continue
        s = sups[rt["supplier_id"]]
        src = [s["lng"], s["lat"]]
        # 每条线路独立拷贝走廊，投影后重建图（避免互相污染）
        lines = json.loads(json.dumps(base_rail))
        anchors = []
        for pt in (src, site_pt):
            cands = endpoint_cands(lines, pt, MAX_DANGLE)
            if not cands:
                nodes0, _ = build_graph(lines)
                n = min(nodes0, key=lambda k: hav(pt, nodes0[k]))
                anchors.append([(hav(pt, nodes0[n]), nodes0[n], "最近顶点")])
                continue
            by_line = {}
            for c in cands:
                by_line.setdefault(c[1], []).append(c)
            for li, items in by_line.items():
                for d, _li, si, t, q in sorted(items, key=lambda x: (x[2], x[3]), reverse=True):
                    qq = refine(q, lines[li]["coords"], si)
                    if qq is q and 1e-6 < t < 1 - 1e-6:
                        insert_point(lines, li, si, t, q)
            anchors.append([(d, refine(q, lines[li]["coords"], si), lines[li]["name"])
                            for d, li, si, t, q in cands])
        nodes, adj = build_graph(lines)
        starts, goals = {}, {}
        for d, q, _nm in anchors[0]:
            n = node_of(nodes, q)
            starts[n] = min(starts.get(n, 1e18), d * DANGLE_W)
        for d, q, _nm in anchors[1]:
            n = node_of(nodes, q)
            goals[n] = min(goals.get(n, 1e18), d * DANGLE_W)
        cost, path, elines = dijkstra(nodes, adj, starts, goals)
        if not path:
            print(rid, "无径路，跳过"); continue
        coords = [src] + [nodes[n] for n in path] + [site_pt]
        coords = [[round(c[0], 4), round(c[1], 4)] for c in dedupe_coords(coords)]
        rail_km = sum(hav(nodes[path[i]], nodes[path[i + 1]]) for i in range(len(path) - 1))
        lead = hav(src, nodes[path[0]])
        tail = hav(nodes[path[-1]], site_pt)
        via = "→".join(corridor_seq(elines))
        report.append((rid, s["short_name"], s["province"], rt["material_id"], mats[rt["material_id"]]["name"],
                       round(rail_km, 1), round(lead, 1), round(tail, 1), round(cost, 1), via))
        r["kind"] = "rail_corridor"
        r["coords"] = coords
        r["via"] = via
        r["rail_km"] = round(rail_km, 1)
        r["lead_km"] = round(lead, 1)
        r["tail_km"] = round(tail, 1)
        door = next((nm for d, q, nm in anchors[0] if d < 1e-6 or hav(q, nodes[path[0]]) < 0.05), None)
        r["door"] = (door + "站") if door else "最近走廊节点"
        changed += 1

    for row in report:
        print("%-6s %-4s %-3s %-5s %-18s %8.1f %7.1f %7.1f %7.1f  %s" % row)

    if dry:
        print("\n[dry] 未写文件，共 %d 条待改" % changed)
    else:
        REAL.write_text(json.dumps(real, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        print("\n已写回 assets/real_routes.json：%d 条改为 rail_corridor（%.1f KB）" % (changed, REAL.stat().st_size / 1024))


if __name__ == "__main__":
    main()
