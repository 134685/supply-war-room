/* ------------------------------------------------------------------
 * Supply War Room · 供应链战情室 —— B300 整机供应链沙盘
 * © 2026 H-N（GitHub: 134685）· 保留所有权利
 * 作品集展示仓库，仅供查看与学习；再分发、商用需作者书面许可（见 LICENSE）。
 * 仓库指纹：SWR-134685-HN-20261211-a7f3
 * 若在其他仓库/作品里看到本指纹或上述署名，说明内容源自本仓库。
 * ------------------------------------------------------------------ */
/* app.js —— 供应链看板前端（地图 / 面板 / 交互）
 * 计算全部走 js/core.js（与 scripts/engine.py 同口径），本文件只做渲染与交互。
 * 离线双击运行：数据由 build_frontend.py 打包注入。
 */
(function () {
  "use strict";
  const C = window.BOARD_CORE;
  const B = C.B, DER = C.DER, SC = C.SC;
  const SUP = C.SUP, MAT = C.MAT, DREL = C.DREL, SITE = C.SITE;

  const GEO_NAMES = window.CHINA_GEO.features.map(f => f.properties.name);
  const PROV_GEO = {};
  GEO_NAMES.forEach(n => PROV_GEO[C.normProv(n)] = n);

  // ---------- 主题：深色/浅色（D-06-r70 试验） ----------
  // 做法：不重写地图/图表的每一处配色，而在 setOption 前把 ECharts option 里的颜色串按表替换。
  // 好处是只有一张表要维护、整块可删；浅色模式直接原样返回，零风险。
  try {
    if (localStorage.getItem("swr-theme") === "dark") document.documentElement.dataset.theme = "dark";
  } catch (e) { /* file:// 下 localStorage 可能被禁，忽略 */ }
  const DARKC = {
    "#14243A": "#E6EEF9", "#FFFFFF": "#182739",
    "#6C7F96": "#94AAC5", "#5A6B82": "#94AAC5", "#54657B": "#94AAC5", "#4A5B72": "#94AAC5",
    "#A9BFD8": "#48627F", "#B9C9DC": "#374B64", "#8FA6BF": "#A8BCD2", "#9FB6CE": "#7F98B4",
    "#C6D7E8": "#26394F", "#DCE7F5": "#243448", "#F0F6FD": "#0C1726", "#E9EDF2": "#16233A",
    "#5B6B82": "#7E93AC",
    "rgba(255,255,255,.72)": "rgba(13,21,34,.82)",
    "rgba(255,255,255,.78)": "rgba(13,21,34,.86)",
    "rgba(255,255,255,.92)": "rgba(13,21,34,.90)",
    "#2F6BFF": "#5C8DFF", "#E0484D": "#FF6B70", "#2E9E7E": "#3DBF99", "#8B5CF6": "#A78BFA",
    "rgba(47,107,255,.28)": "rgba(92,141,255,.34)",
    "rgba(47,107,255,.25)": "rgba(92,141,255,.32)",
    "rgba(47,107,255,.55)": "rgba(92,141,255,.55)",
    "rgba(47,107,255,.3)": "rgba(92,141,255,.34)",
    "rgba(240,246,253,.72)": "rgba(34,52,76,.95)",
    "rgba(220,235,250,.62)": "rgba(45,74,110,.80)",
    "rgba(168,200,240,.55)": "rgba(58,104,166,.80)",
    "rgba(242,160,36,.44)": "rgba(242,160,36,.52)",
    "rgba(224,72,77,.42)": "rgba(224,72,77,.58)"
  };
  const isDark = () => document.documentElement.dataset.theme === "dark";
  // 递归替换 option 里的颜色串；坐标数组（coords）原样返回，避免复制 5900 个顶点
  function dkOpt(o, key) {
    if (!isDark()) return o;
    if (key === "coords") return o;
    if (typeof o === "string") return DARKC[o] || o;
    if (Array.isArray(o)) return typeof o[0] === "number" ? o : o.map(x => dkOpt(x));
    if (o && typeof o === "object") {
      const r = {};
      for (const k in o) r[k] = dkOpt(o[k], k);
      return r;
    }
    return o;
  }

  // D-06-r41：右下角"南海诸岛"小框在 geojson 里是一条无名字要素（name === ""），
  // 它不算省份、但点在框里会走"点空白返回上级"，钻取时一碰就退出。这里记下它的经纬度包络，
  // 把框内的点击整体忽略（框内空白缝同样忽略）。
  const INSET_BBOX = (() => {
    const f = window.CHINA_GEO.features.find(x => !x.properties || !x.properties.name);
    if (!f || !f.geometry) return null;
    const b = { lng: [Infinity, -Infinity], lat: [Infinity, -Infinity] };
    (function walk(cs) {
      if (!cs) return;
      if (typeof cs[0] === "number") {
        b.lng[0] = Math.min(b.lng[0], cs[0]); b.lng[1] = Math.max(b.lng[1], cs[0]);
        b.lat[0] = Math.min(b.lat[0], cs[1]); b.lat[1] = Math.max(b.lat[1], cs[1]);
      } else cs.forEach(walk);
    })(f.geometry.coordinates);
    return isFinite(b.lng[0]) ? b : null;
  })();

  // ---------- 格式化 ----------
  const fmtN = (v, d = 0) => v == null ? "—" : Number(v).toLocaleString("zh-CN", { minimumFractionDigits: d, maximumFractionDigits: d });
  const fmtY = (v, d = 0) => v == null ? "—" : "¥" + fmtN(v, d);
  const fmtPct = (v, d = 1) => v == null ? "—" : (v * 100).toFixed(d) + "%";
  const fmtBig = v => v >= 1e8 ? (v / 1e8).toFixed(2) + " 亿" : v >= 1e6 ? (v / 1e4).toFixed(0) + " 万" : v >= 1e4 ? (v / 1e4).toFixed(1).replace(/\.0$/, "") + " 万" : fmtN(v);

  // ---------- 状态与实时重算 ----------
  const state = { prov: null, city: null, viewOverride: null, view: { type: "overview" }, cm: Object.assign({}, B.cm), sup: null, mat: null,
    hlProv: null, back: null,
    layers: { supply: true, expressway: true, national: false, rail: true, suppliers: true, cities: true },
    hoverProv: null, backDrill: null,
    sim: { type: "province", id: "广东", days: 7, event: "台风" }, req: null };
  let LIVE = C.recompute(state.cm);

  // ---------- 地图 ----------
  const mapEl = document.getElementById("map");
  mapEl.querySelector(".skeleton").remove();
  const chart = echarts.init(mapEl);
  window.__boardChart = chart;   // 调试/验收入口
  // 仓库指纹落到 DOM（<html data-swr>）：截图/交付物被搬走时仍可举证来源
  document.documentElement.dataset.swr = C.SWR_SIGNATURE || "SWR-134685-HN-20261211-a7f3";
  echarts.registerMap("china", window.CHINA_GEO);

  // ---------- 点 → 省：射线法反查（D-06-r77） ----------
  // 干线的真实轨迹是几百个经纬度顶点，要回答"这条线经过哪些省"，得能对任意经纬度点判定所属省。
  // 这里把省界多边形摊平成"环 + 包围盒"，射线法逐环判定（含挖洞环，如省内飞地），结果按 0.05° 网格缓存。
  const PROV_POLY = [];
  (function buildProvPoly() {
    (window.CHINA_GEO.features || []).forEach(f => {
      const short = C.normProv((f.properties && f.properties.name) || "");
      if (!short) return;
      const polys = f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.coordinates;
      polys.forEach(rings => {
        if (!rings || !rings.length || !rings[0] || rings[0].length < 3) return;
        let minLng = 999, maxLng = -999, minLat = 999, maxLat = -999;
        rings[0].forEach(p => {
          if (p[0] < minLng) minLng = p[0];
          if (p[0] > maxLng) maxLng = p[0];
          if (p[1] < minLat) minLat = p[1];
          if (p[1] > maxLat) maxLat = p[1];
        });
        PROV_POLY.push({ short, rings, bb: [minLng, maxLng, minLat, maxLat] });
      });
    });
  })();
  function inRing(lng, lat, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
      if ((yi > lat) !== (yj > lat) && lng < (xj - xi) * (lat - yi) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  const PROV_HIT_CACHE = {};
  function provinceAt(lng, lat) {
    const key = (Math.round(lng * 20) / 20) + "," + (Math.round(lat * 20) / 20);
    if (PROV_HIT_CACHE[key] !== undefined) return PROV_HIT_CACHE[key];
    let out = null;
    for (let i = 0; i < PROV_POLY.length && !out; i++) {
      const P = PROV_POLY[i], bb = P.bb;
      if (lng < bb[0] || lng > bb[1] || lat < bb[2] || lat > bb[3]) continue;
      if (!inRing(lng, lat, P.rings[0])) continue;
      let hole = false;
      for (let k = 1; k < P.rings.length; k++) { if (inRing(lng, lat, P.rings[k])) { hole = true; break; } }
      if (!hole) out = P.short;
    }
    return (PROV_HIT_CACHE[key] = out);
  }

  const CITIES = {};
  B.suppliers.forEach(s => {
    if (s.province === "海外") return;
    const c = CITIES[s.city] || (CITIES[s.city] = { name: s.city, province: s.province, lng: 0, lat: 0, sups: [] });
    c.sups.push(s); c.lng += s.lng; c.lat += s.lat;
  });
  Object.values(CITIES).forEach(c => { c.lng /= c.sups.length; c.lat /= c.sups.length; });

  function cityRisk(c) {
    let worst = 0;
    c.sups.forEach(s => DER.relations.forEach(r => {
      if (r.supplier_id === s.supplier_id && r.is_active) worst = Math.max(worst, r.risk.value);
    }));
    return worst >= 10 ? "#E0484D" : worst >= 5 ? "#F2A024" : "#2F6BFF";
  }
  // ---------- 供应商标注层与联动（D-06-r20） ----------
  // 地图是否按物料过滤：物料详情视图只显示该物料供应商；供应商详情若从该物料进入则保留过滤；其余视图显示全部
  function mapMatFilter() {
    if (state.view.type === "mat") return state.mat;
    if (state.view.type === "sup" && state.mat && state.sup) {
      return B.relations.some(r => r.material_id === state.mat && r.supplier_id === state.sup) ? state.mat : null;
    }
    return null;
  }
  // 参与标注的国内供应商（须有坐标）；物料过滤时仅保留"能供应"该物料的供应商
  // D-06-r39：能供应＝与该物料有活跃供货关系（is_active）；在册未下单者仍留在比价卡，但不再上地图标注
  function visibleSuppliers() {
    const mf = mapMatFilter();
    let list = B.suppliers.filter(s => s.province !== "海外" && isFinite(s.lng) && isFinite(s.lat));
    if (mf) {
      const ids = new Set(B.relations.filter(r => r.material_id === mf && r.is_active).map(r => r.supplier_id));
      list = list.filter(s => ids.has(s.supplier_id));
    }
    return list;
  }
  // 该物料下"在册未下单"的供应商（物料视图用于提示：这些不在地图上标注）
  function dormantSuppliers(mf) {
    if (!mf) return [];
    const ids = new Set(B.relations.filter(r => r.material_id === mf && !r.is_active).map(r => r.supplier_id));
    return [...ids].map(id => (SUP[id] && SUP[id].name) || id);
  }
  // 供应商详情：相机飞到其所在市并把公司置于视野中心；海外/无坐标不飞（中国地图不含境外）
  function focusSupplierView(sid) {
    const s = SUP[sid];
    if (!s || s.province === "海外" || !isFinite(s.lng) || !isFinite(s.lat)) return null;
    let zoom = 16;
    try {
      const fv = fitCity(s.province, s.city);
      if (fv && fv.zoom) zoom = fv.zoom;
    } catch (e) { /* 用默认市级缩放 */ }
    zoom = Math.max(12, Math.min(30, zoom));
    return { center: [s.lng, s.lat], zoom };
  }
  // D-06-r38：只画一家供应商干线时，视野按"该供应商→本厂"的整条径路取景；若仍只贴公司所在市，长线会整段出屏
  function fitSupplierRouteView(sid) {
    const s = SUP[sid];
    if (!s || s.province === "海外" || !isFinite(s.lng) || !isFinite(s.lat)) return null;
    const rr = (window.REAL_ROUTES || { routes: {} }).routes;
    const pts = [[s.lng, s.lat], [SITE.lng, SITE.lat]];
    B.routes.filter(r => r.supplier_id === sid).forEach(r => {
      const g = rr[r.route_id];
      if (g && g.coords && g.coords.length) g.coords.forEach(c => pts.push(c));
    });
    const lngs = pts.map(p => p[0]), lats = pts.map(p => p[1]);
    const bb = { lng: [Math.min(...lngs), Math.max(...lngs)], lat: [Math.min(...lats), Math.max(...lats)] };
    const W = chart.getWidth(), H = chart.getHeight();
    const s0 = Math.min(W / (CHINA_BBOX.lng[1] - CHINA_BBOX.lng[0]),
      H / ((CHINA_BBOX.lat[1] - CHINA_BBOX.lat[0]) * .75));
    const dLng = Math.max(bb.lng[1] - bb.lng[0], .3);
    const dLat = Math.max(bb.lat[1] - bb.lat[0], .3);
    const s1 = Math.min(W / (dLng * 1.7), H / (dLat * 1.7));
    // 视野中心略向南压：地图底部被图例条遮住约 90px，整体上移可避免终点（东莞）藏进图例
    return { center: [(bb.lng[0] + bb.lng[1]) / 2, (bb.lat[0] + bb.lat[1]) / 2 - dLat * .07], zoom: Math.max(1, Math.min(18, s1 / s0)) };
  }
  function provColor(short) {
    const v = DER.province_spend_share[short] || 0;
    // 深色模式下同一套分档换深底可读的色阶（红/橙提亮、蓝转亮蓝、零值转深灰蓝）
    if (isDark()) return v >= .45 ? "#FF6B70" : v >= .25 ? "#F2A93B" : v >= .10 ? "#6C9BE0" : v > 0 ? "#4A7BD0" : "#2E4762";
    return v >= .45 ? "#E0484D" : v >= .25 ? "#F2A024" : v >= .10 ? "#A8C8F0" : v > 0 ? "#DCEBFA" : "#F0F6FD";
  }
  // D-06-r40：地图上的省份色块改用半透明同色系（原来直接用饱和实色，广东 51.7% 那块深红会把注记和标注点压住）
  // 色相不变，只是把不透明度压下来：红 .34 / 橙 .36 / 蓝 .55 / 浅蓝 .62 / 底 .7
  function provFill(short) {
    const v = DER.province_spend_share[short] || 0;
    return v >= .45 ? "rgba(224,72,77,.42)" : v >= .25 ? "rgba(242,160,36,.44)"
      : v >= .10 ? "rgba(168,200,240,.55)" : v > 0 ? "rgba(220,235,250,.62)" : "rgba(240,246,253,.72)";
  }
  // ---------- 省份自动放大 ----------
  const CHINA_BBOX = { lng: [73, 135], lat: [18, 54] };   // 大陆主体范围（用于基准比例）
  const PROV_BBOX = {};
  function provBBox(short) {
    if (PROV_BBOX[short]) return PROV_BBOX[short];
    const full = PROV_GEO[short];
    const f = window.CHINA_GEO.features.find(x => x.properties.name === full);
    if (!f) return null;
    let minLng = 999, maxLng = -999, minLat = 999, maxLat = -999;
    const walk = ring => ring.forEach(pt => {
      if (pt[0] < minLng) minLng = pt[0];
      if (pt[0] > maxLng) maxLng = pt[0];
      if (pt[1] < minLat) minLat = pt[1];
      if (pt[1] > maxLat) maxLat = pt[1];
    });
    const g = f.geometry;
    if (g.type === "Polygon") g.coordinates.forEach(walk);
    else if (g.type === "MultiPolygon") g.coordinates.forEach(poly => poly.forEach(walk));
    return (PROV_BBOX[short] = { lng: [minLng, maxLng], lat: [minLat, maxLat] });
  }
  function fitView(short) {
    const bb = provBBox(short);
    if (!bb) return { center: [104, 36], zoom: 1 };
    const W = chart.getWidth(), H = chart.getHeight();
    const s0 = Math.min(W / (CHINA_BBOX.lng[1] - CHINA_BBOX.lng[0]),
      H / ((CHINA_BBOX.lat[1] - CHINA_BBOX.lat[0]) * .75));
    const dLng = Math.max(bb.lng[1] - bb.lng[0], .6);
    const dLat = Math.max(bb.lat[1] - bb.lat[0], .6);
    const s1 = Math.min(W / (dLng * 1.35), H / (dLat * .75 * 1.35));
    return {
      center: [(bb.lng[0] + bb.lng[1]) / 2, (bb.lat[0] + bb.lat[1]) / 2],
      zoom: Math.max(1, Math.min(8, s1 / s0))
    };
  }
  // ---------- 省-市-区县三级钻取（D-04-r5） ----------
  const SG = window.SUBGEO || { prov: {}, dist: {}, muni: [] };
  const PROV_ADCODE = {};
  const PROV_CENTER = {};
  (window.CHINA_GEO.features || []).forEach(f => {
    const p = f.properties || {};
    if (p.level === "province") {
      PROV_ADCODE[C.normProv(p.name)] = p.adcode;
      PROV_CENTER[C.normProv(p.name)] = p.center || p.centroid || null;
    }
  });
  // ---------- 全国省市边界（D-06-r102） ----------
  // subgeo.js 的 363 个市里只有 150 个带 poly（河南 18 市全无），链路视图"展开到市级"时边界画不出来。
  // 这里用 scripts/fetch_city_bounds.js 从 DataV 抓的全国 33 个省级单位下级边界（省→市/州/盟，直辖市与港澳→区县），
  // 与 assets/china.json 同源，离线可用；subgeo 的 poly 只作为兜底。
  const CB = (window.CITY_BOUNDS && window.CITY_BOUNDS.prov) || {};
  const CB_CENT = {};
  const cbUnits = p => CB[p] || null;
  function cbCentroid(p, name) {
    const k = p + "|" + name;
    if (k in CB_CENT) return CB_CENT[k];
    const rings = (CB[p] || {})[name] || [];
    let best = null, ba = 0;
    rings.forEach(r => {
      let a = 0;
      for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += r[j][0] * r[i][1] - r[i][0] * r[j][1];
      a = Math.abs(a / 2);
      if (a > ba) { ba = a; best = r; }
    });
    let ctr = null;
    if (best && best.length) {
      let x = 0, y = 0, s = 0;
      for (let i = 0, j = best.length - 1; i < best.length; j = i++) {
        const f = best[j][0] * best[i][1] - best[i][0] * best[j][1];
        s += f; x += (best[j][0] + best[i][0]) * f; y += (best[j][1] + best[i][1]) * f;
      }
      ctr = s ? [x / (3 * s), y / (3 * s)] : best[0].slice();
    }
    CB_CENT[k] = ctr;
    return ctr;
  }
  // 把某省的全部下级边界推进 ringData，返回环数
  function cbRings(p, out) {
    const u = cbUnits(p);
    if (!u) return 0;
    let n = 0;
    Object.keys(u).forEach(nm => u[nm].forEach(r => {
      if (r && r.length > 2) { out.push({ coords: r }); n++; }
    }));
    return n;
  }
  const provCities = p => ((SG.prov[p] || {}).cities) || [];
  const isMuni = p => (SG.muni || []).includes(p);
  function cityAdcode(p, name) {
    const c = provCities(p).find(x => x.name === name);
    if (c) return String(c.adcode);
    return isMuni(p) ? String(PROV_ADCODE[p]) : null;
  }
  function prefOf(p, name) {
    if (!p || isMuni(p)) return null;
    if (provCities(p).some(c => c.name === name)) return name;
    for (const c of provCities(p)) {
      const ds = SG.dist[String(c.adcode)] || [];
      if (ds.some(d => d.name === name)) return c.name;
    }
    return null;
  }
  function fitCity(p, name) {
    const key = cityAdcode(p, name);
    const ds = (key && SG.dist[key]) || [];
    const c = provCities(p).find(x => x.name === name);
    let pts = ds.map(d => d.center);
    if (!pts.length && c) pts = [c.center];
    if (!pts.length) return fitView(p);
    const lngs = pts.map(q => q[0]), lats = pts.map(q => q[1]);
    const bb = { lng: [Math.min(...lngs), Math.max(...lngs)], lat: [Math.min(...lats), Math.max(...lats)] };
    const W = chart.getWidth(), H = chart.getHeight();
    const s0 = Math.min(W / (CHINA_BBOX.lng[1] - CHINA_BBOX.lng[0]),
      H / ((CHINA_BBOX.lat[1] - CHINA_BBOX.lat[0]) * .75));
    const dLng = Math.max(bb.lng[1] - bb.lng[0], .18);
    const dLat = Math.max(bb.lat[1] - bb.lat[0], .18);
    const s1 = Math.min(W / (dLng * 1.45), H / (dLat * .75 * 1.45));
    return {
      center: [(bb.lng[0] + bb.lng[1]) / 2, (bb.lat[0] + bb.lat[1]) / 2],
      zoom: Math.max(1, Math.min(60, s1 / s0))
    };
  }
  function subSeries() {
    const series = [];
    const p = state.prov;
    if (!p) return series;
    const cities = provCities(p);
    if (!isMuni(p)) {
      const ringData = [];
      if (!cbRings(p, ringData)) {   // 兜底：subgeo 自带的市界
        cities.forEach(c => (c.poly || []).forEach(r => ringData.push({ coords: r.concat([r[0]]) })));
      }
      if (ringData.length) series.push({
        name: "citybounds", type: "lines", coordinateSystem: "geo", polyline: true, silent: true, z: 3,
        data: ringData, lineStyle: { color: "#A9BFD8", width: 1.1, opacity: .9 }
      });
      const supNames = new Set(Object.values(CITIES).filter(c => c.province === p).map(c => c.name));
      const cd = cities.filter(c => !supNames.has(c.name)).map(c => ({
        name: c.name, value: c.center,
        itemStyle: { color: state.city === c.name ? "#2F6BFF" : "#9FB6CE", opacity: state.city && state.city !== c.name ? .35 : .9 },
        label: { show: true, position: "right", formatter: c.name, color: state.city === c.name ? "#14243A" : "#6C7F96", fontSize: 10, fontWeight: state.city === c.name ? 600 : 400 }
      }));
      series.push({
        name: "citypick", type: "scatter", coordinateSystem: "geo", z: 9, symbolSize: 7, animation: false, data: cd,
        emphasis: { scale: 1.5 }, labelLayout: { hideOverlap: true }
      });
    }
    const dkey = isMuni(p) ? String(PROV_ADCODE[p]) : (state.city ? cityAdcode(p, state.city) : null);
    const ds = (dkey && SG.dist[dkey]) || [];
    // D-06-r102：直辖市/港澳的区县边界（subgeo 的 dist 表基本是空的，改用全国市界资产）
    if (isMuni(p) && !ds.length && cbUnits(p)) {
      const units = cbUnits(p);
      const rd = [];
      if (cbRings(p, rd)) series.push({
        name: "distbounds", type: "lines", coordinateSystem: "geo", polyline: true, silent: true, z: 3,
        data: rd, lineStyle: { color: "#B9C9DC", width: .9, opacity: .85 }
      });
      const dd = Object.keys(units).map(nm => ({ name: nm, value: cbCentroid(p, nm) })).filter(d => d.value);
      if (dd.length) series.push({
        name: "districts", type: "scatter", coordinateSystem: "geo", z: 8, silent: true, symbolSize: 3, animation: false,
        data: dd, itemStyle: { color: "#8FA6BF", opacity: .85 },
        label: { show: true, position: "right", formatter: "{b}", fontSize: 10, color: "#5A6B82", backgroundColor: "rgba(255,255,255,.72)", padding: [1, 2], borderRadius: 2 },
        labelLayout: { hideOverlap: true }
      });
    }
    if (ds.length) {
      series.push({
        name: "districts", type: "scatter", coordinateSystem: "geo", z: 8, silent: true, symbolSize: 3, animation: false,
        data: ds.map(d => ({ name: d.name, value: d.center })),
        itemStyle: { color: "#8FA6BF", opacity: .85 },
        label: { show: true, position: "right", formatter: "{b}", fontSize: 10, color: "#5A6B82", backgroundColor: "rgba(255,255,255,.72)", padding: [1, 2], borderRadius: 2 },
        labelLayout: { hideOverlap: true }
      });
      const drings = [];
      ds.forEach(d => (d.poly || []).forEach(r => drings.push({ coords: r.concat([r[0]]) })));
      if (drings.length) series.push({
        name: "distbounds", type: "lines", coordinateSystem: "geo", polyline: true, silent: true, z: 3,
        data: drings, lineStyle: { color: "#B9C9DC", width: .9, opacity: .85 }
      });
    }
    return series;
  }
  // D-06-r119：hover 省名样式。深色下不能写 "#FFFFFF"（会被 dkOpt 换成 #182739 变成黑字），
  // 用 #F2F7FF + 深色描边 + 深底小衬底；浅色反过来给深字 + 白衬底
  function hoverLabelStyle() {
    return isDark()
      ? {
        color: "#F2F7FF", fontSize: 13, fontWeight: 700,
        textBorderColor: "rgba(3,9,18,.95)", textBorderWidth: 2.6,
        backgroundColor: "rgba(16,30,48,.94)", padding: [2, 6], borderRadius: 3,
        borderColor: "rgba(92,141,255,.85)", borderWidth: 1
      }
      : {
        color: "#0E1D33", fontSize: 12.5, fontWeight: 700,
        textBorderColor: "rgba(255,255,255,.9)", textBorderWidth: 1.4,
        backgroundColor: "rgba(255,255,255,.92)", padding: [2, 5], borderRadius: 3
      };
  }
  function buildRegions() {
    const dkR = isDark();
    return GEO_NAMES.map(full => {
      // D-06-r41：右下角南海诸岛小框（无名字要素）只做插图：不高亮、不弹提示、点了不跳转
      if (full === "") {
        const ib = isDark() ? "#3A5170" : "#C6D7E8";   // D-06-r120：插图小框同样不能靠替换表变成近底色
        return {
          name: full, cursor: "default",
          itemStyle: { areaColor: provFill(""), borderColor: ib, borderWidth: .8, opacity: 1 },
          label: { show: false },
          emphasis: {
            disabled: true,
            label: { show: false },
            itemStyle: { areaColor: provFill(""), borderColor: ib, borderWidth: .8, shadowBlur: 0 }
          }
        };
      }
      const short = C.normProv(full);
      const hl = !!(state.hlProv && state.hlProv.has(short));
      const chainMode = !!(state.sup && state.hlProv && state.hlProv.size);   // 选了供应商：其余省份退到背景
      let st, labelShow;
      if (state.prov === short) {
        st = { areaColor: "#FFFFFF", borderColor: "#2F6BFF", borderWidth: 1.5, shadowBlur: 16, shadowColor: "rgba(47,107,255,.28)", opacity: 1 };
        labelShow = true;
      } else if (state.prov) {
        st = { areaColor: "#E9EDF2", borderColor: "#DCE7F5", borderWidth: .5, opacity: .18 };
        labelShow = false;
      } else if (hl) {
        // D-06-r78：链路省份不再沿用份额色块（红/橙/蓝会读成"份额"），改中性底 + 亮蓝描边 + 外发光
        // D-06-r120：普通省界提亮后，链路省界也得往上走一档，否则"选中"和"没选中"分不开
        st = isDark()
          ? { areaColor: "rgba(17,29,45,.94)", borderColor: "#6E9CFF", borderWidth: 1.8, shadowBlur: 18, shadowColor: "rgba(92,141,255,.45)", opacity: 1 }
          : { areaColor: "rgba(255,255,255,.94)", borderColor: "#2F6BFF", borderWidth: 1.6, shadowBlur: 14, shadowColor: "rgba(47,107,255,.22)", opacity: 1 };
        labelShow = true;
      } else if (chainMode) {
        // D-06-r120：链路态的非链路省原本 borderColor #22314A（深色）压到 .55，省界几乎与填充同色；
        // 提到 #36506F 让它还能辨认出省的分块，但仍明显弱于链路的 #5C8DFF/1.6px+外发光
        st = { areaColor: provFill(short), borderColor: isDark() ? "#36506F" : "#DCE7F5", borderWidth: isDark() ? .9 : .5, opacity: .55 };
        labelShow = false;
      } else {
        // D-06-r120：深色下普通省界 #26394F（由 #C6D7E8 替换而来）与省份填充基本同色，等于没有边界；
        // 换成不参与替换表的钢蓝 #46658C、1px——能看出分块，但饱和度远低于链路的亮蓝，不会和高亮抢注意力
        st = isDark()
          ? { areaColor: provFill(short), borderColor: "#46658C", borderWidth: 1, opacity: 1 }
          : { areaColor: provFill(short), borderColor: "#C6D7E8", borderWidth: .8, opacity: 1 };
        labelShow = DER.province_spend_share[short] !== undefined;
      }
      // D-06-r74：深色下省名原本沿用"浅灰字 + 白描边"，白描边在深底上把字糊住看不清；
      // 改成"亮字 + 深描边"（描边负责把字从省份填充里挖出来），并给未被高亮的省名加半档字重
      return {
        name: full, itemStyle: st,
        // D-06-r123：省名不再由 geo 标签绘制。geo 组件的绘制层级 z=1，永远压在 series 之下，
        // 链路态/钻取态的市名（z 8.6~9）会把省名盖掉；改由 provNameSeries() 用独立散点层（z 9.4）统一画。
        label: { show: false },
        emphasis: {
          // D-06-r124：hover 省名不再由 geo 标签补字（geo 在 series 之下，会被市名压住），
          // 改由 provhover 系列在 PROV_CENTER 上重绘（z 9.6），这里只保留填充/描边反馈
          label: { show: false },
          itemStyle: dkR
            ? { areaColor: "#24384F", borderColor: "#7BA6FF", borderWidth: 1.4, opacity: 1, shadowBlur: 14, shadowColor: "rgba(92,141,255,.45)" }
            : { areaColor: "#FFFFFF", borderColor: "#2F6BFF", borderWidth: 1.2, opacity: 1, shadowBlur: 12, shadowColor: "rgba(47,107,255,.25)" }
        }
      };
    });
  }
  // D-06-r123：省名独立成层，浮于市名之上（geo 标签在 z=1，被 series 压住）。
  // 只挂字、不画点；省名字号/字重按"选中 > 链路 > 普通"分档，链路态把字上抬 14px 让位给市中心。
  // D-06-r124：是否"常驻省名"抽成 provNamed()，hover 系列复用它避免同一省出两行字。
  function provNamed(short) {
    const chainMode = !!(state.sup && state.hlProv && state.hlProv.size);
    if (state.prov === short) return true;
    if (state.prov) return false;
    if (state.hlProv && state.hlProv.has(short)) return true;
    if (chainMode) return false;
    return DER.province_spend_share[short] !== undefined;
  }
  // D-06-r126：突出态（钻取省 / 链路省）的省名上抬，但上抬量按"省会到省界北缘还有多少像素"来定，
  // 别把字顶出省界；小省实在没地方就允许略微出界，但锁死在 10px 以内（"别偏太远"）。
  let provNamesBuilt = null;   // { data, meta } 供 applyProvOffsets() 二次局部更新
  function provOffsetFor(short, ctr) {
    const bb = provBBox(short);
    if (!bb || !ctr) return 10;
    let p0, p1;
    try {
      p0 = chart.convertToPixel({ geoIndex: 0 }, ctr);
      p1 = chart.convertToPixel({ geoIndex: 0 }, [ctr[0], bb.lat[1]]);
    } catch (e) { return 10; }
    if (!p0 || !p1) return 10;
    const room = (p0[1] - p1[1]) - 7;         // 减去半个字高（11.5px），保证字的顶边还在省界内
    if (room >= 14) return 14;
    if (room >= 6) return Math.round(room);
    return 10;                                 // 省界太小、塞不下：允许略微出界
  }
  function applyProvOffsets() {
    if (!provNamesBuilt || !provNamesBuilt.data.length) return;
    provNamesBuilt.meta.forEach(m => { m.item.label.offset = [0, -provOffsetFor(m.short, m.ctr)]; });
    try { chart.setOption({ series: [{ id: "provnames", data: provNamesBuilt.data }] }); } catch (e) { /* noop */ }
  }
  function provNameSeries() {
    const dk = isDark();
    const data = [], meta = [];
    GEO_NAMES.forEach(full => {
      if (!full) return;
      const short = C.normProv(full);
      const hl = !!(state.hlProv && state.hlProv.has(short));
      const on = provNamed(short);
      const ctr = PROV_CENTER[short];
      if (!on || !ctr) return;
      const strong = state.prov === short || hl;
      const item = {
        name: full, value: ctr,
        label: {
          show: true,
          offset: [0, 0],
          color: dk ? (strong ? "#F2F7FF" : "#C6D8EE") : (strong ? "#14243A" : "#54657B"),
          fontSize: dk ? 11.5 : 11,
          fontWeight: strong ? 600 : (dk ? 500 : 400),
          textBorderColor: dk ? "rgba(4,12,22,.88)" : (strong ? "rgba(255,255,255,.85)" : "rgba(255,255,255,.8)"),
          textBorderWidth: dk ? 2.2 : 1
        }
      };
      data.push(item);
      if (strong) meta.push({ item, short, ctr });
    });
    provNamesBuilt = { data, meta };
    if (!data.length) return [];
    return [{
      id: "provnames", name: "provnames", type: "scatter", coordinateSystem: "geo", silent: true,
      symbolSize: 0, animation: false, z: 9.4, data,
      label: { show: true, formatter: "{b}", position: "inside" }
    }];
  }
  // D-06-r124：hover 省名独立成层（z 9.6 > 省名 9.4 > 市名 8.6），锚点与常驻省名一致，
  // 常驻名已在的省份不重复出字，只靠填充/描边反馈。
  function provHoverData() {
    const short = state.hoverProv;
    if (!short || provNamed(short)) return [];
    const full = PROV_GEO[short], ctr = PROV_CENTER[short];
    if (!full || !ctr) return [];
    return [{
      name: full, value: ctr,
      label: Object.assign({ show: true, offset: [0, 0], formatter: "{b}", position: "inside" }, hoverLabelStyle())
    }];
  }
  let hoverProvT = 0;
  function setHoverProv(short) {
    if ((short || null) === state.hoverProv) return;
    state.hoverProv = short || null;
    try { chart.setOption({ series: [{ id: "provhover", data: provHoverData() }] }); } catch (e) { /* noop */ }
  }
  // ---------- 命名交通走廊（高速/国道/铁路，可选展示） ----------
  const LAYER_STYLE = {
    expressway: { color: "#2F6BFF", width: 1.3, opacity: .5 },
    national: { color: "#F2A024", width: 1, opacity: .5 },
    rail: { color: "#5B6B82", width: 1, opacity: .45 }
  };
  function corridorSeries(dim) {
    const series = Object.keys(window.CORRIDORS.layers).map(k => {
      const st = LAYER_STYLE[k];
      const on = state.layers[k];
      return {
        name: "layer_" + k, type: "lines", coordinateSystem: "geo", silent: true, z: 2,
        polyline: true,
        data: on ? window.CORRIDORS.layers[k].lines.map(l => ({ name: l.name, coords: l.coords })) : [],
        lineStyle: { color: st.color, width: st.width, opacity: dim ? st.opacity * .35 : st.opacity }
      };
    });
    // 线路名标签：用零尺寸散点挂在线路中途城市上（lines 系列自带标签表现不稳）
    const labelData = [];
    // D-06-r79：链路态（选中供应商）下底图线路名要先让位——高速/铁路名和市名抢同一片空间，
    // 而这一屏的主角是"货走哪、走哪个市"，走廊名只是背景参照
    if (state.hlProv && state.hlProv.size) {
      series.push({ name: "corridor_labels", type: "scatter", coordinateSystem: "geo", silent: true, z: 6, symbolSize: 0, data: [] });
      return series;
    }
    Object.keys(window.CORRIDORS.layers).forEach(k => {
      if (!state.layers[k] || dim) return;
      window.CORRIDORS.layers[k].lines.forEach(l => {
        const cs = l.coords;
        const cum = [0];
        for (let i = 1; i < cs.length; i++) cum.push(cum[i - 1] + Math.hypot(cs[i][0] - cs[i - 1][0], cs[i][1] - cs[i - 1][1]));
        const total = cum[cum.length - 1] || 1;
        [0.3, 0.7].forEach(f => {
          const target = total * f;
          let i = 1;
          while (i < cum.length - 1 && cum[i] < target) i++;
          labelData.push({ name: l.name, value: cs[i], itemStyle: { color: LAYER_STYLE[k].color } });
        });
      });
    });
    series.push({
      name: "corridor_labels", type: "scatter", coordinateSystem: "geo", silent: true, z: 6,
      symbolSize: 0, data: labelData,
      label: {
        show: true, formatter: "{b}", fontSize: 10, color: "#4A5B72",
        backgroundColor: "rgba(255,255,255,.78)", padding: [1, 3], borderRadius: 2
      },
      labelLayout: { hideOverlap: true }
    });
    return series;
  }
  // ---------- 供应运输干线（公路＝天地图真实驾车轨迹；铁路＝沿图上铁路走廊的示意径路） ----------
  // D-06-r77：选中供应商后，把它当前可见干线的全部途经省算出来（起终点省 + 本厂所在省一并计入）
  const HL_CACHE = {};
  function supplierRouteProvinces(sid) {
    const s = SUP[sid];
    if (!s || s.province === "海外") return null;   // 境外供应商没有国内干线段，不做省份链路突出
    const mf = mapMatFilter();
    const ck = sid + "|" + (mf || "");
    if (HL_CACHE[ck]) return HL_CACHE[ck];
    const out = new Set();
    const rr = (window.REAL_ROUTES || { routes: {} }).routes;
    const active = !mf || B.relations.some(r => r.material_id === mf && r.supplier_id === sid && r.is_active);
    if (active) {
      B.routes.filter(r => r.supplier_id === sid && (!mf || r.material_id === mf)).forEach(r => {
        const g = rr[r.route_id];
        if (!g || g.kind === "overseas_skip" || !g.coords || !g.coords.length) return;
        g.coords.forEach(c => { const p = provinceAt(c[0], c[1]); if (p) out.add(p); });
      });
    }
    if (s && s.province && s.province !== "海外") out.add(s.province);
    const sp = provinceAt(SITE.lng, SITE.lat);
    if (sp) out.add(sp);
    return (HL_CACHE[ck] = out);
  }
  function supplySeries(dim) {
    if (!state.layers.supply || !window.REAL_ROUTES) return [];
    const data = [];
    const mf = mapMatFilter();
    // D-06-r38：进入供应商详情时只画该供应商自己的干线，其余供应商的干线隐藏
    const focusSup = state.sup && SUP[state.sup] ? state.sup : null;
    B.routes.forEach(rt => {
      if (focusSup && rt.supplier_id !== focusSup) return;
      if (mf && rt.material_id !== mf) return;
      // D-06-r39：物料视图只保留"能供应"该物料（有活跃供货关系）的干线，未下单供应商的线一并隐藏
      if (mf && !focusSup && !B.relations.some(r => r.material_id === mf && r.supplier_id === rt.supplier_id && r.is_active)) return;
      const rr = window.REAL_ROUTES.routes[rt.route_id];
      if (!rr || rr.kind === "overseas_skip" || !rr.coords.length) return;
      const sup = SUP[rt.supplier_id], mat = MAT[rt.material_id];
      const road = rr.kind === "road_real";
      // D-06-r35：专车由砖红改为绿（#1FA463），避免与"风险红"混淆；零担仍蓝、铁路仍灰
      // D-06-r72：深色下省界是灰蓝，零担若还用品牌蓝会糊在一起——零担改青蓝、专车提亮、铁路灰提亮
      // D-06-r73：两套主题的零担统一到同一枚青蓝（浅底 #1FA6DA / 深底 #45D2F5），色相一致、只差明度
      const dark = isDark();
      const color = !road ? (dark ? "#7E93AC" : "#4A5B72")
        : mat.transport_mode === "专车" ? (dark ? "#2FD08B" : "#1FA463")
        : (dark ? "#45D2F5" : "#1FA6DA");
      const focus = (focusSup && rt.supplier_id === focusSup) ? true : (!dim || sup.province === state.prov);
      const railText = rr.via
        ? `铁路干线 · 沿 ${rr.via}（示意径路）` + (rr.lead_km != null ? `<br/>两端公路短驳 ${rr.lead_km} km / ${rr.tail_km} km` : "")
        : `铁路干线 · 示意直线`;
      const tip = `<b>${sup.short_name} → 本厂</b> · ${rt.material_id} ${mat.name}<br/>` +
        (road ? `${mat.transport_mode === "专车" ? "气垫专车" : "零担拼车"} · 真实驾车 ${rr.real_km} km（天地图）`
              : railText) +
        `<br/>计费里程 ${rt.distance_km} km（公路实测 / 铁路径路）` +
        `<br/><span style="color:#3B82F6">点击线路 → 查看该供应商</span>`;
      data.push({
        name: sup.short_name, tip, coords: rr.coords,
        sid: rt.supplier_id, mid: rt.material_id,
        lineStyle: {
          color, width: road ? 2 : 2, opacity: focus ? .85 : .12, type: "solid",
          shadowBlur: dark && focus ? 7 : 0, shadowColor: color   // 深色下干线自带微弱外发光，压过行政边界
        }
      });
    });
    // D-06-r76：线只有 2px，zrender 的命中区间窄到几乎点不中，所以点击改由"像素就近"兜底
    // （见 chart.on("click") 里的 pickRouteAt，≤11px 即算点中）；这里把 data item 带上 sid，
    // hover 时靠 emphasis 加粗 + 箭头给反馈
    return [{
      name: "supply", type: "lines", coordinateSystem: "geo", z: 4, polyline: true,
      cursor: "pointer", data, symbol: ["none", "arrow"], symbolSize: 5,
      emphasis: { lineStyle: { width: 4, opacity: 1 } }
    }];
  }
  // D-06-r79：低缩放下把省内地级市全标出来必然糊成一团，先只标"沿线"的市，放大后再全给
  function routeDegPts() {
    const rr = (window.REAL_ROUTES || { routes: {} }).routes;
    const pts = [];
    if (state.sup) B.routes.filter(r => r.supplier_id === state.sup).forEach(r => {
      const g = rr[r.route_id];
      if (g && g.coords) g.coords.forEach(c => pts.push(c));
    });
    return pts;
  }
  function degDistToRoute(lng, lat, pts) {
    let best = Infinity;
    for (let i = 0; i < pts.length; i++) {
      const dx = (pts[i][0] - lng) * .87, dy = pts[i][1] - lat;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d < best) best = d;
    }
    return best;
  }
  // D-06-r78：链路省份打开到"市"这一级 —— 画市界折线 + 市名（直辖市用区级中心点兜底）
  function chainCitySeries(zoom) {
    if (!state.hlProv || !state.hlProv.size) return [];
    const pts = routeDegPts();
    const ringData = [], onLine = [], offLine = [];
    state.hlProv.forEach(p => {
      // 省名画在多边形几何中心上，链路态下省名已上抬 14px，这里只跳过几乎重合的那一个
      const bb = provBBox(p);
      const cx = bb ? (bb.lng[0] + bb.lng[1]) / 2 : null, cy = bb ? (bb.lat[0] + bb.lat[1]) / 2 : null;
      const centers = {};
      provCities(p).forEach(c => { if (c.center) centers[c.name] = c.center; });
      cbRings(p, ringData);   // 市/州/盟/区县边界：全国覆盖（不再看 subgeo 有没有 poly）
      const push = (nm, ctr) => {
        if (!ctr) return;
        if (cx != null && Math.abs(ctr[0] - cx) < .3 && Math.abs(ctr[1] - cy) < .25) return;
        // 干线穿过的市排前面：hideOverlap 优先保住先绘制的标签，沿线的市名不会被随机挤掉
        const near = pts.length && degDistToRoute(ctr[0], ctr[1], pts) <= .5;
        (near ? onLine : offLine).push({ name: nm, value: ctr });
      };
      if (isMuni(p)) {   // 直辖市本身算"市级单位"，区界照画但不铺一屏区名
        push(p, PROV_CENTER[p]);
        return;
      }
      const units = cbUnits(p);
      if (units) Object.keys(units).forEach(nm => push(nm, centers[nm] || cbCentroid(p, nm)));
      // 只在"边界资产整个缺省"时退回 subgeo 的中心点（subgeo 的市名多是"阿坝藏族羌族自治州"这类全称，混进来会把地图写满）
      else Object.keys(centers).forEach(nm => push(nm, centers[nm]));
    });
    const labelData = onLine.concat(offLine);
    if (!ringData.length && !labelData.length) return [];
    const dk = isDark();
    const out = [];
    if (ringData.length) out.push({
      name: "chainbounds", type: "lines", coordinateSystem: "geo", polyline: true, silent: true, z: 3.1,
      data: ringData, lineStyle: { color: dk ? "#2E4864" : "#B4C9DF", width: 1, opacity: dk ? 1 : .85 }
    });
    out.push({
      // 只挂市名、不画点：市界已经交代了形状，多一层圆点反而脏；animation:false 让市名跟着视角立刻出现，不跟地图缩放抢动画
      name: "chaincities", type: "scatter", coordinateSystem: "geo", silent: true, z: 8.6, symbolSize: 0, animation: false,
      data: labelData,
      label: {
        show: true, formatter: "{b}", fontSize: 10, color: dk ? "#9BB2C9" : "#6C7F96",
        backgroundColor: dk ? "rgba(13,22,35,.66)" : "rgba(255,255,255,.7)", padding: [1, 3], borderRadius: 2
      },
      labelLayout: { hideOverlap: true }
    });
    return out;
  }
  function mapOption() {
    const dim = !!state.prov;
    const mf = mapMatFilter();
    // D-06-r77：选了供应商就把"干线经过的省"整体点亮（同时其余省份压到背景，链路一眼能读出来）
    state.hlProv = state.sup ? supplierRouteProvinces(state.sup) : null;
    const view = state.viewOverride || (state.city ? fitCity(state.prov, state.city) : dim ? fitView(state.prov) : { center: [104, 36], zoom: 1 });
    const cityData = (mf || !state.layers.cities) ? [] : Object.values(CITIES).map((c, ci) => ({
      name: c.name, value: [c.lng, c.lat, c.sups.length], count: c.sups.length, province: c.province,
      symbolSize: 10 + 4 * Math.sqrt(c.sups.length),
      itemStyle: { color: cityRisk(c), opacity: dim ? (c.province === state.prov ? 1 : .18) : .9, borderColor: "#fff", borderWidth: 1 },
      label: { show: ((!dim && c.sups.length > 1) || (dim && c.province === state.prov)) && !state.hlProv, position: (Math.abs(c.lng - SITE.lng) < .1 && Math.abs(c.lat - SITE.lat) < .1) ? "right" : ["right", "top", "bottom", "left"][ci % 4], distance: 14, formatter: (dim && c.province === state.prov) ? `${c.name}·${c.sups.length}` : String(c.sups.length), color: "#6C7F96", fontSize: 11 }
    }));
    const routeData = [];
    // D-06-r38：供应干线图层已按选中供应商过滤并按其运输方式着色，此处不再叠一条同几何的蓝线（会盖掉绿/灰语义）；
    // 仅在"供应干线"图层关闭时兜底画一条选中供应商的径路，仍保留"点供应商即看到其走向"的能力
    if (state.sup && SUP[state.sup] && SUP[state.sup].province !== "海外" && !state.layers.supply) {
      const s = SUP[state.sup];
      const rr = (window.REAL_ROUTES || { routes: {} }).routes;
      B.routes.filter(r => r.supplier_id === state.sup && (!mf || r.material_id === mf)).forEach(r => {
        const g = rr[r.route_id];
        if (g && g.coords.length) routeData.push({ coords: g.coords });
      });
      if (!routeData.length) routeData.push({ coords: [[s.lng, s.lat], [SITE.lng, SITE.lat]] });
    }
    // 每个供应商一个标注（D-06-r20）：物料过滤时只画该物料供应商；选中供应商高亮并常显名称
    // D-06-r39 补：从物料进入某家"在册未下单"供应商详情时，它本身要重新回到标注上（否则只剩对手点）
    let supList = visibleSuppliers();
    if (state.view.type === "sup" && state.sup && SUP[state.sup] && SUP[state.sup].province !== "海外"
      && !supList.some(s => s.supplier_id === state.sup)) {
      supList = supList.concat([SUP[state.sup]]);
    }
    const supData = state.layers.suppliers ? supList.map(s => {
      const active = mf
        ? B.relations.some(r => r.material_id === mf && r.supplier_id === s.supplier_id && r.is_active)
        : B.relations.some(r => r.supplier_id === s.supplier_id && r.is_active);
      const mats = [...new Set(B.relations.filter(r => r.supplier_id === s.supplier_id).map(r => MAT[r.material_id] && MAT[r.material_id].name).filter(Boolean))];
      const isFocus = state.sup === s.supplier_id;
      const op = isFocus ? .95 : ((state.view.type === "sup" && state.sup) ? .2 : (dim ? (s.province === state.prov ? 1 : .15) : (active ? .95 : .5)));
      const tip = `<b>${s.name}</b>（${s.province}·${s.city}）<br/>供应物料：${mats.join("、") || "—"}<br/>${active ? "在册活跃供应商" : "在册（当前无活跃关系）"} · 点击查看详情并定位`;
      return {
        name: s.short_name, supplier_id: s.supplier_id, tip, value: [s.lng, s.lat],
        symbolSize: isFocus ? 14 : 9,
        itemStyle: isFocus
          ? { color: "#2F6BFF", borderColor: "#fff", borderWidth: 2.5, shadowBlur: 10, shadowColor: "rgba(47,107,255,.55)" }
          : { color: "#fff", borderColor: "#2F6BFF", borderWidth: 2, opacity: op, shadowBlur: 3, shadowColor: "rgba(47,107,255,.3)" },
        label: isFocus ? { show: true, position: "top", distance: 8, formatter: s.short_name, color: "#14243A", fontSize: 11, fontWeight: 700, backgroundColor: "rgba(255,255,255,.92)", padding: [2, 5], borderRadius: 3 } : { show: false }
      };
    }) : [];
    return {
      animationDurationUpdate: 180, animationEasingUpdate: "cubicOut",
      tooltip: Object.assign({
        trigger: "item", confine: true,
        formatter: p => (p.data && p.data.tip) ? p.data.tip : (p.name || "")
      }, isDark() ? {
        backgroundColor: "rgba(13,22,35,.96)", borderColor: "#2C405C", borderWidth: 1,
        textStyle: { color: "#E4EDF9", fontSize: 12 },
        extraCssText: "box-shadow:0 8px 24px rgba(0,0,0,.5);border-radius:8px;"
      } : {
        // 显式给浅色值：setOption 是合并，切回浅色时缺省字段会残留深色样式
        backgroundColor: "rgba(255,255,255,.97)", borderColor: "#DCE7F5", borderWidth: 1,
        textStyle: { color: "#14243A", fontSize: 12 },
        extraCssText: "box-shadow:0 8px 24px rgba(20,36,58,.16);border-radius:8px;"
      }),
      geo: {
        map: "china", roam: true, scaleLimit: { min: 1, max: 80 }, z: 1,
        center: view.center, zoom: view.zoom,
        layoutCenter: ["50%", "52%"], layoutSize: "96%", aspectScale: .75,
        regions: buildRegions(),
        itemStyle: { areaColor: "#F0F6FD", borderColor: "#C6D7E8" }
      },
      series: [
        ...corridorSeries(dim),
        ...supplySeries(dim),
        ...subSeries(),
        ...chainCitySeries(view.zoom),
        ...provNameSeries(),
        {
          id: "provhover", name: "provhover", type: "scatter", coordinateSystem: "geo", silent: true,
          symbolSize: 0, animation: false, z: 9.6, data: provHoverData(),
          label: { show: true, formatter: "{b}", position: "inside" }
        },
        {
          name: "route", type: "lines", coordinateSystem: "geo", silent: true, z: 5,
          data: routeData, symbol: ["none", "arrow"], symbolSize: 6,
          lineStyle: { color: "#2F6BFF", width: 1.5, opacity: .9 }
        },
        {
          name: "cities", type: "scatter", coordinateSystem: "geo", z: 10, data: cityData,
          labelLayout: { hideOverlap: true },
          emphasis: { scale: 1.4, itemStyle: { shadowBlur: 8, shadowColor: "rgba(47,107,255,.3)" } }
        },
        {
          name: "suppliers", type: "scatter", coordinateSystem: "geo", z: 11, data: supData,
          labelLayout: { hideOverlap: true },
          emphasis: { scale: 1.5, itemStyle: { shadowBlur: 10, shadowColor: "rgba(47,107,255,.45)" } }
        },
        {
          name: "site", type: "scatter", coordinateSystem: "geo", z: 12, symbol: "diamond", symbolSize: 16,
          data: [{ name: SITE.name, value: [SITE.lng, SITE.lat] }],
          itemStyle: { color: "#14243A", borderColor: "#fff", borderWidth: 1.5 },
          // D-06-r34：本厂注释移到菱形右下角外侧（原 bottom/distance20/offset[-24,4] 偏左、离标记远，全国总览还会落入底部图例条被遮，显割裂）；right 锚点+左对齐+顶对齐+小偏移，紧贴菱形并避开图例与重叠气泡
          label: { show: true, position: "right", distance: 2, align: "left", verticalAlign: "top", offset: [3, 3], formatter: "本厂·东莞", color: "#14243A", fontSize: 11, fontWeight: 600 }
        }
      ]
    };
  }
  function refreshMap() {
    state.hoverProv = null;   // D-06-r124：视角/视图一变，上一帧的 hover 省名不收留
    chart.setOption(dkOpt(mapOption()), { replaceMerge: ["series"] });  // D-04-r9：整组替换 series，取消突出/还原视角后旧市界区县界与标注不残留
    applyProvOffsets();   // D-06-r126：setOption 之后才有新投影，此时再按省界算省名上抬量
    // D-06-r30/r36：城市气泡仅在非物料过滤视图、且"重点城市"开关打开时绘制；城市与供应商图例随开关显隐
    const cityLegend = document.getElementById("cityLegend");
    if (cityLegend) cityLegend.style.display = (mapMatFilter() || !state.layers.cities) ? "none" : "";
    const supLegend = document.getElementById("supLegend");
    if (supLegend) supLegend.style.display = state.layers.suppliers ? "" : "none";
  }

  let lastRoam = 0;
  function keepCamera() {
    const g = chart.getOption().geo[0];
    state.viewOverride = { center: (g.center || [104, 36]).slice(), zoom: g.zoom || 1 };
  }
  chart.on("georoam", () => {
    lastRoam = Date.now();
    keepCamera();   // 手动缩放/平移后记住相机，后续重绘不再跳回适配视角
  });
  // D-06-r77：点空白 = 取消全部突出展示（供应商链路 + 省份钻取），视角一律不动
  function clearAllHighlight() {
    if (Date.now() - lastRoam < 400) return;   // 拖拽平移刚结束的空白点击忽略，防误触
    if (!(state.sup || state.prov || state.city || (state.hlProv && state.hlProv.size))) return;
    // 退回哪一层：从供应商进来就回到来处；市级退回省级；省级退回总览
    let back = { type: "overview" };
    if (state.view.type === "sup" && state.back) back = state.back;
    else if (state.city && state.prov) back = { type: "province", name: state.prov };
    state.sup = null; state.hlProv = null; state.prov = null; state.city = null; state.back = null;
    if (back.type === "mat" && !MAT[back.id]) back = { type: "overview" };
    setView(back, { keepCamera: true });
  }
  // D-06-r41：点在南海诸岛小框里（含框内空白缝）不当作"点空白返回上级"
  function inInsetBox(x, y) {
    if (!INSET_BBOX) return false;
    try {
      const p1 = chart.convertToPixel({ geoIndex: 0 }, [INSET_BBOX.lng[0], INSET_BBOX.lat[0]]);
      const p2 = chart.convertToPixel({ geoIndex: 0 }, [INSET_BBOX.lng[1], INSET_BBOX.lat[1]]);
      if (!p1 || !p2) return false;
      const x0 = Math.min(p1[0], p2[0]) - 8, x1 = Math.max(p1[0], p2[0]) + 8;
      const y0 = Math.min(p1[1], p2[1]) - 8, y1 = Math.max(p1[1], p2[1]) + 8;
      return x >= x0 && x <= x1 && y >= y0 && y <= y1;
    } catch (err) { return false; }
  }
  chart.getZr().on("click", e => {
    if (e.offsetX != null && inInsetBox(e.offsetX, e.offsetY)) return;
    if (!e.target && e.offsetX != null) {
      const hr = pickRouteAt(e.offsetX, e.offsetY);   // 点在空白处但贴着干线 → 仍算点中线路
      if (hr && hr.sid) { toggleSup(hr.sid); return; }
    }
    if (e.target) return;
    clearAllHighlight();
  });
  // 悬停到干线附近时给 pointer 光标，提示"这条线能点"（其它元素的光标交给 ECharts 自己管）
  let pickT = 0;
  chart.getZr().on("mousemove", e => {
    if (e.offsetX == null) return;
    const now = Date.now();
    if (now - pickT < 90) return;
    pickT = now;
    try { if (pickRouteAt(e.offsetX, e.offsetY)) chart.getZr().setCursorStyle("pointer"); } catch (err) { /* noop */ }
    // D-06-r124：hover 省名走独立层（geo 标签在 series 之下会被市名压住），这里换算光标所在省
    try {
      const ll = chart.convertFromPixel({ geoIndex: 0 }, [e.offsetX, e.offsetY]);
      setHoverProv(ll ? provinceAt(ll[0], ll[1]) : null);
    } catch (err) { /* noop */ }
  });
  chart.getZr().on("globalout", () => setHoverProv(null));
  // D-06-r76：细线（2px）在 zrender 里命中区间太窄，点击常穿透到 geo 层。
  // 兜底做"像素就近"判定：把当前可见干线的经纬度顶点转成屏幕像素，算点击点到折线的距离，
  // ≤ 11px 就当点中了这条线（等同于点该供应商）。
  function segPixelDist(px, py, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let t = len2 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    const cx = ax + t * dx, cy = ay + t * dy;
    return Math.hypot(px - cx, py - cy);
  }
  function pickRouteAt(px, py) {
    if (!state.layers.supply) return null;
    const sers = supplySeries(false);
    if (!sers.length) return null;
    let best = null, bestD = Infinity;
    sers[0].data.forEach(d => {
      const raw = d.coords || [];
      const step = Math.max(1, Math.floor(raw.length / 60));   // 顶点抽样，避免每次 hover 转几百个点卡顿
      const pts = [];
      for (let i = 0; i < raw.length; i += step) {
        const px2 = chart.convertToPixel({ geoIndex: 0 }, raw[i]);
        if (px2 && isFinite(px2[0]) && isFinite(px2[1])) pts.push(px2);
      }
      const last = chart.convertToPixel({ geoIndex: 0 }, raw[raw.length - 1]);
      if (last && isFinite(last[0])) pts.push(last);
      for (let i = 1; i < pts.length; i++) {
        const dd = segPixelDist(px, py, pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]);
        if (dd < bestD) { bestD = dd; best = d; }
      }
    });
    return bestD <= 11 ? best : null;
  }
  chart.on("click", p => {
    const ev = p.event;
    if (ev && isFinite(ev.offsetX) && isFinite(ev.offsetY) && !(p.seriesName === "suppliers" || p.seriesName === "cities" || p.seriesName === "citypick" || p.seriesName === "site")) {
      const hitRoute = pickRouteAt(ev.offsetX, ev.offsetY);
      if (hitRoute && hitRoute.sid) { toggleSup(hitRoute.sid); return; }
    }
    if (p.componentType === "geo") {
      const short = C.normProv(p.name);
      if (!short) return;   // D-06-r41：南海诸岛插图（无名字要素）点了不跳转，也不再当作"返回上级"
      if (state.prov === short) {   // 再点已选中省 = 取消突出，视角保持（D-04-r7）
        keepCamera();
        state.prov = null; state.city = null; state.sup = null;
        setView({ type: "overview" }); return;
      }
      state.viewOverride = null;   // 钻取新省：适配视角
      state.prov = short; state.city = null; state.sup = null;
      setView({ type: "province", name: state.prov });
    } else if (p.seriesName === "citypick") {
      if (!state.prov) return;   // 市级点选仅在省选中后开放
      if (state.city === p.name) { keepCamera(); state.city = null; setView({ type: "province", name: state.prov }); return; }
      state.viewOverride = null;
      state.city = p.name;
      setView({ type: "city", name: p.name });
    } else if (p.seriesName === "cities") {
      const nm = p.data.name;
      const pref = prefOf(state.prov, nm);
      if (pref && state.city === pref) { keepCamera(); state.city = null; setView({ type: "province", name: state.prov }); return; }
      if (pref) { state.viewOverride = null; state.city = pref; }
      setView({ type: "city", name: nm });
    } else if (p.seriesName === "suppliers") {
      // D-06-r77：点同一家 = 取消它的突出展示并退回原视图（视角不动）
      if (p.data && p.data.supplier_id) toggleSup(p.data.supplier_id);
    } else if (p.seriesName === "supply") {
      // D-06-r76/r77：点供应干线 = 点供应商；再点同一条 = 取消
      if (p.data && p.data.sid) toggleSup(p.data.sid);
    } else if (p.seriesName === "site") {
      setView({ type: "site" });
    }
  });

  // ---------- 面板 ----------
  const panel = document.getElementById("panel");
  const conclusionText = document.getElementById("conclusionText");
  let radarChart = null;

  function gradeTag(g) {
    const t = B.sc.grade_thresholds;
    const gate = `命中硬门槛（OTIF < ${(B.sc.hard_gates.otif_min * 100).toFixed(0)}%、不合格率 > ${(B.sc.hard_gates.defect_max * 100).toFixed(0)}%、未认证）`;
    const tip = g === "优选" ? `加权分 ≥ ${t["优选"]}｜四项加权排名前列，可作主供`
      : g === "合格" ? `${t["合格"]} ≤ 加权分 < ${t["优选"]}｜可正常分配份额`
      : g === "观察" ? `${t["观察"]} ≤ 加权分 < ${t["合格"]}，或认证"需验证"未完成｜不参与主供，可作备选`
      : g === "淘汰" ? `加权分 < ${t["观察"]}，或${gate}｜份额分配时直接出局`
      : `无成交记录，绩效不可评｜不参与份额分配`;
    return `<span class="tag g-${g}" title="${tip}" style="cursor:help">${g}</span>`;
  }
  function riskTag(r) {
    const tip = `风险值 ${r.value} = 概率 ${r.prob}/5 × 影响 ${r.impact}/5\n`
      + `分档：≤4 低 · 5–9 中 · 10–16 高 · >16 极高\n`
      + `概率（1–5）＝ 单一来源 30% + HHI 25% + 认证周期 20% + 区域份额 15% + 交期波动 10%\n`
      + `影响（1–5）＝ 按年采购额分档：<10 万→1 · <100 万→2 · <1000 万→3 · <1 亿→4 · 其余→5\n`
      + `风险值越高，越该优先做多源或备库。`;
    return `<span class="tag r-${r.label}" title="${tip}" style="cursor:help">风险 ${r.label} ${r.value}</span>`;
  }
  function stackBar(t) {
    const pos = [t.landed_price, t.freight, t.holding, t.quality];
    const sum = pos.reduce((a, b) => a + b, 0) || 1;
    const colors = ["#2F6BFF", "#F2A024", "#2E9E7E", "#E0484D"];
    return `<div class="stackbar">${pos.map((v, i) => `<div style="width:${(v / sum * 100).toFixed(2)}%;background:${colors[i]}"></div>`).join("")}</div>`;
  }
  const STACK_LEGEND = `<div class="stack-legend"><span><i class="sw" style="background:#2F6BFF"></i>落地单价</span><span><i class="sw" style="background:#F2A024"></i>运费</span><span><i class="sw" style="background:#2E9E7E"></i>库存持有</span><span><i class="sw" style="background:#E0484D"></i>质量成本</span><span class="muted">账期收益单列（负值）</span></div>`;

  function deltaChip(live, base) {
    if (!base) return "";
    const d = live / base - 1;
    if (Math.abs(d) < .0005) return `<span class="delta flat">与基准持平</span>`;
    return `<span class="delta ${d > 0 ? "up" : "down"}">较基准 ${d > 0 ? "+" : ""}${(d * 100).toFixed(1)}%</span>`;
  }

  function renderOverview() {
    const provs = Object.entries(DER.province_spend_share);
    const riskMats = Object.values(DER.materials)
      .map(m => {
        const rs = DER.relations.filter(r => r.material_id === m.material_id && r.is_active);
        const worst = rs.reduce((a, r) => r.risk.value > a.risk.value ? r : a, rs[0]);
        return { m, worst };
      })
      .sort((a, b) => b.worst.risk.value - a.worst.risk.value).slice(0, 3);
    const gd = B.suppliers.filter(s => ["东莞", "深圳", "惠州"].includes(s.city)).length;
    panel.innerHTML = `
      <h2>全国总览</h2>
      <div class="kpi-row kpi-center">
        <div class="kpi"><div class="v small">${fmtBig(DER.negotiable_spend_cny)}</div><div class="l">可议价年采购额<br><span class="l-sub">（元）</span></div></div>
        <div class="kpi"><div class="v small">${fmtN(DER.province_hhi)}</div><div class="l">省份 HHI<br><span class="l-sub">（&gt;2500 高度集中）</span></div></div>
        <div class="kpi"><div class="v small">${fmtBig(DER.downtime_loss_per_hour_cny)}</div><div class="l">停线损失<br><span class="l-sub">（元/小时）</span></div></div>
      </div>
      <h3>风险 Top 3 物料</h3>
      <table><thead><tr><th>物料</th><th class="ctr">风险</th><th class="ctr">HHI</th><th class="ctr">库存覆盖</th></tr></thead><tbody>
      ${riskMats.map(x => `<tr class="clickable" data-act="mat" data-id="${x.m.material_id}"><td>${x.m.name}</td><td class="ctr">${riskTag(x.worst.risk)}</td><td class="ctr">${fmtN(x.m.hhi)} <span class="muted small">${x.m.hhi_label}</span></td><td class="ctr">${x.m.coverage_days} 天</td></tr>`).join("")}
      </tbody></table>
      <h3>省份采购金额占比（可议价口径）</h3>
      <table><tbody>
      ${provs.map(([p, v]) => `<tr class="clickable" data-act="prov" data-name="${p}"><td style="width:64px">${p}</td><td><div class="share-bar"><div style="width:${Math.max(v * 100, 2)}%;background:${provColor(p)}"></div></div></td><td class="num" style="width:64px">${fmtPct(v)}</td></tr>`).join("")}
      </tbody></table>
      <div class="note-box">全口径（含 GPU/HBM 战略配额）下海外占 ${fmtPct(DER.province_spend_share_all["海外"])}；战略物料无议价空间，集中度风险按可议价口径衡量。深莞惠 ${gd} 家供应商，一小时车程圈高度集中。</div>
      <div class="note-box warn">模拟数据，企业名虚构；绩效由 ${B.orders.length} 行订单流水派生（近 12 个月）。供应干线与公路走廊轨迹来自天地图驾车规划（途经点约束+简化），铁路走廊为示意。</div>`;
    conclusionText.textContent = `可议价采购额 ${fmtBig(DER.negotiable_spend_cny)} 元/年，${provs[0][0]} 占 ${fmtPct(provs[0][1])}（省份 HHI ${fmtN(DER.province_hhi)}，高度集中）；${gd} 家供应商压在深莞惠一小时车程圈。`;
  }

  function renderProvince(short) {
    const full = PROV_GEO[short] || short;
    const sups = B.suppliers.filter(s => s.province === short);
    const share = DER.province_spend_share[short] || 0;
    const active = sups.filter(s => DER.relations.some(r => r.supplier_id === s.supplier_id && r.is_active));
    panel.innerHTML = `
      <div class="crumb"><a data-act="overview">全国总览</a> / ${short}</div>
      <div class="small muted" style="margin:-4px 0 8px">${isMuni(short) ? "直辖市：省级直出区县标注 · 点空白取消" : "点地图城市名钻取区县 · 再点本省或空白取消"}</div>
      <h2>${full}</h2>
      <div class="kpi-row">
        <div class="kpi"><div class="v small">${fmtPct(share)}</div><div class="l">可议价金额占比</div></div>
        <div class="kpi"><div class="v small">${sups.length}</div><div class="l">供应商（活跃 ${active.length}）</div></div>
      </div>
      <h3>供应商列表</h3>
      <table><thead><tr><th>企业</th><th>城市</th><th>供料</th><th class="ctr">最高风险</th></tr></thead><tbody>
      ${sups.map(s => {
        const rs = DER.relations.filter(r => r.supplier_id === s.supplier_id);
        const worst = rs.reduce((a, r) => r.risk.value > (a ? a.risk.value : -1) ? r : a, null);
        return `<tr class="clickable" data-act="sup" data-id="${s.supplier_id}"><td>${s.name}</td><td>${s.city}</td><td class="small muted">${rs.map(r => MAT[r.material_id].name).join("、")}</td><td class="ctr">${worst ? riskTag(worst.risk) : "—"}</td></tr>`;
      }).join("")}
      </tbody></table>
      <div style="margin-top:8px"><button data-act="sim-open" data-type="province" data-id="${short}">模拟本省断供</button></div>
      <div class="note-box">点击企业查看供料关系与绩效；右上角"还原视角"回到全国视野。</div>`;
    conclusionText.textContent = `${short}：可议价金额占比 ${fmtPct(share)}，${sups.length} 家供应商（活跃 ${active.length} 家）。`;
  }

  function renderCity(name) {
    const c = CITIES[name];
    if (!c) {
      const p = state.prov || "";
      const key = cityAdcode(p, name);
      const dn = ((key && SG.dist[key]) || []).length;
      panel.innerHTML = `
      <div class="crumb"><a data-act="overview">全国总览</a> / <a data-act="prov" data-name="${p}">${p}</a> / ${name}</div>
      <h2>${name}</h2>
      <div class="note-box">本市无供应商布局。${dn ? `地图已标注 ${dn} 个区县级单位。` : ""}再点本市或空白返回省级。</div>`;
      conclusionText.textContent = `${name}：无供应商布局，属布局候选空白区域。`;
      return;
    }
    panel.innerHTML = `
      <div class="crumb"><a data-act="overview">全国总览</a> / <a data-act="prov" data-name="${c.province}">${c.province}</a> / ${name}</div>
      <h2>${name} · ${c.sups.length} 家供应商</h2>
      <table><thead><tr><th>企业</th><th>供料</th><th>操作</th></tr></thead><tbody>
      ${c.sups.map(s => {
        const rs = DER.relations.filter(r => r.supplier_id === s.supplier_id);
        return `<tr><td>${s.name}</td><td class="small muted">${rs.map(r => MAT[r.material_id].name).join("、")}</td><td><a class="tag" data-act="sup" data-id="${s.supplier_id}" style="cursor:pointer">详情</a></td></tr>`;
      }).join("")}
      </tbody></table>
      <div style="margin-top:8px"><button data-act="sim-open" data-type="city" data-id="${name}">模拟本市断供</button></div>`;
    conclusionText.textContent = `${name}：${c.sups.length} 家供应商同城聚集，区域灾害（台风/限电）将同时命中。`;
  }

  function renderSite() {
    panel.innerHTML = `
      <div class="crumb"><a data-act="overview">全国总览</a> / 本厂</div>
      <h2>${SITE.name}</h2>
      <div class="kpi-row">
        <div class="kpi"><div class="v small">${SITE.daily_capacity_units} 台/日</div><div class="l">整机产能</div></div>
        <div class="kpi"><div class="v small">${fmtBig(SITE.unit_price_cny)}</div><div class="l">单台售价（元）</div></div>
        <div class="kpi"><div class="v small">${fmtPct(SITE.gross_margin, 0)}</div><div class="l">毛利率</div></div>
      </div>
      <table><tbody>
      <tr><td class="muted">位置</td><td>${SITE.province} ${SITE.city}（${SITE.lat.toFixed(4)}°N, ${SITE.lng.toFixed(4)}°E）</td></tr>
      <tr><td class="muted">停线损失</td><td>${fmtBig(DER.downtime_loss_per_hour_cny)} 元/小时 = 日产 × 单台售价 × 毛利率 ÷ 24h</td></tr>
      <tr><td class="muted">工作制度</td><td>${SITE.work_hours_per_day} 小时连续生产</td></tr>
      </tbody></table>
      <div class="note-box">v1 为单基地视角（D-13）：不做本厂搬迁与多基地优化，接口保留至 v1.1。</div>`;
    conclusionText.textContent = `东莞基地：日产 ${SITE.daily_capacity_units} 台，停线一小时损失 ${fmtBig(DER.downtime_loss_per_hour_cny)} 元——这是所有断供结论的分母。`;
  }

  function renderSupplier(sid) {
    const s = SUP[sid];
    if (!s) return renderOverview();
    const rs = Object.values(LIVE.byMat).flat().filter(r => r.rel.supplier_id === sid);
    const diff = [];
    if (s.payment_terms_days >= 60) diff.push(`账期 ${s.payment_terms_days} 天缓解资金占用`);
    if (s.after_sales_hours <= 4) diff.push(`售后响应 ${s.after_sales_hours}h`);
    const main = rs.filter(r => r.rel.is_active).sort((a, b) => b.rel.allocated_share - a.rel.allocated_share)[0];
    if (main) diff.push(`${main.mat.name} 份额 ${fmtPct(main.rel.allocated_share, 0)}（${main.score.grade}）`);
    panel.innerHTML = `
      <div class="crumb"><a data-act="overview">全国总览</a> / ${s.province === "海外" ? "海外" : `<a data-act="prov" data-name="${s.province}">${s.province}</a> / <a data-act="city" data-name="${s.city}">${s.city}</a>`} / ${s.name}</div>
      <h2>${s.name} ${gradeTag(main ? main.score.grade : "未评价")}</h2>
      <div class="note-box">${diff.join("；") || "在册供应商"}。</div>
      <table><tbody>
      <tr><td class="muted">所在地</td><td>${s.province === "海外" ? "海外" : s.province + " " + s.city}</td></tr>
      <tr><td class="muted">成立年份</td><td>${s.established_year}</td></tr>
      <tr><td class="muted">账期</td><td>${s.payment_terms_days} 天</td></tr>
      <tr><td class="muted">售后响应</td><td>≤ ${s.after_sales_hours} 小时</td></tr>
      <tr><td class="muted">质保</td><td>${s.warranty_months} 个月</td></tr>
      </tbody></table>
      <h3>供料关系（点行进入比价）</h3>
      <table class="rel-table"><thead><tr><th>物料</th><th class="num">单价</th><th class="num">TCO</th><th class="num">OTIF</th><th class="num">份额</th><th>认证</th><th>评级</th></tr></thead><tbody>
      ${rs.map(r => `<tr class="clickable" data-act="mat" data-id="${r.rel.material_id}">
        <td>${r.mat.name}</td><td class="num">${fmtY(r.rel.unit_price * r.rel.fx_rate)}</td>
        <td class="num">${fmtY(r.tco.tco, 1)}</td><td class="num">${fmtPct(r.metrics.otif)}</td>
        <td class="num">${r.rel.is_active ? fmtPct(r.rel.allocated_share, 0) : '未下单'}</td>
        <td class="small">${r.rel.cert_status}</td><td>${gradeTag(r.score.grade)}</td></tr>`).join("")}
      </tbody></table>
      <div style="margin-top:8px"><button data-act="sim-open" data-type="supplier" data-id="${sid}">模拟该供应商断供</button></div>
      ${s.province !== "海外" ? '<div class="note-box">地图只保留该供应商自己的供应干线：公路＝天地图驾车实测轨迹、铁路＝沿走廊示意径路（两端含公路短驳）；计费里程同为公路实测／铁路径路，其余供应商干线已隐藏。</div>' : '<div class="note-box warn">海外供应商：运费按固定估算 150 元/件，不参与公路里程模型；GPU/HBM 为配额制战略物料。</div>'}`;
    conclusionText.textContent = `${s.name}（${s.city}）：${diff.join("，") || "在册供应商"}。`;
  }

  function renderMaterial(mid) {
    const m = MAT[mid], dm = LIVE.materials[mid];
    const list = LIVE.byMat[mid].slice().sort((a, b) => (b.rel.is_active - a.rel.is_active) || (a.tco.tco - b.tco.tco));
    const active = list.filter(r => r.rel.is_active);
    const tcos = active.map(r => r.tco.tco);
    const spread = tcos.length > 1 ? (Math.max(...tcos) - Math.min(...tcos)) / Math.min(...tcos) : 0;
    const alloc = dm.allocation;
    const shareColors = ["#2F6BFF", "#2E9E7E", "#F2A024", "#E0484D", "#8B5CF6"];
    // 需求驱动评估（D-09）：硬约束淘汰先于软权重排序
    const req = state.req && state.req.mid === mid ? state.req : null;
    let reqEv = null;   // 需求评估结果，供底部结论同步口径（D-06-r42）
    let reqHtml = `<h3>需求驱动评估（硬约束 → 软权重）</h3>
      <div class="req-chips">${["基准", ...Object.keys(SC.scenarios)].map(sc => `<button class="chip ${(req ? req.label === sc : sc === "基准") ? "on" : ""}" data-act="req-sc" data-sc="${sc}">${sc}</button>`).join("")}${req && req.label === "自定义" ? '<span class="chip on" style="cursor:default">自定义</span>' : ""}</div>`;
    if (req) {
      const ev = C.evaluateRequirement(mid, req.w, req.qty, req.days, req.cert, req.label);
      reqEv = ev;
      const wlbl = { D: "交付", Q: "质量", C: "成本", S: "服务" };
      const evBar = ev.allocation.allocations.map((a, i) => `<div style="width:${a.share * 100}%;background:${shareColors[i % 5]}" title="${a.name} ${fmtPct(a.share, 0)}">${a.share >= .1 ? fmtPct(a.share, 0) : ""}</div>`).join("");
      reqHtml += `
      <div class="req-inputs">
        <label>需求量 <input type="number" id="reqQty" min="1" value="${req.qty}"> ${m.unit}</label>
        <label>到货窗口 <input type="number" id="reqDays" min="1" value="${req.days}"> 天</label>
        <label><input type="checkbox" id="reqCert" ${req.cert ? "checked" : ""}> 仅已认证</label>
      </div>
      <div class="req-ws">${["D", "Q", "C", "S"].map(k => `<div class="req-w-row"><span>${wlbl[k]}</span><input type="range" class="req-w" data-k="${k}" min="0" max="1" step="0.05" value="${req.w[k]}"><b>${(req.w[k] * 100).toFixed(0)}%</b></div>`).join("")}</div>
      <div class="note-box">${ev.qualifier}（权重归一化：D ${fmtPct(ev.weights.D, 0)} / Q ${fmtPct(ev.weights.Q, 0)} / C ${fmtPct(ev.weights.C, 0)} / S ${fmtPct(ev.weights.S, 0)}）：${ev.ranking.length} 家通过硬约束，${ev.excluded.length} 家被排除。硬约束淘汰先于软权重排序，结论为限定式表述。</div>
      ${ev.ranking.length ? `
      <table><thead><tr><th>供应商</th><th class="ctr">评级</th><th class="num">基准分</th><th class="num">情景分</th><th class="num">名次变化</th></tr></thead><tbody>
      ${ev.ranking.map(r => `<tr class="clickable" data-act="sup" data-id="${r.supplier_id}"><td>${r.name}</td><td class="ctr">${gradeTag(r.grade)}</td><td class="num">${r.base_score}</td><td class="num">${r.scen_score}</td><td class="num">${r.delta > 0 ? `<span class="delta-r up">↑${r.delta}</span>` : r.delta < 0 ? `<span class="delta-r down">↓${-r.delta}</span>` : '<span class="delta-r flat">—</span>'} <span class="muted small">第${r.scen_rank}</span></td></tr>`).join("")}
      </tbody></table>
      <div class="small muted" style="margin-top:8px">情景份额建议</div><div class="share-bar">${evBar || '<div style="width:100%;background:#DCE7F5"></div>'}</div>
      ${ev.allocation.gap > .001 ? `<div class="note-box risk">产能缺口 ${fmtPct(ev.allocation.gap)}</div>` : ""}
      ${ev.allocation.notes.map(n => `<div class="note-box warn">${n}</div>`).join("")}
      ${ev.allocation.excluded.length ? `<div class="note-box warn">份额筛除：${ev.allocation.excluded.map(x => `${x.name}——${x.reason}`).join("；")}</div>` : ""}` : '<div class="note-box risk">无供应商通过硬约束：需放宽到货窗口/认证要求，或开新源。</div>'}
      ${ev.excluded.length ? `<div class="note-box warn">硬约束排除：${ev.excluded.map(x => `${x.name}——${x.reason}`).join("；")}</div>` : ""}`;
    } else {
      reqHtml += `<div class="small muted">选择情景或自定义权重：先按 MOQ/产能/认证/交期做硬约束淘汰，再按情景权重重排 QCDS 并给出份额建议（D-09）。</div>`;
    }
    const curBar = active.map((r, i) => `<div style="width:${r.rel.allocated_share * 100}%;background:${shareColors[i % 5]}" title="${r.sup.name} ${fmtPct(r.rel.allocated_share, 0)}">${r.rel.allocated_share >= .1 ? fmtPct(r.rel.allocated_share, 0) : ""}</div>`).join("");
    const curSum = active.reduce((s, r) => s + (r.rel.allocated_share || 0), 0);
    const curRest = Math.max(0, 1 - curSum);
    const restTip = `未纳入台账 ${fmtPct(curRest, 0)}：这部分年度需求没有落在任何一家的年度份额上（散单、临时采购，或尚未签年度框架），因此不参与 TCO 比价。现状条与建议条都以「年度需求 100%」为分母。`;
    const restBar = curRest > .001 ? `<div style="width:${(curRest * 100).toFixed(2)}%;background:repeating-linear-gradient(45deg,#DCE7F5 0 3px,#EDF3FA 3px 6px)" data-tip="${restTip}"></div>` : "";
    const restNote = curRest > .001 ? `<div class="small muted" style="margin:-2px 0 8px;line-height:1.5">斜纹 ${fmtPct(curRest, 0)} 为<b style="color:var(--txt)">未纳入台账</b>的需求：走散单或临时采购，没有年度份额，故不参与 TCO 比价——所以现状条合计不到 100%。</div>` : "";
    const restRow = curRest > .001 ? `<tr><td class="muted">未纳入台账</td><td class="num">${fmtPct(curRest, 0)}</td><td class="num">—</td><td class="small muted">散单 / 临时采购，不参与 TCO 比价</td></tr>` : "";
    const recBar = alloc.allocations.map((a, i) => `<div style="width:${a.share * 100}%;background:${shareColors[i % 5]}" title="${a.name} ${fmtPct(a.share, 0)}">${a.share >= .1 ? fmtPct(a.share, 0) : ""}</div>`).join("");
    panel.innerHTML = `
      <div class="crumb"><a data-act="overview">全国总览</a> / 物料比价</div>
      <h2>${m.name} <span class="tag" title="Kraljic 供应分类（供应侧）：按年采购额/利润影响 × 供应风险划分，决定采购与供应商管理策略。\n与右侧「关键度」相互独立：一个管怎么管供应商，一个管缺料时对整机/产线的影响。">${m.kraljic_type}型</span> <span class="tag" title="功能关键度（产品/产线侧）：该物料对整机功能与产线连续性的不可替代程度，A 最高。A 类在断供切换时计入更高验证成本（A 15万 / B 8万 / C 3万），TCO 质量成本另计关键件事故成本；与 Kraljic 供应分类相互独立。">关键度 ${m.criticality}</span></h2>
      <div class="small muted" style="margin-bottom:8px">${m.spec} · 单机 ${m.qty_per_server} ${m.unit} · 年需求 ${fmtN(m.annual_demand)} ${m.unit} · 运输：${m.transport_mode}</div>
      <div class="small muted" style="margin-bottom:8px;line-height:1.5">地图标注：仅显示<b style="color:var(--txt)">能供应 ${m.name}</b> 的供应商（${active.length} 家有活跃供货关系${dormantSuppliers(mid).length ? `；${dormantSuppliers(mid).join("、")} ${dormantSuppliers(mid).length} 家在册未下单，不上地图，仍列下方比价卡` : ""}）。</div>
      <div class="kpi-row kpi-grid2">
        <div class="kpi"><div class="v small">${fmtN(dm.hhi)}</div><div class="l">HHI（${dm.hhi_label}）</div></div>
        <div class="kpi"><div class="v small">${dm.coverage_days} 天</div><div class="l">库存覆盖</div></div>
        <div class="kpi"><div class="v small">${fmtPct(spread)}</div><div class="l">活跃供应商 TCO 极差</div></div>
        <div class="kpi"><div class="v small">${dm.n_avl} / ${dm.n_active}</div><div class="l">在册 / 活跃</div></div>
      </div>
      ${STACK_LEGEND}
      <div class="cmp-grid">
      ${list.map(r => {
        const t = r.tco, base = r.d.tco.tco;
        const prem = r.premium;
        const u = m.unit || "件";
        const mo = m.annual_demand * r.rel.allocated_share / 12;
        const eff = Math.max(r.rel.moq, mo, 1);
        let ftip;
        if (r.sup.province === "海外") {
          ftip = `海外件按固定 ${state.cm.overseas_freight_per_unit} 元/${u} 估算，不走公路里程模型。`;
        } else if (m.transport_mode === "零担") {
          const wcost = eff * (m.unit_weight_kg || 0) * r.d.distance_km * state.cm.ltl_rate_kg_km;
          const billed = Math.max(state.cm.ltl_min_charge, wcost);
          ftip = `单位运费（元/${u}）。零担按票计费：起步 ${state.cm.ltl_min_charge} 元/票，本票 ${Math.round(eff)} ${u}（月分得 ${mo > 0 ? mo.toFixed(1) : "0（未下单）"}，MOQ ${r.rel.moq}），重量费 ${wcost.toFixed(2)} 元${wcost < state.cm.ltl_min_charge ? "，未达起步价" : ""} → ${billed.toFixed(2)} ÷ ${Math.round(eff)} ≈ ${(billed / eff).toFixed(2)} 元/${u}。距离只进重量费，零担下几乎不影响单价。`;
        } else {
          ftip = `单位运费（元/${u}）。包车往返 ${r.d.distance_km} km × 费率 × 2${r.d.distance_km < 100 ? "，含装卸费 " + state.cm.load_fee_under_100km + " 元" : ""}，再按有效装载量（车厢容量与月供量取小）摊到每${u} → ${t.freight.toFixed(1)} 元/${u}。`;
        }
        const invRow = (B.inventory || []).find(x => x.material_id === m.material_id) || {};
        const safetyDays = invRow.daily_usage ? invRow.safety_stock / invRow.daily_usage : 0;
        const hr = (state.cm.high_tech_materials || []).indexOf(m.material_id) >= 0 ? state.cm.holding_rate_high_tech : state.cm.holding_rate_commodity;
        const leadDays = r.rel.promised_lead_weeks * 7;
        const unitQ = state.cm.quality_rework + state.cm.quality_return_logistics + (m.criticality === "A" ? state.cm.quality_critical_incident : 0);
        const termsDays = r.sup.payment_terms_days || 0;
        const tipLanded = `落地单价（元/${u}）＝ 报价 × 汇率 ×（1 + 关税率 0%）。只含货值，不含运费、库存与资金成本。`;
        const tipHold = `库存持有（元/${u}）＝ 落地单价 ${fmtY(t.landed_price, 0)} × 持有率 ${(hr * 100).toFixed(0)}% ×（承诺交期 ${leadDays} 天 + 安全库存 ${safetyDays.toFixed(0)} 天）÷ 365。交期越长、单价越高，这一项越贵——远距离的低价常被它吃掉。`;
        const tipQuality = `质量成本（元/${u}）＝ 不合格率 ${(r.metrics.defect_rate * 100).toFixed(2)}% × 单件处理代价 ${unitQ} 元（返工 ${state.cm.quality_rework} + 退货物流 ${state.cm.quality_return_logistics}${m.criticality === "A" ? " + 关键件事故 " + state.cm.quality_critical_incident : ""}）。按处理代价算，不按货值倍数罚。`;
        const tipTerms = `账期收益（元/${u}）＝ − 账期 ${termsDays} 天 ÷ 365 × 资金成本率 ${(state.cm.capital_cost_rate * 100).toFixed(1)}% × 落地单价。负值代表收益：账期越长，占用的自有资金越少。`;
        const tipOtif = r.metrics.n_lines > 0
          ? `OTIF ＝ 按承诺窗口完整交付的批次 ÷ 总批次，本供应商 ${r.metrics.n_lines} 笔成交；低于 ${(B.sc.hard_gates.otif_min * 100).toFixed(0)}% 触发硬淘汰。`
          : `无成交记录，OTIF 不可评；这类供应商不参与份额分配。`;
        return `<div class="sup-col ${r.rel.is_active ? "" : "inactive"}" data-act="sup" data-id="${r.rel.supplier_id}">
          <div class="nm"><span>${r.sup.name}</span>${gradeTag(r.score.grade)}</div>
          <div class="small muted">${r.sup.city} · ${r.rel.cert_status}${r.rel.is_active ? "" : " · 未下单"}</div>
          <div class="tco">${fmtY(t.tco, 0)}</div>
          <div class="delta ${prem > .001 ? "up" : "flat"}">TCO 溢价 ${fmtPct(prem)} <span class="muted">vs 最低</span>${Math.abs(t.tco / base - 1) > 0.0005 ? " " + deltaChip(t.tco, base) : ""}</div>
          ${stackBar(t)}
          <dl>
            <dt title="落地单价：报价 × 汇率 ×（1 + 关税率），只算货值">落地单价</dt><dd title="${tipLanded}">${fmtY(t.landed_price, 0)}<span class="per">/${u}</span></dd>
            <dt title="单位运费：把一票运费摊到每个${u}上，不是每公里单价">运费</dt><dd title="${ftip}">${fmtY(t.freight, 1)}<span class="per">/${u}</span></dd>
            <dt title="库存持有：单价 × 持有率 ×（交期 + 安全库存）/365">库存持有</dt><dd title="${tipHold}">${fmtY(t.holding, 1)}<span class="per">/${u}</span></dd>
            <dt title="质量成本：不合格率 × 单件处理代价">质量成本</dt><dd title="${tipQuality}">${fmtY(t.quality, 1)}<span class="per">/${u}</span></dd>
            <dt title="账期收益：负值＝收益，账期越长占用的资金越少">账期收益</dt><dd title="${tipTerms}">${fmtY(t.terms_benefit, 1)}<span class="per">/${u}</span></dd>
            <dt title="OTIF：按时按量完整交付的批次占比">OTIF</dt><dd title="${tipOtif}">${fmtPct(r.metrics.otif)}</dd>
            <dt title="不合格率：不良数量 ÷ 交付数量，超过 ${(B.sc.hard_gates.defect_max * 100).toFixed(0)}% 触发硬淘汰">不合格率</dt><dd title="共 ${r.metrics.n_lines} 笔成交；高于 ${(B.sc.hard_gates.defect_max * 100).toFixed(0)}% 会在硬约束阶段出局">${fmtPct(r.metrics.defect_rate, 2)}</dd>
            <dt title="承诺交期：合同承诺的生产 + 运输周数，直接进入库存持有的管道天数">承诺交期</dt><dd title="= ${leadDays} 天，已计入库存持有的持有天数">${r.rel.promised_lead_weeks} 周</dd>
            <dt title="MOQ：最小起订量，月分得量低于它会出局">MOQ</dt><dd title="本月按份额分得 ${mo.toFixed(1)} ${u}，MOQ ${r.rel.moq} ${u}，${mo >= r.rel.moq ? "已满足" : "不足，会在份额分配中出局"}"><span>${fmtN(r.rel.moq)}</span> <span class="per">${u}/月</span></dd>
            <dt title="月产能：份额按 ${(B.sc.capacity_utilization * 100).toFixed(0)}% 利用率校验，超出部分回填给有余量的供应商">月产能</dt><dd title="月需求 ${(m.annual_demand / 12).toFixed(0)} ${u}；本供应商当前占用 ${(mo / r.rel.monthly_capacity * 100).toFixed(1)}% 产能">${fmtN(r.rel.monthly_capacity)} <span class="per">${u}/月</span></dd>
            <dt title="公路计费里程：公路为天地图驾车实测抓取，铁路为走廊示意径路，非精确路网测绘">距离</dt><dd title="公路计费里程；海外件不走此模型">${r.sup.province === "海外" ? "海外" : fmtN(r.d.distance_km) + " km"}</dd>
          </dl>
          <div style="margin-top:4px">${riskTag(r.d.risk)}</div>
          ${r.score.gate_hits.length ? `<div class="gate" style="margin-top:6px;line-height:1.45">⛔ ${r.score.gate_hits.join("；")}</div>` : ""}
        </div>`;
      }).join("")}
      </div>
      <h3>QCDS 四轴绩效（活跃供应商）</h3>
      <div id="radar"></div>
      <h3>份额：现状 vs 建议</h3>
      <div class="small muted">现状（台账）</div><div class="share-bar">${curBar || '<div style="width:100%;background:#DCE7F5"></div>'}${restBar}</div>
      ${restNote}
      <div class="small muted">建议（门槛过滤 → QCDS 排序 → 台阶配额 → 产能校验）</div><div class="share-bar">${recBar || '<div style="width:100%;background:#DCE7F5;color:#6C7F96">无可用供应商</div>'}</div>
      <table style="margin-top:8px"><thead><tr><th>供应商</th><th class="num">现状</th><th class="num">建议</th><th>说明</th></tr></thead><tbody>
      ${list.map(r => {
        const rec = alloc.allocations.find(a => a.supplier_id === r.rel.supplier_id);
        const exc = alloc.excluded.find(e => (e.sid || e.supplier_id) === r.rel.supplier_id);
        return `<tr><td>${r.sup.name}</td><td class="num">${r.rel.is_active ? fmtPct(r.rel.allocated_share, 0) : "—"}</td><td class="num">${rec ? fmtPct(rec.share, 0) : "—"}</td><td class="small ${exc ? "gate" : "muted"}">${exc ? exc.reason : (r.rel.is_active ? "" : "在册未下单")}</td></tr>`;
      }).join("")}
      ${restRow}
      </tbody></table>
      ${alloc.gap > .001 ? `<div class="note-box risk">产能缺口 ${fmtPct(alloc.gap)}：现有供应基础无法覆盖全部需求。</div>` : ""}
      ${alloc.notes.map(n => `<div class="note-box warn">${n}</div>`).join("")}
      ${reqHtml}
      <div class="note-box">替代料路径：${{ none: "无（规格锁定，只能原供应商恢复或开新源）", compatible: "兼容料可替，需客户特批约 4 周", direct: "同规格直换" }[m.alternate_path]}。认证周期：关键件 16 周量级（见各供应商认证态）。</div>`;
    const radarEl = document.getElementById("radar");
    if (radarChart) { radarChart.dispose(); radarChart = null; }
    radarChart = echarts.init(radarEl);
    const colors = ["#2F6BFF", "#2E9E7E", "#F2A024", "#E0484D", "#8B5CF6"];
    radarChart.setOption(dkOpt({
      animationDuration: 180,
      radar: {
        indicator: [{ name: "Q 质量", max: 100 }, { name: "C 成本", max: 100 }, { name: "D 交付", max: 100 }, { name: "S 服务", max: 100 }],
        radius: "62%", axisName: { color: "#6C7F96", fontSize: 11 },
        splitLine: { lineStyle: { color: "#DCE7F5" } }, splitArea: { show: false }, axisLine: { lineStyle: { color: "#DCE7F5" } }
      },
      series: [{
        type: "radar", symbolSize: 3,
        data: active.map((r, i) => ({
          name: r.sup.name, value: [r.score.Q, r.score.C, r.score.D, r.score.S],
          lineStyle: { color: colors[i % 5], width: 1.5 }, itemStyle: { color: colors[i % 5] },
          areaStyle: { color: colors[i % 5], opacity: .08 }
        }))
      }],
      legend: { bottom: 0, textStyle: { color: "#6C7F96", fontSize: 11 }, itemWidth: 12, itemHeight: 8 }
    }));
    const top = reqEv ? reqEv.allocation.allocations[0] : alloc.allocations[0];
    const excNames = (reqEv ? reqEv.excluded : alloc.excluded).map(e => e.name).join("、");
    conclusionText.textContent = `${m.name}${req ? "（" + req.label + "口径）" : ""}：活跃 ${active.length} 家，TCO 极差 ${fmtPct(spread)}；${top ? top.name + " 为建议主供（" + fmtPct(top.share, 0) + "）" : "无可用供应商（硬约束全被排除）"}${excNames ? "；" + excNames + " 被门槛/MOQ 出局" : ""}。`;
  }

  // ---------- 断供模拟（D-08） ----------
  const SIM_EVENTS = ["台风", "限电", "港口拥堵", "供应商事故"];
  const ALT_TEXT = { none: "无替代料路径（规格锁定）", compatible: "兼容料可替，需客户特批约 4 周", direct: "同规格直换（来料验证约 1 周）" };
  function tierTag(t) { return `<span class="tag t-${t}">${t}</span>`; }
  const TIER_SHORT = { "可切换": "可切换", "中断期内无法切换": "无法切换", "无解": "无解" };
  function tierTagShort(t) { return `<span class="tag t-${t}" title="${t}">${TIER_SHORT[t] || t}</span>`; }
  function simTargets(type) {
    if (type === "supplier") return B.suppliers.map(s => [s.supplier_id, `${s.name}（${s.city}）`]);
    if (type === "city") return [...new Set(B.suppliers.filter(s => s.city !== "海外").map(s => s.city))].map(c => [c, c]);
    return [...new Set(B.suppliers.map(s => s.province))].map(p => [p, p]);
  }
  function renderSim() {
    const s = state.sim;
    const sim = C.simulateDisruption({ type: s.type, id: s.id }, s.days, s.event, state.cm);
    const L = sim.line;
    const bn = sim.materials.slice().sort((a, b) => (b.downtime_days - a.downtime_days) || (a.coverage_days - b.coverage_days))[0];
    let tl = "";
    if (bn) {
      const cov = Math.min(bn.coverage_days, s.days);
      const redEnd = (bn.switch_days != null && bn.switch_days < s.days) ? Math.max(cov, bn.switch_days) : s.days;
      const w = x => (x / s.days * 100).toFixed(2) + "%";
      tl = `<h3>产线时间轴（瓶颈物料：${bn.material_id} ${bn.name}）</h3>
      <div class="sim-tl">
        <div style="width:${w(cov)};background:#2E9E7E" title="库存+在途覆盖"></div>
        <div style="width:${w(Math.max(0, redEnd - cov))};background:#E0484D" title="停线"></div>
        ${redEnd < s.days ? `<div style="width:${w(s.days - redEnd)};background:#2F6BFF" title="切换完成/恢复生产"></div>` : ""}
      </div>
      <div class="sim-tl-l"><span>第 0 天 中断开始</span><span>${bn.downtime_days > 0 ? `第 ${bn.coverage_days} 天断线` : "库存覆盖全程"} · 停线 ${L.downtime_days} 天</span><span>第 ${s.days} 天 中断结束</span></div>`;
    }
    panel.innerHTML = `
      <div class="crumb"><a data-act="overview">全国总览</a> / 断供模拟</div>
      <h2>断供模拟 <span class="tag">八步损失链</span></h2>
      <div class="sim-ctrl">
        <span class="sim-field"><span class="sf-lbl">中断对象</span>
        <select id="simType">${[["supplier", "供应商"], ["city", "城市"], ["province", "省份"]].map(([v, l]) => `<option value="${v}" ${s.type === v ? "selected" : ""}>${l}</option>`).join("")}</select>
        <select id="simTarget">${simTargets(s.type).map(([v, l]) => `<option value="${v}" ${s.id === v ? "selected" : ""}>${l}</option>`).join("")}</select></span>
        <span class="sim-field"><span class="sf-lbl">事件</span>
        <select id="simEvent">${SIM_EVENTS.map(e => `<option ${s.event === e ? "selected" : ""}>${e}</option>`).join("")}</select></span>
        <span class="sim-days-row"><span>中断天数</span>
        <input type="range" id="simDays" min="1" max="30" value="${s.days}"><b id="simDaysV">${s.days} 天</b></span>
      </div>
      ${sim.affected_suppliers.length === 0 ? `<div class="note-box">该目标没有活跃供应关系，不产生断供影响。</div>` : `
      <div class="note-box${sim.worst_tier === "无解" ? " risk" : sim.worst_tier === "中断期内无法切换" ? " warn" : ""}">${sim.target.name} · ${sim.event} · 中断 ${s.days} 天：命中 ${sim.affected_suppliers.length} 家活跃供应商（${sim.affected_suppliers.map(x => x.name).join("、")}），${sim.materials.length} 种物料受影响。最差结论：${tierTag(sim.worst_tier)}</div>
      <div class="kpi-row sim-kpi">
        <div class="kpi"><div class="v small">${L.downtime_days} 天</div><div class="l" title="产线停线天数（天）">产线停线</div></div>
        <div class="kpi"><div class="v small">${fmtBig(L.nominal_margin_loss)}</div><div class="l" title="名义停线损失（元），未考虑追产补救">名义停线损失</div></div>
        <div class="kpi"><div class="v small">${fmtBig(L.margin_loss)}</div><div class="l" title="追产后毛利损失（元）">追产毛利损失<br><span class="l-sub">可追 ${L.recoverable_units} 台</span><br><span class="l-sub">不可追 ${L.unrecoverable_units} 台</span></div></div>
        <div class="kpi"><div class="v small">${fmtBig(L.penalty)}</div><div class="l" title="客户违约金（元），封顶为逾期金额的 10%">客户违约金${L.penalty_cap_hit ? '<br><span class="l-sub">已触封顶</span>' : ""}</div></div>
        <div class="kpi"><div class="v small">${fmtBig(L.total_hard_loss)}</div><div class="l" title="硬损失合计（元）= 追产后毛利损失 + 客户违约金">硬损失合计</div></div>
      </div>
      ${tl}
      <h3>逐物料结论（点行进入比价）</h3>
      <div class="table-scroll">
      <table class="sim-table">
      <colgroup><col class="c-mat"><col class="c-share"><col class="c-cov"><col class="c-tier"><col class="c-sw"><col class="c-cost"></colgroup>
      <thead><tr><th title="物料">物料</th><th class="num" title="受影响份额">份额</th><th class="num" title="库存覆盖天数（含在途）">覆盖</th><th class="ctr" title="结论：可切换 / 中断期内无法切换 / 无解">结论</th><th class="num" title="最早可切换天数（第 N 天）">最早切换</th><th class="num" title="切换成本（元，首月口径）">切换成本</th></tr></thead><tbody>
      ${sim.materials.map(m => `<tr class="clickable" data-act="mat" data-id="${m.material_id}">
        <td class="c-mat" title="${m.name}">${m.name}</td><td class="num">${fmtPct(m.affected_share, 0)}</td><td class="num">${m.coverage_days} 天</td>
        <td class="ctr">${tierTagShort(m.tier)}</td><td class="num">${m.earliest_switch_day != null ? "第" + m.earliest_switch_day + "天" : "—"}</td>
        <td class="num">${m.switch_cost ? fmtBig(m.switch_cost.total) : "—"}</td></tr>`).join("")}
      </tbody></table>
      </div>
      <h3>损失链明细</h3>
      ${sim.materials.map(m => `
        <div class="note-box${m.tier === "无解" ? " risk" : m.tier === "中断期内无法切换" ? " warn" : ""}">
          <b>${m.material_id} ${m.name}</b>（${m.affected_suppliers.join("、")} 份额 ${fmtPct(m.affected_share, 0)}）：${m.note}<br>
          ${m.backups.length ? `备选承接：${m.backups.map(b => `${b.name}（${b.cert_status}，月承接 ${fmtN(b.take_monthly)}，切换 ${b.switch_days} 天）`).join("；")}<br>` : ""}
          ${m.rejected.length ? `<span class="muted">筛除：${m.rejected.map(x => `${x.name}——${x.reason}`).join("；")}</span><br>` : ""}
          ${m.switch_cost ? `切换成本：验证 ${fmtN(m.switch_cost.verify)} + 加急运费 ${fmtN(m.switch_cost.expedite)} + 新供溢价 ${fmtN(m.switch_cost.price_delta)} + 质量爬坡 ${fmtN(m.switch_cost.ramp)} = <b>${fmtN(m.switch_cost.total)} 元</b>（首月口径）<br>` : ""}
          替代料：${ALT_TEXT[m.alternate_path]}
        </div>`).join("")}
      <div class="note-box">口径（D-08）：同区域供应商按 100% 受影响（保守）；已发货在途照常到货，港口拥堵事件下受影响供应商在途不计入；已认证备选按现货/加急直发（切换 0 天），需验证按认证周期；追产 = 日产能 × ${(state.cm.catchup_uplift * 100).toFixed(0)}% × ${state.cm.catchup_window_days} 天窗口，可追产部分毛利损失趋近 0、只剩违约金；违约金 = 逾期台数 × 单台售价 × 日费率 × 逾期天数，封顶 ${(state.cm.penalty_cap * 100).toFixed(0)}%。评分与运费按基准台账口径。</div>`}
    `;
    conclusionText.textContent = sim.affected_suppliers.length === 0
      ? `${sim.target.name}：无活跃供应关系，不产生断供影响。`
      : `${sim.target.name} ${sim.event}中断 ${s.days} 天：${sim.materials.length} 种物料受影响，产线停线 ${L.downtime_days} 天，硬损失 ${fmtBig(L.total_hard_loss)} 元（违约金 ${fmtBig(L.penalty)}${L.penalty_cap_hit ? "，已触封顶" : ""}）；最差结论：${sim.worst_tier}。`;
  }

  function camOf() {
    const g = (chart.getOption().geo || [])[0] || {};
    return { center: (g.center || [104, 36]).slice(), zoom: g.zoom || 1 };
  }
  function snapshotView(v) {
    if (!v || v.type === "sup") return { type: "overview" };
    if (v.type === "mat") return { type: "mat", id: v.id };
    if (v.type === "province" || v.type === "city" || v.type === "site" || v.type === "sim") return Object.assign({}, v);
    return { type: "overview" };
  }
  function setView(v, opt) {
    const keepCam = opt && opt.keepCamera ? camOf() : null;
    const prev = state.view;
    state.view = v;
    if (v.type === "sup") {
      if (!prev || prev.type !== "sup") state.back = snapshotView(prev);   // D-06-r77：记住来处，再点一次原地退回
      // D-06-r125：先钻了省/市再点供应商 → 取消省级突出，只保留供应商链路（两者混在一起，
      // 省份会压住链路配色、链路省又点亮不了）。原钻取位置暂存，退回时原样恢复。
      if (state.prov || state.city) state.backDrill = { prov: state.prov, city: state.city };
      state.prov = null; state.city = null;
      state.sup = v.id;
      const s0 = SUP[v.id];
      if (s0 && s0.province === "海外") state.viewOverride = null;   // 境外供应商不在中国地图定位，回到全国视角
      else { const fv = fitSupplierRouteView(v.id); if (fv) state.viewOverride = fv; }  // D-06-r38：按该供应商→本厂整条径路取景（原为贴所在市，只留一条线时会出屏）
    } else if (v.type === "mat") {
      state.mat = v.id;
      state.sup = null;                        // D-06-r39：从供应商详情点物料行进入时清掉选中供应商，否则只剩它一条干线
      state.prov = null; state.city = null;   // 物料比价为全国口径，退出省/市钻取
      state.viewOverride = null;              // 回到全国/适配视角，展示该物料全部供应商
    } else {
      state.mat = null;   // 进入总览/省/市/本厂/模拟等上下文，清除物料过滤残留
      // D-06-r125：从供应商链路退回省/市时，把进链路前暂存的钻取位置还原（调用方已赋值则不动）
      if ((v.type === "province" || v.type === "city") && !state.prov && state.backDrill) {
        state.prov = state.backDrill.prov;
        state.city = v.type === "city" ? state.backDrill.city : null;
      }
      if (v.type === "overview") state.backDrill = null;
    }
    if (keepCam) state.viewOverride = keepCam;   // D-06-r77：取消突出/退回上级都不动视角
    render();
    refreshMap();
    document.querySelectorAll(".mat-item").forEach(el => el.classList.toggle("active", el.dataset.id === state.mat && v.type === "mat"));
  }
  // D-06-r77：再点同一家供应商（或它那条干线）= 取消改为突出，直接退回原来的视图，视角不动
  function toggleSup(sid) {
    if (!sid) return;
    if (state.view.type === "sup" && state.sup === sid) {
      const back = state.back || { type: "overview" };
      state.sup = null; state.hlProv = null;
      state.back = null;
      setView(back.type === "mat" && MAT[back.id] ? back : { type: "overview" }, { keepCamera: true });
      return;
    }
    setView({ type: "sup", id: sid });
  }
  function render() {
    const v = state.view;
    if (v.type === "overview") renderOverview();
    else if (v.type === "province") renderProvince(v.name);
    else if (v.type === "city") renderCity(v.name);
    else if (v.type === "site") renderSite();
    else if (v.type === "sup") renderSupplier(v.id);
    else if (v.type === "mat") renderMaterial(v.id);
    else if (v.type === "sim") renderSim();
  }
  panel.addEventListener("click", e => {
    const el = e.target.closest("[data-act]");
    if (!el) return;
    const act = el.dataset.act;
    if (act === "overview") { state.prov = null; state.city = null; state.sup = null; state.viewOverride = null; setView({ type: "overview" }); }
    else if (act === "prov") { state.prov = el.dataset.name; state.city = null; state.viewOverride = null; setView({ type: "province", name: state.prov }); }
    else if (act === "city") { const nm = el.dataset.name; const pref = prefOf(state.prov, nm); if (pref) { state.city = pref; state.viewOverride = null; } setView({ type: "city", name: nm }); }
    else if (act === "sup") setView({ type: "sup", id: el.dataset.id });
    else if (act === "mat") setView({ type: "mat", id: el.dataset.id });
    else if (act === "sim-open") {
      state.sim = { type: el.dataset.type, id: el.dataset.id, days: state.sim.days, event: state.sim.event };
      setView({ type: "sim" });
    }
    else if (act === "req-sc") {
      const sc = el.dataset.sc;
      if (sc === "基准") state.req = null;
      else state.req = { mid: state.mat, label: sc, w: Object.assign({}, SC.scenarios[sc]),
        qty: Math.round(MAT[state.mat].annual_demand / 12), days: 45, cert: false };
      render();
    }
  });
  // 断供模拟 / 需求驱动控件（change 提交重算，input 只更新读数避免拖动中重绘）
  panel.addEventListener("input", e => {
    const t = e.target;
    if (t.id === "simDays") document.getElementById("simDaysV").textContent = t.value + " 天";
    else if (t.classList.contains("req-w")) {
      state.req.w[t.dataset.k] = parseFloat(t.value);
      t.closest(".req-w-row").querySelector("b").textContent = (parseFloat(t.value) * 100).toFixed(0) + "%";
    }
  });
  panel.addEventListener("change", e => {
    const t = e.target;
    if (t.id === "simType") {
      state.sim.type = t.value;
      state.sim.id = t.value === "supplier" ? "SUP01" : t.value === "city" ? "东莞" : "广东";
      render();
    }
    else if (t.id === "simTarget") { state.sim.id = t.value; render(); }
    else if (t.id === "simEvent") { state.sim.event = t.value; render(); }
    else if (t.id === "simDays") { state.sim.days = parseInt(t.value, 10); render(); }
    else if (t.id === "reqQty") { state.req.qty = Math.max(1, parseInt(t.value, 10) || 1); render(); }
    else if (t.id === "reqDays") { state.req.days = Math.max(1, parseInt(t.value, 10) || 1); render(); }
    else if (t.id === "reqCert") { state.req.cert = t.checked; render(); }
    else if (t.classList.contains("req-w")) { state.req.label = "自定义"; render(); }
  });

  // ---------- 侧栏 ----------
  const matlist = document.getElementById("matlist");
  // 左侧物料圆点：按 Kraljic 分类对应的供应重要程度四级着色（红→橙→黄→绿，高→低）
  const KRALJIC_DOT = { "战略": "#E0484D", "瓶颈": "#F2A024", "杠杆": "#2F6BFF", "一般": "#2E9E7E" };
  const KRALJIC_LEVEL = { "战略": "寡头配额·重点保障", "瓶颈": "供应风险高·替代难·重点保供", "杠杆": "多源可替代·可议价", "一般": "标准件·供应充足" };
  // 侧栏排序（D-06-r25）：先按 Kraljic 供应分类优先级 战略＞瓶颈＞杠杆＞一般（与圆点/右侧标签同构），
  // 同分类内按年采购额 annual_spend_cny 降序，再以 material_id 升序兜底；海外供应商入口不参与排序、固定置底
  const KRALJIC_ORDER = { "战略": 0, "瓶颈": 1, "杠杆": 2, "一般": 3 };
  const kraljicRank = t => Object.prototype.hasOwnProperty.call(KRALJIC_ORDER, t) ? KRALJIC_ORDER[t] : 9;
  const matSpend = mid => {
    const dm = DER.materials;
    const e = dm ? (dm[mid] || (Array.isArray(dm) ? dm.find(x => x.material_id === mid) : null)) : null;
    return e && typeof e.annual_spend_cny === "number" ? e.annual_spend_cny : 0;
  };
  const sortedMats = [...B.materials].sort((a, b) =>
    kraljicRank(a.kraljic_type) - kraljicRank(b.kraljic_type) ||
    matSpend(b.material_id) - matSpend(a.material_id) ||
    a.material_id.localeCompare(b.material_id)
  );
  matlist.innerHTML = sortedMats.map(m =>
    `<div class="mat-item" data-id="${m.material_id}"><span class="dot" style="background:${KRALJIC_DOT[m.kraljic_type] || "#9AA7B8"}"></span><span class="nm">${m.name}</span><span class="kt" title="Kraljic 供应分类：${m.kraljic_type}（${KRALJIC_LEVEL[m.kraljic_type] || "—"}）\n功能关键度：${m.criticality}（与供应分类相互独立）">${m.kraljic_type}</span></div>`
  ).join("") + `<div class="mat-item" data-sup="SUP29" style="border-top:1px solid var(--line);margin-top:8px;padding-top:8px"><span class="dot" style="background:#6C7F96"></span><span class="nm">海外 · 擎算半导体</span><span class="kt" title="海外战略供应商（供应商入口，非物料）">战略</span></div>`;
  matlist.addEventListener("click", e => {
    const el = e.target.closest(".mat-item");
    if (!el) return;
    if (el.dataset.sup) setView({ type: "sup", id: el.dataset.sup });
    else setView({ type: "mat", id: el.dataset.id });
  });
  document.getElementById("btnOverview").addEventListener("click", () => {
    state.prov = null; state.city = null; state.sup = null; state.viewOverride = null;
    setView({ type: "overview" });
  });

  // ---------- 系数抽屉 ----------
  const COEFS = [
    { k: "truck_rate_4_2m", l: "4.2m 厢车运价", u: "元/km", step: .1, range: [2, 15] },
    { k: "truck_rate_9_6m", l: "9.6m 气垫车运价", u: "元/km", step: .1, range: [2, 15] },
    { k: "load_fee_under_100km", l: "短途装卸费（<100km）", u: "元/趟", step: 10, range: [100, 800] },
    { k: "ltl_min_charge", l: "零担最低票费", u: "元/票", step: 5, range: [20, 80] },
    { k: "capital_cost_rate", l: "资金成本率（账期折现）", u: "%", step: .005, range: [.02, .12], pct: true },
    { k: "holding_rate_high_tech", l: "高科技件库存持有率", u: "%", step: .01, range: [.05, .3], pct: true },
    { k: "holding_rate_commodity", l: "标准件库存持有率", u: "%", step: .01, range: [.05, .3], pct: true },
    { k: "quality_rework", l: "返工处理单价", u: "元/件", step: 5, range: [40, 120] },
    { k: "quality_return_logistics", l: "退货物流单价", u: "元/件", step: 5, range: [20, 60] },
    { k: "quality_critical_incident", l: "A类关键件连带处理", u: "元/件", step: 25, range: [150, 450] }
  ];
  const coefBody = document.getElementById("coefBody");
  function buildCoefUI() {
    coefBody.innerHTML = COEFS.map(c => {
      const v = state.cm[c.k];
      const disp = c.pct ? (v * 100).toFixed(1) + "%" : v.toFixed(c.step < 1 ? 1 : 0);
      return `<div class="coef" data-k="${c.k}">
        <div class="c-l"><span>${c.l}</span><b>${disp}</b></div>
        <input type="range" min="${c.range[0]}" max="${c.range[1]}" step="${c.step}" value="${v}">
        <div class="c-range">可调范围 ${c.pct ? fmtPct(c.range[0], 0) + "–" + fmtPct(c.range[1], 0) : c.range[0] + "–" + c.range[1]} ${c.pct ? "" : c.u} · 基准 ${c.pct ? fmtPct(B.cm[c.k], 1) : B.cm[c.k]}</div>
      </div>`;
    }).join("") + `<div class="note-box">运费 = 包车模型（往返×2，&lt;100km 加装卸费；精密件气垫专车、标准件零担）；库存持有 = 单价 × 持有率 ×（管道交期 + 安全库存天数）/365；质量成本 = 不合格率 × 处理单价（A类加连带）；账期收益 = −账期/365 × 资金成本率 × 单价。停线损失独立计算，不进 TCO。</div>`;
    coefBody.querySelectorAll("input[type=range]").forEach(inp => {
      inp.addEventListener("input", () => {
        const k = inp.closest(".coef").dataset.k;
        state.cm[k] = parseFloat(inp.value);
        const c = COEFS.find(x => x.k === k);
        inp.closest(".coef").querySelector("b").textContent = c.pct ? (state.cm[k] * 100).toFixed(1) + "%" : state.cm[k].toFixed(c.step < 1 ? 1 : 0);
        LIVE = C.recompute(state.cm);
        render();
      });
    });
  }
  const drawer = document.getElementById("drawer"), mask = document.getElementById("mask");
  document.getElementById("btnCoef").addEventListener("click", () => { buildCoefUI(); drawer.classList.add("open"); mask.classList.add("show"); });
  document.getElementById("btnCloseDrawer").addEventListener("click", () => { drawer.classList.remove("open"); mask.classList.remove("show"); });
  mask.addEventListener("click", () => { drawer.classList.remove("open"); mask.classList.remove("show"); });
  document.getElementById("btnResetCoef").addEventListener("click", () => {
    state.cm = Object.assign({}, B.cm);
    LIVE = C.recompute(state.cm); buildCoefUI(); render();
  });

  // ---------- 地图图层开关与还原视角 ----------
  document.querySelectorAll("#mapctrl input[data-layer]").forEach(inp => {
    inp.addEventListener("change", () => { state.layers[inp.dataset.layer] = inp.checked; refreshMap(); });
  });
  document.getElementById("btnResetView").addEventListener("click", () => {
    state.prov = null; state.city = null; state.sup = null; state.viewOverride = null;
    setView({ type: "overview" }); refreshMap();
  });

  document.getElementById("btnSim").addEventListener("click", () => setView({ type: "sim" }));

  // ---------- AI 悬浮球（第 5 步 D-11，规则版；只解释不改数） ----------
  const AI = window.BOARD_AI;
  const aiFab = document.getElementById("aiFab");
  const aiChat = document.getElementById("aiChat");
  const aiBody = document.getElementById("aiBody");
  const aiInput = document.getElementById("aiInput");
  const aiCtxTag = document.getElementById("aiCtxTag");
  const aiBadge = document.getElementById("aiBadge");
  const aiMsgs = [];
  function aiCtxLabel() {
    const v = state.view;
    if (v.type === "mat") return "物料 · " + (MAT[v.id] ? MAT[v.id].name : v.id);
    if (v.type === "sup") return "供应商 · " + (SUP[v.id] ? SUP[v.id].short_name : v.id);
    if (v.type === "province") return "省份 · " + v.name;
    if (v.type === "city") return "城市 · " + v.name;
    if (v.type === "site") return "本厂 · 东莞";
    if (v.type === "sim") return "断供模拟";
    return "全国总览";
  }
  function aiCtx() {
    const v = state.view;
    const mid = (v.type === "mat") ? state.mat : (v.type === "sup" ? state.mat : null);
    let spread = 0;
    if (mid && LIVE.byMat[mid]) {
      const ts = LIVE.byMat[mid].filter(x => x.rel.is_active).map(x => x.tco.tco);
      spread = ts.length > 1 ? (Math.max.apply(null, ts) - Math.min.apply(null, ts)) / Math.min.apply(null, ts) : 0;
    }
    return { mid, req: state.req, spread, supId: (v.type === "sup" ? v.id : null) };
  }
  function aiPush(m) {
    aiMsgs.push(m);
    const row = document.createElement("div");
    row.className = "msg" + (m.role === "me" ? " me" : "");
    const bub = document.createElement("div");
    bub.className = "bubble " + (m.role === "me" ? "me" : "ai");
    bub.textContent = m.text;
    if (m.apply) {
      const btn = document.createElement("button");
      btn.type = "button"; btn.className = "ai-apply";
      btn.textContent = "回填到需求驱动评估";
      btn.addEventListener("click", () => {
        const p = m.apply;
        state.req = { mid: p.mid, label: p.label, w: p.w, qty: p.qty, days: p.days, cert: p.cert };
        setView({ type: "mat", id: p.mid });
        btn.disabled = true; btn.textContent = "已回填，可在控件里改";
        aiPush({ role: "ai", text: "已填进需求驱动评估，下面的排序和份额按你的权重重算过；不满意直接拖滑块改。" });
      });
      bub.appendChild(btn);
    }
    if (m.options && m.options.length) {
      const wrap = document.createElement("div");
      wrap.className = "ai-chips";
      m.options.forEach(o => {
        const c = document.createElement("button");
        c.type = "button"; c.className = "ai-chip"; c.textContent = o.label;
        c.addEventListener("click", () => { aiInput.value = o.text; aiSend(); });
        wrap.appendChild(c);
      });
      bub.appendChild(wrap);
    }
    row.appendChild(bub); aiBody.appendChild(row);
    aiBody.scrollTop = aiBody.scrollHeight;
  }
  // “正在思考”气泡，返回移除函数
  function aiTyping() {
    const row = document.createElement("div");
    row.className = "msg";
    const bub = document.createElement("div");
    bub.className = "bubble ai";
    bub.innerHTML = '<span class="ai-dots"><i></i><i></i><i></i></span>';
    row.appendChild(bub); aiBody.appendChild(row);
    aiBody.scrollTop = aiBody.scrollHeight;
    return () => row.remove();
  }
  function aiBadgeSet(engine, llmFailed) {
    if (llmFailed) {
      aiBadge.textContent = "规则兜底";
      aiBadge.style.color = "#B26A00"; aiBadge.style.background = "rgba(242,160,36,.16)";
    } else if (engine === "llm" || engine === "llm-extract") {
      aiBadge.textContent = "大模型";
      aiBadge.style.color = "#1F8A4C"; aiBadge.style.background = "rgba(31,164,99,.12)";
    } else if (engine === "standby") {
      aiBadge.textContent = "模型待命";
      aiBadge.style.color = "#1F8A4C"; aiBadge.style.background = "rgba(31,164,99,.12)";
    } else {
      aiBadge.textContent = "规则版";
      aiBadge.style.color = "#2F6BFF"; aiBadge.style.background = "rgba(47,107,255,.1)";
    }
  }
  let aiBusy = false;
  async function aiSend() {
    const t = aiInput.value.trim();
    if (!t || !AI || aiBusy) return;
    aiBusy = true;
    aiInput.value = "";
    aiCtxTag.textContent = "当前：" + aiCtxLabel();
    aiPush({ role: "me", text: t });
    AI.setCm(state.cm);
    const done = aiTyping();
    aiInput.disabled = true;
    const sendBtn = document.getElementById("aiSend");
    sendBtn.disabled = true;
    try {
      const res = await AI.chatAsync(t, aiCtx());
      done();
      aiPush({ role: "ai", text: res.reply, apply: res.apply, options: res.options });
      aiBadgeSet(res.engine, res.llmFailed);
    } catch (e) {
      done();
      aiPush({ role: "ai", text: "刚才处理出了点问题，已用本地规则兜底；你也可以换个说法再试。" });
      aiBadgeSet("rule", true);
    } finally {
      aiBusy = false;
      aiInput.disabled = false;
      sendBtn.disabled = false;
      try { aiInput.focus(); } catch (err) {}
    }
  }
  document.getElementById("aiSend").addEventListener("click", aiSend);
  aiInput.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); aiSend(); } });

  // ---- 大模型设置（可选；配置只存本机 localStorage，请求由浏览器直发） ----
  const aiCfgBtn = document.getElementById("aiCfgBtn");
  const aiCfgPanel = document.getElementById("aiCfgPanel");
  const aiCfgOn = document.getElementById("aiCfgOn");
  const aiCfgEndpoint = document.getElementById("aiCfgEndpoint");
  const aiCfgModel = document.getElementById("aiCfgModel");
  const aiCfgKey = document.getElementById("aiCfgKey");
  const aiCfgStatus = document.getElementById("aiCfgStatus");
  function aiCfgRefresh() {
    const c = AI.getCfg();
    if (c) {
      aiCfgOn.checked = c.enabled;
      aiCfgEndpoint.value = c.endpoint || "";
      aiCfgModel.value = c.model || "";
      aiCfgKey.value = c.key || "";
      aiBadgeSet(c.enabled ? "standby" : "rule", false);
    } else {
      aiCfgOn.checked = false;
      aiCfgEndpoint.value = ""; aiCfgModel.value = ""; aiCfgKey.value = "";
      aiBadgeSet("rule", false);
    }
  }
  function aiCfgPosition() {
    const r = aiCfgBtn.getBoundingClientRect();
    const w = 312;
    const left = Math.min(Math.max(r.right - w, 8), window.innerWidth - w - 8);
    let top = r.bottom + 6;
    if (top + 330 > window.innerHeight) top = Math.max(8, r.top - 336);
    aiCfgPanel.style.left = left + "px";
    aiCfgPanel.style.top = top + "px";
  }
  aiCfgBtn.addEventListener("click", e => {
    e.stopPropagation();
    const open = aiCfgPanel.classList.toggle("open");
    if (open) { aiCfgRefresh(); aiCfgPosition(); }
  });
  document.addEventListener("pointerdown", e => {
    if (aiCfgPanel.classList.contains("open") && !aiCfgPanel.contains(e.target) && !aiCfgBtn.contains(e.target)) {
      aiCfgPanel.classList.remove("open");
    }
  });
  document.getElementById("aiCfgSave").addEventListener("click", () => {
    const endpoint = aiCfgEndpoint.value.trim(), model = aiCfgModel.value.trim(), key = aiCfgKey.value.trim();
    if (aiCfgOn.checked && (!endpoint || !key)) {
      aiCfgStatus.textContent = "启用时接口地址和 API Key 都要填。";
      aiCfgStatus.className = "ac-cfg-status err";
      return;
    }
    if (aiCfgOn.checked) AI.saveCfg({ endpoint, model, key, enabled: true });
    else if (endpoint || key) AI.saveCfg({ endpoint, model, key, enabled: false });
    else AI.clearCfg();
    aiCfgStatus.textContent = aiCfgOn.checked ? "已保存：问答优先走大模型，失败自动回落规则版。" : "已保存：当前使用纯本地规则版。";
    aiCfgStatus.className = "ac-cfg-status ok";
    aiBadgeSet(aiCfgOn.checked ? "standby" : "rule", false);
  });
  document.getElementById("aiCfgTest").addEventListener("click", async () => {
    const endpoint = aiCfgEndpoint.value.trim(), model = aiCfgModel.value.trim(), key = aiCfgKey.value.trim();
    if (!endpoint || !key) {
      aiCfgStatus.textContent = "先填接口地址和 API Key 再测试。";
      aiCfgStatus.className = "ac-cfg-status err";
      return;
    }
    AI.saveCfg({ endpoint, model, key, enabled: aiCfgOn.checked });
    aiCfgStatus.textContent = "正在连接…";
    aiCfgStatus.className = "ac-cfg-status";
    const r = await AI.testCfg();
    aiCfgStatus.textContent = r.msg;
    aiCfgStatus.className = "ac-cfg-status " + (r.ok ? "ok" : "err");
  });
  document.getElementById("aiCfgClear").addEventListener("click", () => {
    AI.clearCfg();
    aiCfgRefresh();
    aiCfgStatus.textContent = "已清除本机保存的配置，恢复纯本地规则版。";
    aiCfgStatus.className = "ac-cfg-status ok";
  });
  window.addEventListener("resize", () => { if (aiCfgPanel.classList.contains("open")) aiCfgPosition(); });
  aiCfgRefresh();
  // ---- 悬浮球/对话框：拖动、边缘缩放、球↔窗形变动画（D-06-r43） ----
  const aiHead = document.getElementById("aiHead");
  const aiMin = document.getElementById("aiMin");
  const aiCloseBtn = document.getElementById("aiClose");
  const AI_MIN_W = 300, AI_MIN_H = 300, AI_MARGIN = 8;
  let aiRect = null;          // 对话框目标矩形（拖动/缩放后保存，关闭再开沿用）
  let aiAnimTimer = null;
  function aiDefaultRect() {
    const w = Math.min(380, window.innerWidth - 24);
    const h = Math.min(470, window.innerHeight - 110);
    return { left: window.innerWidth - 18 - w, top: window.innerHeight - 78 - h, width: w, height: h };
  }
  function aiClampRect(r) {
    const w = Math.max(AI_MIN_W, Math.min(r.width, window.innerWidth - AI_MARGIN * 2));
    const h = Math.max(AI_MIN_H, Math.min(r.height, window.innerHeight - AI_MARGIN * 2));
    const left = Math.min(Math.max(r.left, AI_MARGIN), Math.max(AI_MARGIN, window.innerWidth - w - AI_MARGIN));
    const top = Math.min(Math.max(r.top, AI_MARGIN), Math.max(AI_MARGIN, window.innerHeight - h - AI_MARGIN));
    return { left, top, width: w, height: h };
  }
  function aiApplyRect(r, animate) {
    aiChat.classList.toggle("anim-off", !animate);
    aiChat.style.right = "auto"; aiChat.style.bottom = "auto";
    aiChat.style.left = r.left + "px";
    aiChat.style.top = r.top + "px";
    aiChat.style.width = r.width + "px";
    aiChat.style.height = r.height + "px";
  }
  function aiOpen() {
    if (aiChat.classList.contains("open")) return;
    const fr = aiFab.getBoundingClientRect();
    const target = aiClampRect(aiRect || aiDefaultRect());
    aiRect = target;
    aiChat.classList.add("open");
    // 形变期间临时放开 CSS 最小尺寸，否则 52px 的球起点会被 min-width:300 顶住
    aiChat.style.minWidth = "0"; aiChat.style.minHeight = "0";
    aiApplyRect({ left: fr.left, top: fr.top, width: fr.width, height: fr.height }, false);  // 起始＝球的位置与大小
    aiFab.classList.add("hidden");
    void aiChat.offsetWidth;
    setTimeout(() => aiApplyRect(target, true), 30);   // 形变到目标窗（setTimeout 比双 rAF 在嵌入式浏览器更稳）
    clearTimeout(aiAnimTimer);
    aiAnimTimer = setTimeout(() => {
      aiChat.style.minWidth = ""; aiChat.style.minHeight = "";
      // 兜底：个别嵌入式/后台环境不推进 CSS 过渡，强制落到目标矩形（正常浏览器此时动画已结束，无视觉跳变）
      if (aiChat.classList.contains("open") && aiRect) {
        aiChat.classList.add("anim-off");
        aiApplyRect(aiRect, false);
        void aiChat.offsetWidth;
        aiChat.classList.remove("anim-off");
      }
    }, 340);
    aiCtxTag.textContent = "当前：" + aiCtxLabel();
    if (!aiMsgs.length) aiPush({
      role: "ai",
      text: "我是这个看板的解读助手。大白话也行：说数量/到货/认证/偏好，我翻成需求回执；也能解释排序、查份额/TCO/风险/供应商。\n默认纯本地规则、离线可用；点右上角 ⚙ 可接 OpenAI 兼容大模型，回答更口语，失败自动回落。我只解释、不改数，最终签字是人。",
      options: [
        { label: "30万只·45天·交付优先", text: "下月 MLCC 要 30 万只、45 天内到、只认已认证、交付优先" },
        { label: "为什么风禾排第一", text: "为什么风禾排第一" },
        { label: "M07 风险怎么样", text: "M07 风险怎么样" },
        { label: "最高风险在哪个省", text: "最高风险在哪个省" }
      ]
    });
    setTimeout(() => { try { aiInput.focus(); } catch (e) {} }, 300);
  }
  function aiClose() {
    if (!aiChat.classList.contains("open")) return;
    const fr = aiFab.getBoundingClientRect();
    aiChat.style.minWidth = "0"; aiChat.style.minHeight = "0";
    aiApplyRect({ left: fr.left, top: fr.top, width: fr.width, height: fr.height }, true);    // 缩回球
    clearTimeout(aiAnimTimer);
    aiAnimTimer = setTimeout(() => {
      aiChat.classList.remove("open");
      aiFab.classList.remove("hidden");
      aiChat.style.minWidth = ""; aiChat.style.minHeight = "";
      if (aiRect) aiApplyRect(aiRect, false);   // 恢复目标矩形，下次打开仍从球形变
    }, 280);
  }
  // 悬浮球拖动（位移 >4px 判定为拖动，否则视为点击打开）
  let fabDrag = null;
  aiFab.addEventListener("pointerdown", e => {
    if (e.button !== 0) return;
    const r = aiFab.getBoundingClientRect();
    fabDrag = { sx: e.clientX, sy: e.clientY, ox: r.left, oy: r.top, moved: false, id: e.pointerId };
    try { aiFab.setPointerCapture(e.pointerId); } catch (err) {}
  });
  aiFab.addEventListener("pointermove", e => {
    if (!fabDrag || e.pointerId !== fabDrag.id) return;
    const dx = e.clientX - fabDrag.sx, dy = e.clientY - fabDrag.sy;
    if (!fabDrag.moved && Math.hypot(dx, dy) > 4) fabDrag.moved = true;
    if (!fabDrag.moved) return;
    aiFab.classList.add("dragging");
    const w = aiFab.offsetWidth, h = aiFab.offsetHeight;
    const left = Math.min(Math.max(fabDrag.ox + dx, 4), window.innerWidth - w - 4);
    const top = Math.min(Math.max(fabDrag.oy + dy, 4), window.innerHeight - h - 4);
    aiFab.style.right = "auto"; aiFab.style.bottom = "auto";
    aiFab.style.left = left + "px"; aiFab.style.top = top + "px";
  });
  function fabEnd(e) {
    if (!fabDrag) return;
    const wasMoved = fabDrag.moved;
    fabDrag = null;
    aiFab.classList.remove("dragging");
    try { aiFab.releasePointerCapture(e.pointerId); } catch (err) {}
    if (!wasMoved) aiOpen();
  }
  aiFab.addEventListener("pointerup", fabEnd);
  aiFab.addEventListener("pointercancel", fabEnd);
  // 对话框标题栏拖动（点按钮不拖）
  let headDrag = null;
  aiHead.addEventListener("pointerdown", e => {
    if (e.button !== 0 || e.target.closest("button")) return;
    const r = aiChat.getBoundingClientRect();
    headDrag = { sx: e.clientX, sy: e.clientY, ox: r.left, oy: r.top, moved: false, id: e.pointerId };
    try { aiHead.setPointerCapture(e.pointerId); } catch (err) {}
  });
  aiHead.addEventListener("pointermove", e => {
    if (!headDrag || e.pointerId !== headDrag.id) return;
    const dx = e.clientX - headDrag.sx, dy = e.clientY - headDrag.sy;
    if (!headDrag.moved && Math.hypot(dx, dy) > 4) headDrag.moved = true;
    if (!headDrag.moved) return;
    const r = aiChat.getBoundingClientRect();
    const nr = aiClampRect({ left: headDrag.ox + dx, top: headDrag.oy + dy, width: r.width, height: r.height });
    aiApplyRect(nr, false);
    aiRect = nr;
  });
  function headEnd(e) {
    if (!headDrag) return;
    headDrag = null;
    aiChat.classList.remove("anim-off");
    try { aiHead.releasePointerCapture(e.pointerId); } catch (err) {}
  }
  aiHead.addEventListener("pointerup", headEnd);
  aiHead.addEventListener("pointercancel", headEnd);
  // 八向边缘/角拖拽缩放
  document.querySelectorAll(".ac-rz").forEach(h => {
    h.addEventListener("pointerdown", e => {
      if (e.button !== 0) return;
      e.preventDefault(); e.stopPropagation();
      const dir = h.dataset.dir;
      const r = aiChat.getBoundingClientRect();
      const st = { sx: e.clientX, sy: e.clientY, r, id: e.pointerId };
      try { h.setPointerCapture(e.pointerId); } catch (err) {}
      const move = ev => {
        if (ev.pointerId !== st.id) return;
        const dx = ev.clientX - st.sx, dy = ev.clientY - st.sy;
        let left = st.r.left, top = st.r.top, width = st.r.width, height = st.r.height;
        if (dir.indexOf("e") >= 0) width = st.r.width + dx;
        if (dir.indexOf("s") >= 0) height = st.r.height + dy;
        if (dir.indexOf("w") >= 0) { width = st.r.width - dx; left = st.r.left + dx; }
        if (dir.indexOf("n") >= 0) { height = st.r.height - dy; top = st.r.top + dy; }
        if (width < AI_MIN_W) { if (dir.indexOf("w") >= 0) left -= (AI_MIN_W - width); width = AI_MIN_W; }
        if (height < AI_MIN_H) { if (dir.indexOf("n") >= 0) top -= (AI_MIN_H - height); height = AI_MIN_H; }
        const maxW = window.innerWidth - AI_MARGIN * 2, maxH = window.innerHeight - AI_MARGIN * 2;
        if (width > maxW) width = maxW;
        if (height > maxH) height = maxH;
        left = Math.min(Math.max(left, AI_MARGIN), Math.max(AI_MARGIN, window.innerWidth - width - AI_MARGIN));
        top = Math.min(Math.max(top, AI_MARGIN), Math.max(AI_MARGIN, window.innerHeight - height - AI_MARGIN));
        const nr = { left, top, width, height };
        aiApplyRect(nr, false);
        aiRect = nr;
      };
      const up = ev => {
        h.removeEventListener("pointermove", move);
        h.removeEventListener("pointerup", up);
        aiChat.classList.remove("anim-off");
        try { h.releasePointerCapture(st.id); } catch (err) {}
      };
      h.addEventListener("pointermove", move);
      h.addEventListener("pointerup", up);
    });
  });
  aiMin.addEventListener("click", aiClose);
  aiCloseBtn.addEventListener("click", aiClose);
  // 窗口尺寸变化时把球和窗收回可视区
  window.addEventListener("resize", () => {
    if (aiRect) {
      aiRect = aiClampRect(aiRect);
      if (aiChat.classList.contains("open")) aiApplyRect(aiRect, false);
    }
    const fr = aiFab.getBoundingClientRect();
    if (fr.left > window.innerWidth - 4 || fr.top > window.innerHeight - 4 || fr.left < 0 || fr.top < 0) {
      aiFab.style.left = Math.min(Math.max(fr.left, 4), window.innerWidth - aiFab.offsetWidth - 4) + "px";
      aiFab.style.top = Math.min(Math.max(fr.top, 4), window.innerHeight - aiFab.offsetHeight - 4) + "px";
    }
  });
  AI.setCm(state.cm);
  setTimeout(() => { try { AI.warm(); } catch (e) { /* 预生成失败不影响使用 */ } }, 200);

  // ---------- 启动 ----------
  document.getElementById("dataDate").textContent = `数据截至 ${B.meta.generated_at} · 流水 ${B.orders.length} 行 · seed ${B.meta.seed}`;
  refreshMap();
  // 深链：?mat=M04 直达比价（编号见 D-06-r45 重排表）；?prov=广东 直达省份选中；?sup=SUP03 直达供应商详情；?sim=prov:广东&days=7&event=台风 直达断供模拟（便于演示与截图）
  const qp = new URLSearchParams(location.search);
  if (qp.get("sim")) {
    const [t, id] = qp.get("sim").split(":");
    const type = t === "prov" ? "province" : t === "sup" ? "supplier" : "city";
    state.sim = { type, id, days: parseInt(qp.get("days") || "7", 10), event: qp.get("event") || "台风" };
    setView({ type: "sim" });
  }
  else if (qp.get("prov")) { state.prov = qp.get("prov"); setView({ type: "province", name: state.prov }); }
  else if (qp.get("mat")) setView({ type: "mat", id: qp.get("mat") });
  else if (qp.get("sup")) setView({ type: "sup", id: qp.get("sup") });
  else renderOverview();
  window.addEventListener("resize", () => { chart.resize(); if (radarChart) radarChart.resize(); });

  // 自定义悬停浮层：接管页面所有 title/data-tip，即时出现、样式可控
  function tipEsc(s) {
    return String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  }
  function initTip() {
    const box = document.createElement("div");
    box.id = "tip";
    document.body.appendChild(box);
    let cur = null, px = 0, py = 0;
    const place = (x, y) => {
      const w = box.offsetWidth || 320, h = box.offsetHeight || 110, pad = 12;
      const fx = x + 15 + w > innerWidth - pad;
      const fy = y + 18 + h > innerHeight - pad;
      let left = fx ? x - w - 15 : x + 15;
      let top = fy ? y - h - 18 : y + 18;
      left = Math.min(Math.max(pad, left), Math.max(pad, innerWidth - w - pad));
      top = Math.min(Math.max(pad, top), Math.max(pad, innerHeight - h - pad));
      box.style.left = Math.round(left) + "px";
      box.style.top = Math.round(top) + "px";
    };
    const hide = () => { cur = null; box.classList.remove("on"); };
    document.addEventListener("mouseover", e => {
      const el = e.target && e.target.closest ? e.target.closest("[title],[data-tip]") : null;
      if (el === cur) return;
      cur = el;
      const txt = el ? (el.getAttribute("data-tip") || el.getAttribute("title") || "") : "";
      if (!txt) { cur = null; box.classList.remove("on"); return; }
      if (el.hasAttribute("title")) { el.setAttribute("data-tip", txt); el.removeAttribute("title"); }
      const parts = txt.split("\n");
      const rest = parts.slice(1).filter(s => s.trim());
      box.innerHTML = `<span class="r1">${tipEsc(parts[0])}</span>`
        + rest.map(s => `<span class="r2">${tipEsc(s.trim())}</span>`).join("");
      box.classList.toggle("multi", rest.length > 0);
      box.classList.add("on");
      place(px = e.clientX, py = e.clientY);
      setTimeout(() => { if (cur === el) place(px, py); }, 0);
    });
    document.addEventListener("mousemove", e => { if (cur) place(px = e.clientX, py = e.clientY); });
    document.addEventListener("mouseout", e => {
      if (!cur) return;
      if (e.relatedTarget && cur.contains(e.relatedTarget)) return;
      hide();
    });
    document.addEventListener("scroll", hide, true);
    window.addEventListener("blur", hide);
  }
  initTip();

  // ---------- 主题切换按钮（D-06-r70） ----------
  const btnTheme = document.getElementById("btnTheme");
  function syncThemeBtn() { if (btnTheme) btnTheme.textContent = isDark() ? "浅色模式" : "深色模式"; }
  if (btnTheme) {
    syncThemeBtn();
    btnTheme.addEventListener("click", () => {
      const next = isDark() ? "light" : "dark";
      document.documentElement.dataset.theme = next;
      try { localStorage.setItem("swr-theme", next); } catch (e) { /* 忽略 */ }
      syncThemeBtn();
      render();       // 面板（雷达图等）随主题重绘
      refreshMap();   // 地图 option 重新过一遍配色表
    });
  }
})();