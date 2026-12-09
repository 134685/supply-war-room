// 抓取全国 34 个省级单位的下一级行政边界（省→地级市/州/盟；直辖市与港澳→区/县），简化后打包成前端直接加载的 js/city_bounds.js
// 背景：subgeo.js 里只有 150/363 个市带 poly，河南等省完全没有市界，链路视图"展开到市级"时边界画不出来。
// 数据源：https://geo.datav.aliyun.com/areas_v3/bound/{adcode}_full.json（与 assets/china.json 同源，边界口径一致）
// 运行：node scripts/fetch_city_bounds.js   —— 需要联网，产物 js/city_bounds.js + assets/city_bounds.json
const fs = require("fs");
const path = require("path");
const https = require("https");

const ROOT = path.resolve(__dirname, "..");
const TOL = 0.012;   // 简化容差（度），约 1.2km；市界在 z3–z8 下仍贴合
const MIN_RING = 0.008; // 小于该包围盒对角线（度）的碎环直接丢弃（小岛/飞地毛刺）

function normProv(n) { return n.replace(/(壮族|回族|维吾尔)?自治区|省|市|特别行政区/g, ""); }
// 只去掉"自治州/自治县"前缀里的民族名（恩施土家族苗族自治州 → 恩施），避免地图上一串长字挤爆；
// 不用泛化的"…族$"正则，否则"海南藏族自治州"会被啃成空串。
const ETHNIC = ["土家族", "布依族", "哈萨克族", "柯尔克孜族", "维吾尔族", "朝鲜族", "达斡尔族", "鄂温克族", "鄂伦春族",
  "俄罗斯族", "塔吉克族", "塔塔尔族", "乌孜别克族", "仡佬族", "毛南族", "仫佬族", "撒拉族", "东乡族", "裕固族",
  "锡伯族", "赫哲族", "门巴族", "珞巴族", "基诺族", "布朗族", "阿昌族", "普米族", "独龙族", "德昂族", "拉祜族",
  "纳西族", "景颇族", "傈僳族", "哈尼族", "蒙古族", "藏族", "苗族", "侗族", "彝族", "羌族", "傣族", "白族",
  "回族", "壮族", "满族", "瑶族", "畲族", "黎族", "土族", "怒族", "佤族", "水族", "京族", "高山族", "蒙古"];
function normCity(n) {
  let s = n.replace(/市辖区/g, "城区").replace(/地区$|盟$|林区$|市$/, "");
  if (/自治[州县]$/.test(s)) {
    s = s.replace(/自治[州县]$/, "");
    let guard = 0;
    while (guard++ < 4) {
      const hit = ETHNIC.find(t => s.endsWith(t));
      if (!hit) break;
      s = s.slice(0, -hit.length);
    }
  }
  return s || n;
}

function get(url) {
  return new Promise((res, rej) => {
    const req = https.get(url, { headers: { "User-Agent": "Mozilla/5.0" } }, r => {
      if (r.statusCode !== 200) { r.resume(); return rej(new Error("HTTP " + r.statusCode)); }
      let buf = "";
      r.setEncoding("utf8");
      r.on("data", d => (buf += d));
      r.on("end", () => res(buf));
    });
    req.on("error", rej);
    req.setTimeout(30000, () => req.destroy(new Error("timeout")));
  });
}

// Douglas–Peucker（闭合环先去重复首尾点，否则两端点重合会把整段判成零偏差）
function simplify(pts, tol) {
  if (pts.length < 5) return pts;
  const closed = pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1];
  const src = closed ? pts.slice(0, -1) : pts;
  if (src.length < 4) return pts;
  const keep = new Uint8Array(src.length);
  keep[0] = keep[src.length - 1] = 1;
  const stack = [[0, src.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let maxD = -1, idx = -1;
    const [ax, ay] = src[a], [bx, by] = src[b];
    const dx = bx - ax, dy = by - ay;
    const len = Math.hypot(dx, dy) || 1e-9;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs(dy * src[i][0] - dx * src[i][1] + bx * ay - by * ax) / len;
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (maxD > tol && idx > 0) { keep[idx] = 1; stack.push([a, idx], [idx, b]); }
  }
  const out = [];
  for (let i = 0; i < src.length; i++) if (keep[i]) out.push([+src[i][0].toFixed(4), +src[i][1].toFixed(4)]);
  if (out.length && closed) out.push(out[0].slice());
  return out;
}

function ringBox(ring) {
  let a = 999, b = -999, c = 999, d = -999;
  for (const p of ring) { if (p[0] < a) a = p[0]; if (p[0] > b) b = p[0]; if (p[1] < c) c = p[1]; if (p[1] > d) d = p[1]; }
  return [a, b, c, d];
}

(async () => {
  const geo = JSON.parse(fs.readFileSync(path.join(ROOT, "assets/china.json"), "utf8"));
  const provs = geo.features
    .filter(f => f.properties && f.properties.level === "province" && f.properties.name)
    .map(f => ({ short: normProv(f.properties.name), adcode: f.properties.adcode }));

  const MUNI = ["北京", "天津", "上海", "重庆", "香港", "澳门"];
  const bound = {};
  const muni = [];
  const report = [];
  let totalPts = 0;

  for (const { short, adcode } of provs) {
    const url = `https://geo.datav.aliyun.com/areas_v3/bound/${adcode}_full.json`;
    let js;
    try { js = JSON.parse(await get(url)); }
    catch (e) { console.warn("抓取失败", short, adcode, e.message); continue; }
    const feats = (js.features || []).filter(f => f.properties && f.properties.name && f.geometry);
    const units = {};
    for (const f of feats) {
      const nm = normCity(f.properties.name);
      const g = f.geometry;
      const polys = g.type === "Polygon" ? [g.coordinates] : g.coordinates;
      const rings = [];
      for (const ringsArr of polys || []) for (const ring of ringsArr || []) {
        if (!ring || ring.length < 4) continue;
        const s = simplify(ring, TOL);
        if (s.length < 4) continue;
        const bb = ringBox(s);
        if (Math.hypot(bb[1] - bb[0], bb[3] - bb[2]) < MIN_RING) continue;
        rings.push(s);
        totalPts += s.length;
      }
      if (rings.length) units[nm] = rings;
    }
    if (!Object.keys(units).length) { console.warn("空结果", short, adcode); continue; }
    bound[short] = units;
    if (MUNI.includes(short)) muni.push(short);
    report.push(`${short}(${adcode}) ${Object.keys(units).length}`);
  }

  const payload = JSON.stringify({ prov: bound, muni });
  fs.writeFileSync(path.join(ROOT, "assets/city_bounds.json"), payload);
  fs.writeFileSync(path.join(ROOT, "js/city_bounds.js"), "window.CITY_BOUNDS=" + payload + ";\n");
  console.log(report.join(" | "));
  console.log("单位数", Object.keys(bound).length, "县级单位合计", report.reduce((a, s) => a + (+s.split(" ").pop()), 0), "顶点", totalPts, "字节", payload.length);
})();
