/* ------------------------------------------------------------------
 * Supply War Room · 供应链战情室 —— B300 整机供应链沙盘
 * © 2026 H-N（GitHub: 134685）· 保留所有权利
 * 作品集展示仓库，仅供查看与学习；再分发、商用需作者书面许可（见 LICENSE）。
 * 仓库指纹：SWR-134685-HN-20261211-a7f3
 * 若在其他仓库/作品里看到本指纹或上述署名，说明内容源自本仓库。
 * ------------------------------------------------------------------ */
/* ai.js —— 第 5 步「AI 两端」（D-11；r44 口语化增强 + 可选大模型混合路由）
 * 两层架构：
 *  1) 本地规则层（默认，离线双击可用）：口语词库 / 模糊数量 / 口语时间 / 认证 / 权重解析、
 *     供应商简称与多家对比、指代消解与多轮追问、听不懂时给澄清快捷选项；
 *     所有数字来自 core.js 同一套计算结果，回复前做数字校验，出现事实包之外的数字即降级。
 *  2) 可选大模型层（localStorage.board_ai_cfg 配了 OpenAI 兼容接口才启用）：
 *     需求字段仍以本地解析为准（数字权威，模型只在本地没听懂时兜底抽取）；
 *     问答/解释把“事实包”发给模型组织成更口语的表达，返回数字必须能在事实包里找到，
 *     否则判幻觉并回落规则版；网络 / CORS / 超时 / 校验失败都自动回落，不影响离线演示。
 * 安全边界：AI 不写业务数据、不自动改控件；需求只生成待确认回执，点“回填”才写入。
 */
window.BOARD_AI = (function () {
  "use strict";
  const C = window.BOARD_CORE;
  const B = window.BOARD;

  const n0 = v => (v == null ? "—" : Number(v).toLocaleString("zh-CN", { maximumFractionDigits: 0 }));
  const pct = v => (v == null ? "—" : (v * 100).toFixed(0) + "%");
  const pct1 = v => (v == null ? "—" : (v * 100).toFixed(1) + "%");
  const trim = (s, n) => (s && s.length > n ? s.slice(0, n) + "…" : s || "");

  // ---------- 物料别名（口语/简称；长别名优先） ----------
  // D-06-r45：键为 r45 重排后的物料编号（与左侧栏顺序一致），别名按物料身份挂载
  const ALIAS = {
    M01: ["B300", "GPU", "加速卡", "计算卡", "显卡", "GPU卡", "整机加速卡"],
    M02: ["HBM", "HBM3e", "显存", "高带宽内存", "HBM3E"],
    M03: ["计算板", "HDI", "26层", "PCB", "电路板", "PCB板", "主板", "26层板"],
    M04: ["UQD", "快接头", "快接", "快插", "接头", "UQD接头"],
    M05: ["冷板", "液冷冷板", "水冷板", "散热板", "液冷板"],
    M06: ["背板连接器", "背板", "连接器", "接插件"],
    M07: ["MLCC", "陶瓷电容", "电容", "贴片电容", "阻容", "多层陶瓷电容"],
    M08: ["光模块", "800G", "光收发", "光收发模块", "800G模块"],
    M09: ["SSD", "NVMe", "固态", "存储盘", "硬盘", "固态硬盘"],
    M10: ["电源", "CRPS", "电源模块", "供电模块", "电源模组"],
    M11: ["钣金", "机箱", "结构件", "机柜", "钣金件"]
  };
  function findMaterial(text) {
    const t = (text || "").toUpperCase();
    let best = null;
    Object.keys(C.MAT).forEach(id => {
      const m = C.MAT[id];
      const names = [m.name, id].concat(ALIAS[id] || []);   // 物料编号本身也可直接问（D-06-r45）
      names.forEach(nm => {
        if (!nm) return;
        const up = String(nm).toUpperCase();
        if (t.indexOf(up) >= 0) {
          const score = up.length * 2 + (nm === m.name ? 1 : 0);
          if (!best || score > best.score) best = { id, name: m.name, hit: nm, score };
        }
      });
    });
    return best;
  }
  // 供应商简称/全称/编号匹配（返回全部命中，长名优先）
  function findSuppliers(text) {
    const up = String(text || "").toUpperCase();
    const out = [], seen = {};
    (B.suppliers || []).forEach(s => {
      [s.name, s.short_name, s.supplier_id].forEach(nm => {
        if (!nm) return;
        const u = String(nm).toUpperCase();
        if (up.indexOf(u) >= 0 && !seen[s.supplier_id]) {
          seen[s.supplier_id] = 1;
          out.push({ id: s.supplier_id, name: s.name, short: s.short_name, score: u.length * 2 + (nm === s.name ? 1 : 0) });
        }
      });
    });
    return out.sort((a, b) => b.score - a.score);
  }

  // ---------- 文本 → 数值 ----------
  // 中文数字（口语需求："五千套""二十天""三十万只"）——r48
  const CN_DIGIT = { 零: 0, 〇: 0, 一: 1, 壹: 1, 二: 2, 两: 2, 贰: 2, 三: 3, 叁: 3, 四: 4, 肆: 4, 五: 5, 伍: 5, 六: 6, 陆: 6, 七: 7, 柒: 7, 八: 8, 捌: 8, 九: 9, 玖: 9 };
  const CN_UNIT = { 十: 10, 拾: 10, 百: 100, 佰: 100, 千: 1000, 仟: 1000 };
  function cnSection(s) {
    let total = 0, num = 0, lastUnit = 0;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (CN_DIGIT[ch] != null) { num = CN_DIGIT[ch]; continue; }
      const u = CN_UNIT[ch];
      if (u) { total += (num || 1) * u; lastUnit = u; num = 0; continue; }
      return NaN;
    }
    if (num && lastUnit >= 100) return total + num * (lastUnit / 10);   // "一百五"=150、"一千二"=1200
    return total + num;
  }
  function cn2num(s0) {
    const s = String(s0 || "");
    if (!s) return NaN;
    const yi = s.indexOf("亿");
    if (yi >= 0) {
      const a = cnSection(s.slice(0, yi));
      const b = cn2num(s.slice(yi + 1));
      return isFinite(a) ? a * 1e8 + (isFinite(b) ? b : 0) : NaN;
    }
    const wan = s.indexOf("万");
    if (wan >= 0) {
      const a = cnSection(s.slice(0, wan));
      const tail = s.slice(wan + 1);
      let b = tail ? cn2num(tail) : 0;
      if (tail.length === 1 && CN_DIGIT[tail] != null) b = CN_DIGIT[tail] * 1000;   // "一万二"=12000
      return isFinite(a) ? a * 1e4 + (isFinite(b) ? b : 0) : NaN;
    }
    return cnSection(s);
  }
  // 只替换"中文数字＋计量单位"的组合，避免把"一下/一定/万一"这类词当成数字
  const CN_NUM = "[零〇一壹二两贰三叁四肆五伍六陆七柒八捌九玖十拾百佰千仟万]+";
  const CN_NUM_UNIT = new RegExp("(" + CN_NUM + ")\\s*(只|片|件|个|台|套|pcs|天|日|周|礼拜|个月)", "g");
  function cnNumbers(t0) {
    return String(t0 || "").replace(CN_NUM_UNIT, (all, seg, unit) => {
      const v = cn2num(seg);
      return isFinite(v) && v > 0 ? String(v) + unit : all;
    });
  }
  const CN_WEEK = { "一": 7, "两": 14, "二": 14, "三": 21, "四": 28, "1": 7, "2": 14, "3": 21, "4": 28 };
  const VAGUE_QTY_RE = /(一批|一些|不少|很多|大量|好多|若干|大概|大约|差不多|多点|来点|点货|备货|囤货|多备|多拿|多订|多囤|些货|批货|点量)/;
  function parseQty(t, mat) {
    const hits = [];
    // upText 的计量单位换算到物料本身的计量单位（例如 MLCC 的台账单位是"千只"，用户说"3000 只"要 ÷1000）
    const matUnit = String(mat.unit || "");
    const unitOut = matUnit.indexOf("千") >= 0 ? 1e3 : matUnit.indexOf("万") >= 0 ? 1e4 : 1;
    const perServer = Number(mat.qty_per_server) > 0 ? Number(mat.qty_per_server) : 1;
    const re = /(\d[\d,]*(?:\.\d+)?)\s*(万|千|[kK])?\s*(只|片|件|个|台|套|pcs)?/g;
    let m;
    while ((m = re.exec(t)) !== null) {
      const raw = parseFloat(String(m[1]).replace(/,/g, ""));
      if (!isFinite(raw)) continue;
      const tail = t.slice(m.index + m[0].length, m.index + m[0].length + 2);
      if (/^(天|日|周|月|%|倍)/.test(tail)) continue;              // 时长/百分比不是需求量
      const unitWord = m[3] || "";
      const pieceUnit = !!unitWord;
      const isSet = /^(台|套)$/.test(unitWord);                    // 整机台数/套数：要按单机用量折算成台账单位
      const mult = m[2] === "万" ? 1e4 : (m[2] === "千" || /[kK]/.test(m[2] || "")) ? 1e3 : 1;
      const before = t.slice(Math.max(0, m.index - 8), m.index);
      const ctxHit = /(需求|需要|要|订|采购|拿|提到|加到|备|囤)/.test(before);
      const pieces = raw * mult;                                    // 换算成"个/只"
      let v, note = null;
      if (isSet) {
        v = pieces * perServer / unitOut;                           // "5000 套" × 单机用量 ÷ 台账换算
        if (perServer !== 1) note = `按 1 台 = ${perServer} 件（单机用量）折算成台账单位「${matUnit}」`;
      } else if (pieceUnit || mult !== 1) {
        v = pieces / unitOut;                                       // "30 万只" → 台账单位
      } else {
        v = raw;                                                     // 没写单位就当成台账单位
      }
      hits.push({ v, explicitUnit: pieceUnit || mult !== 1, ctxHit, note });
    }
    if (!hits.length) return null;
    const scored = hits.map(h => ({ ...h, s: (h.explicitUnit ? 2 : 0) + (h.ctxHit ? 2 : 0) + (h.v >= 10 ? 1 : 0) }));
    scored.sort((a, b) => b.s - a.s || b.v - a.v);
    const q = Math.round(scored[0].v);
    const cap = Math.round(mat.annual_demand * 2);
    const unitNote = scored[0].note;
    if (q > cap) return { qty: cap, warn: `需求量折算后 ${n0(q)} ${matUnit} 超过年需求两倍，按 ${n0(cap)} 上限处理` + (unitNote ? `（${unitNote}）` : "") };
    if (q < 1) return null;
    return { qty: q, warn: unitNote };
  }
  function parseDays(t0) {
    const t = cnNumbers(t0);
    let m = t.match(/(\d+(?:\.\d+)?)\s*(?:天|日)/);
    if (m) return { days: Math.max(1, Math.round(parseFloat(m[1]))), note: null };
    m = t.match(/(一|两|二|三|四|1|2|3|4)\s*(?:周|礼拜)/);
    if (m) return { days: CN_WEEK[m[1]], note: null };
    if (/(一个半月|1\.5个月)/.test(t)) return { days: 45, note: "“一个半月”按 45 天窗口理解" };
    if (/(半个月|半月|15天)/.test(t)) return { days: 15, note: null };
    if (/(一个月|1个月|30天|一月)(?![用需量])/.test(t)) return { days: 30, note: null };
    if (/(下个月|下月)/.test(t)) return { days: 30, note: "“下个月”按 30 天窗口理解" };
    if (/(这周|本周|这礼拜)/.test(t)) return { days: 7, note: "“这周”按 7 天窗口理解" };
    if (/(下周|下礼拜|下个礼拜)/.test(t)) return { days: 14, note: "“下周”按 14 天窗口理解" };
    if (/(月底前|月末前|月底之前)/.test(t)) {
      const now = new Date();
      const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());   // 按日期差，避免时分秒导致少算 1 天
      const end = new Date(now.getFullYear(), now.getMonth() + 1, 0);
      const d = Math.max(1, Math.round((end.getTime() - today.getTime()) / 86400000));
      return { days: d, note: `“月底前”按今天到本月底 ${d} 天理解` };
    }
    if (/(尽快|越快越好|急着|急用|紧急|马上|立刻|赶工|加急|优先到货|早点到|急单)/.test(t)) {
      return { days: 7, note: "“尽快/加急”按 7 天紧急窗口理解，可在控件里改" };
    }
    return null;
  }
  function parseCert(t) {
    return /(仅|只)(?:要|用|接受|认|限)?\s*已?认证|必须(?:是)?已?认证|已认证(?:的)?(?:才|才行|优先)|只要认证|认证过|正规(?:厂家|厂商|供应商|渠道)?|正品|原厂|有资质|资质齐全|合格供应商|白名单|过审|认证供应商|大厂(?:供货)?/.test(t);
  }
  const KW = {
    // “到货/尽快/加急”这类是时间约束（已由 parseDays 处理），不算“更看重交付”的权重表达，故不计入 D（r48）
    D: ["交付", "准时", "交期", "断供", "保供", "不断", "别断", "不能断", "供货稳定", "稳供"],
    Q: ["质量", "品质", "不良", "次品", "事故", "可靠", "稳定", "靠谱", "良品", "一致性", "不出问题", "质检", "缺陷"],
    C: ["成本", "价格", "便宜", "降本", "省钱", "低价", "tco", "贵", "划算", "性价比", "预算", "砍价", "报价", "溢价", "价高"],
    S: ["服务", "响应", "售后", "配合", "沟通", "态度", "技术支持", "账期"]
  };
  const PRIOR_WORDS = "优先|首要|第一|为主|重点|更看重|看重|在乎|讲究|倾向|偏向|多考虑";
  function parseWeights(t) {
    const hits = { D: 0, Q: 0, C: 0, S: 0 };
    Object.keys(KW).forEach(k => {
      KW[k].forEach(w => {
        if (t.toLowerCase().indexOf(w.toLowerCase()) >= 0) hits[k]++;
      });
      const prior = new RegExp("(" + PRIOR_WORDS + ")[^，。；]{0,6}" + KW[k][0] + "|" + KW[k][0] + "[^，。；]{0,6}(" + PRIOR_WORDS + ")");
      if (prior.test(t)) hits[k] += 2;
    });
    const total = hits.D + hits.Q + hits.C + hits.S;
    if (!total) return null;
    const raw = {};
    ["D", "Q", "C", "S"].forEach(k => raw[k] = 0.25 + 0.15 * Math.min(hits[k], 3));
    const sum = raw.D + raw.Q + raw.C + raw.S;
    const w = {};
    ["D", "Q", "C", "S"].forEach(k => w[k] = Math.round(raw[k] / sum * 20) / 20);   // 取 0.05 台阶
    const wsum = w.D + w.Q + w.C + w.S;
    ["D", "Q", "C", "S"].forEach(k => w[k] = w[k] / wsum);
    return { w, hits };
  }
  function labelOf(w) {
    const sc = B.sc.scenarios || {};
    let best = null;
    Object.keys(sc).forEach(k => {
      const d = Math.abs(sc[k].D - w.D) + Math.abs(sc[k].Q - w.Q) + Math.abs(sc[k].C - w.C) + Math.abs(sc[k].S - w.S);
      if (!best || d < best.d) best = { k, d };
    });
    return best && best.d < 0.06 ? best.k : "AI 理解";
  }
  function echoOf(p) {
    const mat = C.MAT[p.mid];
    return `需求 ${n0(p.qty)} ${mat.unit} · 到货 ≤ ${p.days} 天 · ${p.cert ? "仅已认证" : "认证不限"} · 权重 交付 ${pct(p.w.D)} / 质量 ${pct(p.w.Q)} / 成本 ${pct(p.w.C)} / 服务 ${pct(p.w.S)}`;
  }

  // 去掉物料/供应商编号里的数字（M07、SUP03），避免“M07 怎么样”把 07 当成需求量
  function cleanText(t) {
    return String(t || "").replace(/M\d{2}/gi, " ").replace(/SUP\d+/gi, " ");
  }

  // ---------- 理解端 ----------
  function parseRequirement(text, mid) {
    const t0 = String(text || "").replace(/\s+/g, " ").trim();
    if (!C.MAT[mid]) return { ok: false, msg: "当前没有选中物料" };
    if (!t0) return { ok: false, msg: "先用一句话说清需求，例如“下月 MLCC 要 30 万只、45 天内到、只看已认证、交付优先”" };
    const t = cnNumbers(cleanText(t0));
    const warn = [];
    const other = findMaterial(t0);
    const useMid = other ? other.id : mid;
    const mat = C.MAT[useMid];
    if (other && other.id !== mid) warn.push(`你提到了「${other.name}」，我按「${other.name}」理解（换看其他物料请点左侧清单）`);
    const q0 = parseQty(t, mat);
    const qtyFound = !!q0;
    if (!q0) warn.push("没听出需求量，先沿用当前数值");
    if (q0 && q0.warn) warn.push(q0.warn);
    const dd = parseDays(t);
    if (!dd) warn.push("没听出到货窗口，先沿用当前数值");
    if (dd && dd.note) warn.push(dd.note);
    const cert = parseCert(t);
    const ww = parseWeights(t);
    if (!ww) warn.push("没听出权重偏好，按四维等权起步，你再拖滑块改");
    const base = { qty: Math.round(mat.annual_demand / 12), days: 45, cert: false, w: { D: .25, Q: .25, C: .25, S: .25 } };
    const qty = q0 ? q0.qty : base.qty;
    const days = dd ? dd.days : base.days;
    const w = ww ? ww.w : base.w;
    const p = {
      ok: true,
      mid: useMid,
      qty,
      days,
      cert,
      w,
      label: labelOf(w),
      echo: "",
      warnings: warn,
      qtyFound,
      vague: VAGUE_QTY_RE.test(t) && !q0,
      source: "rule"
    };
    p.echo = echoOf(p);
    return p;
  }

  // ---------- 解释端（规则） ----------
  const NUM = /[0-9][0-9,]*(?:\.[0-9]+)?/g;
  function numSetOf(x, out) {
    if (x == null) return out;
    if (typeof x === "number") { if (isFinite(x)) out.push(Math.abs(x)); return out; }
    if (Array.isArray(x)) { x.forEach(v => numSetOf(v, out)); return out; }
    if (typeof x === "object") { Object.keys(x).forEach(k => numSetOf(x[k], out)); return out; }
    return out;
  }
  function numbersOK(text, allowed) {
    // 名称/编号里自带的数字（800G、B300、HBM3e、26层、M07、SUP03 等）不是事实数字：
    // 先把已知物料/供应商名称、别名与编号从待校验文本中剔除，避免编号重排后名称含数字被误判幻觉（D-06-r45）
    let probe = String(text || "");
    const nameTokens = [];
    Object.keys(C.MAT).forEach(id => {
      nameTokens.push(C.MAT[id].name, id);
      (ALIAS[id] || []).forEach(a => nameTokens.push(a));
    });
    (B.suppliers || []).forEach(s => { [s.name, s.short_name, s.supplier_id].forEach(n => n && nameTokens.push(n)); });
    nameTokens.sort((a, b) => String(b).length - String(a).length).forEach(nm => {
      probe = probe.split(nm).join(" ");
    });
    probe = probe.replace(/M\d{2}/gi, " ").replace(/SUP\d+/gi, " ");
    const toks = probe.match(NUM) || [];
    for (let i = 0; i < toks.length; i++) {
      const v = parseFloat(toks[i].replace(/,/g, ""));
      if (!isFinite(v)) continue;
      const hit = allowed.some(a => Math.abs(a - v) <= 0.6 || Math.abs(a * 100 - v) <= 0.6);
      if (!hit) return false;
    }
    return true;
  }

  function buildRule(mid, req, ev, ctx) {
    const dm = (ctx && ctx.dm) || (C.DER.materials && C.DER.materials[mid]) || {};
    const spread = ctx && ctx.spread;
    const a = (ev.allocation && ev.allocation.allocations) || [];
    const gap = (ev.allocation && ev.allocation.gap) || 0;
    const rank = ev.ranking || [];
    const exc = ev.excluded || [];
    let j, b, c;
    if (!a.length) {
      const m = C.MAT[mid];
      j = `按 ${n0(req.qty)} ${m.unit} / ${req.days} 天到货 / ${req.cert ? "仅已认证" : "认证不限"}，没有供应商同时过硬约束，份额缺口 100%`;
      b = `淘汰 ${exc.length} 家${exc.length ? "：" + exc.slice(0, 2).map(e => `${e.name}（${trim(e.reason, 22)}）`).join("、") : ""}${rank[0] ? `；放宽门槛后首选 ${rank[0].name}（基准第 ${rank[0].base_rank}）` : ""}`;
      c = "要么放宽到货窗口/认证，要么谈 MOQ、开新源；否则就是等料停线";
    } else {
      const a0 = a[0];
      j = a.length > 1
        ? `${a0.name} 主供 ${pct(a0.share)}，${a.slice(1).map(x => `${x.name} ${pct(x.share)}`).join("、")}${gap > 0.001 ? `，仍有 ${pct(gap)} 缺口` : "，可覆盖需求"}`
        : `${a0.name} 独家承接 ${pct(a0.share)}${gap > 0.001 ? `，缺口 ${pct(gap)}` : "，恰好覆盖需求"}`;
      const flip = rank[0] && rank[0].delta > 0 ? `${rank[0].name} 由基准第 ${rank[0].base_rank} 升到第 ${rank[0].scen_rank}` : "";
      b = `通过硬约束 ${rank.length} 家、淘汰 ${exc.length} 家${flip ? `；${flip}` : ""}`;
      c = `库存覆盖 ${dm.coverage_days == null ? "—" : dm.coverage_days} 天${spread != null ? `、活跃 TCO 极差 ${pct(spread)}` : ""}${a0.share >= 0.6 ? "、单一来源占比偏高" : ""}`;
    }
    const text = [j, b, c].filter(Boolean).join("\n\n");
    const allowed = numSetOf([
      req.qty, req.days, rank.length, exc.length, dm.coverage_days,
      gap * 100, (spread || 0) * 100, a.map(x => x.share * 100),
      rank.map(r => [r.base_rank, r.scen_rank, r.base_score, r.scen_score]),
      exc.map(e => e.reason)
    ], []);
    if (!numbersOK(text, allowed)) {
      const safe = [a.length ? a[0].name + " 主供 " + pct(a[0].share) : "无合格供应商，缺口 " + pct(gap),
        `通过硬约束 ${rank.length} 家、淘汰 ${exc.length} 家`, trim(c, 34)].filter(Boolean).join("\n\n");
      return { text: safe, segments: safe.split("\n"), source: "rule", fallback: true };
    }
    return { text, segments: [j, b, c], source: "rule", fallback: false };
  }

  // ---------- 可选：大模型增强（默认关闭；配了 cfg 才尝试） ----------
  function cfg() {
    try {
      const s = localStorage.getItem("board_ai_cfg");
      const o = s ? JSON.parse(s) : null;
      if (!o || !o.endpoint || !o.key) return null;
      return { endpoint: o.endpoint, model: o.model || "", key: o.key, enabled: o.enabled !== false };
    } catch (e) { return null; }
  }
  function saveCfg(o) {
    localStorage.setItem("board_ai_cfg", JSON.stringify({
      endpoint: String(o.endpoint || "").trim(),
      model: String(o.model || "").trim(),
      key: String(o.key || "").trim(),
      enabled: !!o.enabled
    }));
  }
  function clearCfg() { try { localStorage.removeItem("board_ai_cfg"); } catch (e) {} }
  function normalizeEndpoint(u) {
    let s = String(u || "").trim();
    if (!s) return s;
    if (/\/chat\/completions\/?$/.test(s)) return s;
    if (/\/v1\/?$/.test(s)) return s.replace(/\/$/, "") + "/chat/completions";
    if (/\/$/.test(s)) return s + "chat/completions";
    return s + "/v1/chat/completions";
  }
  function callModel(messages, opts) {
    const conf = cfg();
    if (!conf || !conf.enabled) return Promise.reject(new Error("未启用大模型"));
    const endpoint = normalizeEndpoint(conf.endpoint);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), (opts && opts.timeout) || 12000);
    const body = Object.assign({
      model: conf.model || "",
      messages,
      temperature: (opts && opts.temperature != null) ? opts.temperature : 0.2
    }, opts && opts.extra ? opts.extra : {});
    return fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + conf.key },
      body: JSON.stringify(body),
      signal: ctl.signal
    }).then(async r => {
      const txt = await r.text();
      if (!r.ok) throw new Error("HTTP " + r.status + " " + String(txt).slice(0, 160));
      let j;
      try { j = JSON.parse(txt); } catch (e) { throw new Error("接口返回不是 JSON"); }
      const c = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
      if (!c) throw new Error("返回缺少 choices[0].message.content");
      return String(c);
    }).finally(() => clearTimeout(timer));
  }
  function testCfg() {
    const conf = cfg();
    if (!conf) return Promise.resolve({ ok: false, msg: "还没有保存配置" });
    return callModel([{ role: "user", content: "ping" }], { timeout: 10000, temperature: 0, extra: { max_tokens: 5 } })
      .then(c => ({ ok: true, msg: "连接成功，模型返回：" + String(c).replace(/\s+/g, " ").slice(0, 40) }))
      .catch(e => ({ ok: false, msg: "连接失败：" + String(e && e.message || e) + "（若为 CORS/跨域错误，说明浏览器直连被拦，可改用支持 CORS 的网关）" }));
  }
  // 旧版解释端的模型调用（保留给 explainAsync）
  function askLLM(mid, req, ev, rule) {
    const conf = cfg();
    if (!conf || !conf.enabled) return Promise.resolve(null);
    const facts = {
      material: C.MAT[mid].name,
      qty: req.qty, unit: C.MAT[mid].unit, arrival_days: req.days, cert_only: !!req.cert,
      weights: req.w,
      通过硬约束: (ev.ranking || []).map(r => ({ 供应商: r.name, 评级: r.grade, 分数: r.scen_score, 名次: r.scen_rank })),
      建议份额: (ev.allocation.allocations || []).map(a => ({ 供应商: a.name, 占比: a.share })),
      缺口: ev.allocation.gap,
      被淘汰: (ev.excluded || []).slice(0, 4).map(e => ({ 供应商: e.name, 原因: e.reason }))
    };
    const sys = "你是供应链采购评审的解读助手，只能解释既有计算结果，不得给出新数字、不得改排序。输出严格 JSON：{\"judgment\":\"\",\"basis\":\"\",\"cost\":\"\"}，" +
      "三个字段合计不超过 150 个汉字；每个字段写自然的口语短句，**不要加【】小标题、不要写“综合判断/关键依据/代价”这类标签**。";
    return callModel([{ role: "system", content: sys }, { role: "user", content: JSON.stringify(facts) }], { timeout: 8000 })
      .then(content => {
        const o = JSON.parse(String(content).replace(/```json|```/g, "").trim());
        if (!o || !o.judgment || !o.basis || !o.cost) return null;
        const text = [o.judgment, o.basis, o.cost].map(s => String(s).replace(/^【[^】]*】/, "").trim()).join("\n\n");
        const allowed = numSetOf([req.qty, req.days, (ev.ranking || []).length, (ev.excluded || []).length, (ev.allocation.allocations || []).map(a => a.share * 100)], []);
        if (!numbersOK(text, allowed)) return { bad: true };
        return { text, segments: [o.judgment, o.basis, o.cost], source: "llm" };
      }).catch(() => null);
  }
  // 本地没听懂需求时，让模型从口语里抽结构化字段；仍走看板口径校验
  function llmExtract(text, ctx) {
    const conf = cfg();
    if (!conf || !conf.enabled) return Promise.resolve(null);
    const matList = Object.keys(C.MAT).map(id => `${id}=${C.MAT[id].name}（单位 ${C.MAT[id].unit}）`).join("，");
    const sys = "你是采购需求解析器。从用户口语中抽取需求，只输出 JSON，不要解释：" +
      "{\"mid\":\"物料id\",\"qty\":数字,\"days\":数字,\"cert\":布尔,\"w\":{\"D\":0-1,\"Q\":0-1,\"C\":0-1,\"S\":0-1},\"note\":\"\"}。" +
      "规则：mid 必须取自给定清单；qty 必须换算成该物料的台账单位（单位含“千”时，30 万只=300 千只；含“万”时同理）；" +
      "days 为到货天数（尽快/加急=7，这周=7，下周=14，月底前=今天到本月底天数，下个月=30）；cert 表示是否只要已认证/正规/有资质供应商；" +
      "w 为交付D/质量Q/成本C/服务S 权重，四项和为 1，口语里“优先/看重/更在意”的维度给更高权重；无法确定的字段给 null。\n物料清单：" + matList;
    return callModel([{ role: "system", content: sys }].concat(hist.slice(-4)).concat([{ role: "user", content: text }]), { timeout: 12000, temperature: 0 })
      .then(content => {
        let o;
        try { o = JSON.parse(String(content).replace(/```json|```/g, "").trim()); } catch (e) { return null; }
        if (!o || !o.mid || !C.MAT[o.mid]) return null;
        const mat = C.MAT[o.mid];
        let qty = Number(o.qty);
        if (!isFinite(qty) || qty <= 0) return null;
        const unitOut = mat.unit.indexOf("千") >= 0 ? 1e3 : mat.unit.indexOf("万") >= 0 ? 1e4 : 1;
        if (qty > mat.annual_demand * 2 && qty / unitOut <= mat.annual_demand * 2) qty = qty / unitOut;  // 模型若按“只”输出则换算
        qty = Math.round(Math.min(qty, mat.annual_demand * 2));
        let days = Math.round(Number(o.days) || 45);
        days = Math.max(1, Math.min(365, days));
        const cert = !!o.cert;
        const rawW = (o.w && typeof o.w === "object") ? o.w : {};
        const ww = { D: +rawW.D || .25, Q: +rawW.Q || .25, C: +rawW.C || .25, S: +rawW.S || .25 };
        const sum = ww.D + ww.Q + ww.C + ww.S;
        if (sum <= 0) { ww.D = ww.Q = ww.C = ww.S = .25; }
        else ["D", "Q", "C", "S"].forEach(k => ww[k] = ww[k] / sum);
        const p = { ok: true, mid: o.mid, qty, days, cert, w: ww, label: labelOf(ww), echo: "", warnings: ["由大模型解析，已按看板口径校验，回填前可改"], qtyFound: true, vague: false, source: "llm" };
        p.echo = echoOf(p);
        return p;
      }).catch(() => null);
  }
  // 问答事实包：模型只能用这里的数字
  function buildFacts(mid, ctx, supId) {
    const f = { today: new Date().toISOString().slice(0, 10) };
    try {
      if (mid && C.MAT[mid]) {
        const mat = C.MAT[mid];
        f.material = {
          id: mid, name: mat.name, unit: mat.unit, annual_demand: mat.annual_demand,
          monthly_demand: Math.round(mat.annual_demand / 12),
          pieces_per_ledger_unit: mat.unit.indexOf("千") >= 0 ? 1000 : mat.unit.indexOf("万") >= 0 ? 10000 : 1
        };
        const req = ctx && ctx.req && ctx.req.mid === mid ? ctx.req : baselineReq(mid);
        f.requirement = { qty: req.qty, days: req.days, cert_only: !!req.cert, weights: req.w, label: req.label };
        const ev = C.evaluateRequirement(mid, req.w, req.qty, req.days, req.cert, req.label || "基准");
        f.evaluation = { ranking: ev.ranking, allocation: ev.allocation.allocations, gap: ev.allocation.gap, excluded: ev.excluded };
        const live = C.recompute(state_cm()).byMat[mid] || [];
        f.active_suppliers = live.filter(x => x.rel.is_active).map(x => ({
          supplier: x.sup.name, short: x.sup.short_name, province: x.sup.province, city: x.sup.city,
          share: x.rel.allocated_share, tco: Math.round(x.tco.tco), otif: x.metrics.otif,
          defect_rate: x.metrics.defect_rate, risk_value: x.d.risk.value, risk_label: x.d.risk.label,
          lead_weeks: x.rel.promised_lead_weeks, moq: x.rel.moq
        }));
        f.derived_material = C.DER.materials[mid] || null;
        // 逐家风险值写成一句话：模型最容易照搬，避免它把“两家都是 9”扩成“三家都是 9”（r52）
        f.risk_line = f.active_suppliers.length
          ? "逐家风险值（照原样逐家说，不要概括）：" + f.active_suppliers.map(s => `${s.supplier} ${s.risk_value}（${s.risk_label}）`).join("；")
          : "本物料当前没有活跃供应商";
      }
      // 最高级问题的权威排序：覆盖天数从短到长、HHI 从高到低，模型直接引用顺序即可（r48b）
      const covRows = Object.keys(C.MAT)
        .map(id => ({ id, name: C.MAT[id].name, v: C.DER.materials[id] && C.DER.materials[id].coverage_days }))
        .filter(x => typeof x.v === "number").sort((a, b) => a.v - b.v);
      const hhiRows = Object.keys(C.MAT)
        .map(id => ({ id, name: C.MAT[id].name, v: C.DER.materials[id] && C.DER.materials[id].hhi }))
        .filter(x => typeof x.v === "number").sort((a, b) => b.v - a.v);
      f.derived_insights = {
        note: "coverage_rank 覆盖天数从短到长；hhi_rank 集中度从高到低。要讲“最短/最高/最集中”请直接按这里的顺序说，不要自己再比较。",
        coverage_rank: covRows.map(x => `${x.name} ${x.v} 天`),
        hhi_rank: hhiRows.map(x => `${x.name} ${x.v}`)
      };
      // 全部 11 个物料的横向概览：支持“哪个物料风险最高/哪个最贵”这类跨物料问题（r48）
      f.materials_overview = Object.keys(C.MAT).map(id => {
        const m = C.MAT[id], d = C.DER.materials[id] || {};
        return {
          id, name: m.name, unit: m.unit, hhi: d.hhi, hhi_label: d.hhi_label,
          n_active: d.n_active, coverage_days: d.coverage_days, annual_spend_cny: d.annual_spend_cny
        };
      });
      f.geo_top = C.DER.province_spend_share || {};
      f.total_annual_spend_cny = C.DER.total_annual_spend_cny;
      if (supId && C.SUP[supId]) {
        f.supplier = { profile: C.SUP[supId] };
        const live = C.recompute(state_cm()).byMat || {};
        f.supplier_relations = [];
        Object.keys(live).forEach(m2 => live[m2].forEach(x => {
          if (x.sup.supplier_id === supId) {
            f.supplier_relations.push({
              material: m2, name: C.MAT[m2] ? C.MAT[m2].name : m2, active: x.rel.is_active,
              share: x.rel.allocated_share, tco: Math.round(x.tco.tco), otif: x.metrics.otif,
              defect_rate: x.metrics.defect_rate, risk_value: x.d.risk.value, risk_label: x.d.risk.label
            });
          }
        }));
      }
    } catch (e) { f._error = String(e && e.message || e); }
    return f;
  }
  // 多轮记忆：8 轮（16 条），且回答里的数字脱敏成 ▪——旧数字不进本轮校验，避免上一题的数字被当成本题依据（r48）
  // r52：从 4 轮扩到 8 轮；发送侧按“字符预算”截，跨物料的历史只加标注、不丢弃（丢弃会让“我最开始问的什么”这类回溯题失去依据）
  const hist = [];
  const HIST_MAX = 16;        // 16 条 = 8 轮
  const HIST_CHARS = 4600;    // 发送时的字符预算：16 条 × 最长 260 字 ≈ 4160，正常问答可完整保留 8 轮
  const HIST_KEY = "board_ai_hist";
  function loadHist() {
    try {
      const a = JSON.parse(localStorage.getItem(HIST_KEY) || "[]");
      if (Array.isArray(a)) a.slice(-HIST_MAX).forEach(x => {
        if (x && x.role && typeof x.content === "string") hist.push({ role: x.role, content: x.content, mid: x.mid || null });
      });
    } catch (e) { /* 记忆读不出来不影响回答 */ }
  }
  function saveHist() {
    try { localStorage.setItem(HIST_KEY, JSON.stringify(hist.slice(-HIST_MAX))); } catch (e) { /* 隐私模式写不进去就只留内存 */ }
  }
  function pushHist(user, answer, mid) {
    hist.push({ role: "user", content: String(user || "").slice(0, 200), mid: mid || null });
    hist.push({ role: "assistant", content: String(answer || "").replace(/[0-9][0-9,]*(?:\.[0-9]+)?/g, "▪").slice(0, 260), mid: mid || null });
    while (hist.length > HIST_MAX) hist.shift();
    saveHist();
  }
  // 发给模型的历史：每条带轮次号（第N轮问/答）和物料标注，顺序不会乱；跨物料的不丢，只标注
  function pickHist(curMid) {
    const tagged = [];
    let turn = 0;
    hist.forEach(h => {
      if (h.role === "user") turn++;
      tagged.push({ h, turn });
    });
    const out = [];
    let used = 0;
    for (let i = tagged.length - 1; i >= 0; i--) {
      const h = tagged[i].h;
      const cross = !!(curMid && h.mid && h.mid !== curMid);
      const body = String(h.content || "").slice(0, 260);
      const line = `第${tagged[i].turn}轮${h.role === "user" ? "问" : "答"}${cross ? "·" + h.mid : ""}：${body}`;
      if (out.length >= 4 && used + line.length > HIST_CHARS) break;
      out.push({ role: h.role, content: line });
      used += line.length;
    }
    return out.reverse();
  }
  function clearHist() { hist.length = 0; saveHist(); }

  const PERSONA = "你是一位有 15 年经验的采购与供应链管理负责人，长期负责服务器整机的供应商开发、议价与保供；" +
    "说话理性、专业、结论先行，习惯把依据和代价一起讲清楚，不吹不喊。";
  const RULES = "硬约束（违反即视为错误）：" +
    "① 只能使用 user 消息里 JSON 事实中的数字和结论，**不得编造**，**不得做任何算术推导**（相乘、相加、折算、按比例放大概不写）；" +
    "② 事实里的中文说明（如淘汰原因 reason、备注）可以原样复述，里面的数字也算有出处；" +
    "③ 单位照事实给的来：份额/OTIF/不良率是小数，回答时换算成百分比；台账单位可能是“千只”，不要擅自换成“只”；" +
    "④ **事实不足以支撑回答时不要猜**，只输出一行：`【需要确认】` + 一到两个具体问题（这一行不得出现任何数字），等对方补充后再答；" +
    "⑤ 结合对话历史理解指代（它、这家、那个料），但历史里的数字一律不沿用，全部以本次事实 JSON 为准；**历史里的 ▪ 是脱敏占位符，不是数据，回答里绝对不能出现 ▪**，该用数字的地方必须用本轮事实里的具体数值重新表述；历史每条都带“第N轮问/答”和物料标注（如 `第2轮问·M04：`），带别的物料标注的只用来理解你在聊什么，不能把它的结论套到当前物料；" +
    "⑥ **不要套固定模板**：不要每次都用【综合判断】【关键依据】【代价】这类小标题分段。按问题本身决定篇幅——一两句能说清的，就直答一两句；需要摆依据或做取舍的，用 2–4 个自然段（段间空行）或几个要点，先说结论、再给依据和代价；总量控制在 200 字左右，别为了结构牺牲可读性；" +
    "⑦ **不要输出思考过程、自我更正或反问自己的话**（不要出现“等等”“更正”“？”之类的犹豫痕迹），想清楚再写最终结论；" +
    "⑧ 结论要给出取舍：说清换了/不换会使什么变好、什么变差，不替用户拍板；" +
    "⑨ 不要把事实 JSON 里的英文字段名（如 risk_value、coverage_days、hhi）直接写进回答，用中文说“风险值”“覆盖天数”“HHI”；" +
    "⑩ **最高级必须有据**：说“最短/最长/最高/唯一/第一”之前，先核对 facts.materials_overview 与 ranking；核不出来就别用最高级，改成具体数值描述；" +
    "⑪ **被问到对话历史**（“我最开始问的是什么”“刚才那个物料”“前面聊过几家”）时，按历史里的轮次号回答——“最开始”就是第 1 轮，哪怕它带的是别的物料标注；历史里没有就直说“这段对话里没问过”，不要猜；" +
    "⑫ 同一指标涉及多家供应商时，逐家念事实里的数值，**不要用“都是/全都/一致”做概括**，除非事实里确实每家相同；" +
    "⑬ 回答里不要写“第N轮问/答”这类标注，那是历史消息的格式标记，不是给用户看的内容。"

  function llmAnswer(text, facts) {
    const msgs = [{ role: "system", content: PERSONA + RULES }]
      .concat(pickHist(facts && facts.material ? facts.material.id : null))
      .concat([{
        role: "user",
        content: "本轮上下文：" + (facts && facts.material ? `物料 ${facts.material.id} ${facts.material.name}（台账单位 ${facts.material.unit}）` : "全国总览，未选中单个物料") +
          "\n我的问题：" + text +
          "\n事实 JSON（唯一数据来源）：" + JSON.stringify(facts)
      }]);
    return callModel(msgs, { timeout: 12000, temperature: 0.2 }).then(content => {
      // 追问协议：事实不够时只回一行【需要确认】，且这一行不允许出现数字（防止借追问编数）
      const askM = String(content).match(/^\s*【需要确认】\s*([\s\S]*)$/);
      if (askM) {
        const q = askM[1].replace(/\s+/g, " ").trim();
        if (q && !/[0-9]/.test(q)) return { ask: q, source: "llm" };
      }
      const allowed = numSetOf(facts, []);
      // 事实包里的中文说明（如淘汰原因 reason）本身就带数字，模型原样复述不算幻觉
      (function collect(x) {
        if (x == null) return;
        if (typeof x === "string") {
          (x.match(NUM) || []).forEach(s => {
            const v = parseFloat(String(s).replace(/,/g, ""));
            if (isFinite(v)) allowed.push(Math.abs(v));
          });
          return;
        }
        if (Array.isArray(x)) { x.forEach(collect); return; }
        if (typeof x === "object") { Object.keys(x).forEach(k => collect(x[k])); }
      })(facts);
      const masked = content.indexOf("▪") >= 0;   // 模型照抄了历史里的脱敏占位符，不能直接给用户看（r52）
      const stripped = String(content).replace(/^\s*第\s*\d+\s*轮[问答](?:[·・]\s*M\d+)?\s*[：:]\s*/, "").trim();  // 模型模仿历史标注，剥掉（r52）
      if (stripped) content = stripped;
      if (!masked && numbersOK(content, allowed)) return { text: content.trim(), source: "llm" };
      // 句子级过滤：只丢含越界数字（或脱敏占位符 ▪）的句子，尽量保住其余有出处的段落（D-06-r47/r52）
      const parts = String(content).split(/(?<=[。！？；\n])/);
      const kept = parts.filter(p => !String(p).trim() || (p.indexOf("▪") < 0 && numbersOK(p, allowed)));
      const joined = kept.join("").trim();
      if (joined.length >= 30 && numbersOK(joined, allowed)) return { text: joined, source: "llm", filtered: true };
      return { bad: true, content };
    }).catch(e => ({ error: String(e && e.message || e) }));
  }

  // ---------- 缓存 ----------
  const cache = new Map();
  const keyOf = (mid, req) => [mid, req.qty, req.days, req.cert ? 1 : 0,
    [req.w.D, req.w.Q, req.w.C, req.w.S].map(v => Number(v).toFixed(2)).join("-")].join("|");

  function explain(mid, req, ev, ctx) {
    const k = keyOf(mid, req);
    if (cache.has(k)) return cache.get(k);
    const r = buildRule(mid, req, ev, ctx);
    // 不再套【综合判断】【关键依据】【代价】模板：段落之间空一行，按内容自然成段（r48b）
    const seg = (r.segments || []).map(s => String(s || "").replace(/^【[^】]*】/, "").trim()).filter(Boolean);
    r.segments = seg;
    r.text = seg.join("\n\n");
    cache.set(k, r);
    return r;
  }
  // 异步：配了 Key 才尝试大模型，成功后替换缓存；失败保留规则版并标记 fallback=tried
  function explainAsync(mid, req, ev, ctx) {
    const rule = explain(mid, req, ev, ctx);
    if (!cfg() || !cfg().enabled) return Promise.resolve(rule);
    return askLLM(mid, req, ev, rule).then(res => {
      if (res && res.text) {
        const out = { text: res.text, segments: res.segments, source: "llm", fallback: false };
        cache.set(keyOf(mid, req), out);
        return out;
      }
      const fb = { text: rule.text, segments: rule.segments, source: "fallback", fallback: true, tried: true };
      cache.set(keyOf(mid, req), fb);
      return fb;
    });
  }

  // 预生成：打开页面后把 4 个情景 × 11 个物料的规则解读算好，点开即秒出
  let warmed = false;
  function warm() {
    if (warmed || !C || !B.sc.scenarios) return;
    warmed = true;
    const qtyOf = m => Math.round(m.annual_demand / 12);
    Object.keys(C.MAT).forEach(mid => {
      const m = C.MAT[mid];
      Object.keys(B.sc.scenarios).forEach(sk => {
        try {
          const req = { mid, label: sk, w: Object.assign({}, B.sc.scenarios[sk]), qty: qtyOf(m), days: 45, cert: false };
          const ev = C.evaluateRequirement(mid, req.w, req.qty, req.days, req.cert, sk);
          explain(mid, req, ev, { dm: C.DER.materials[mid] });
        } catch (e) { /* 预生成失败不影响使用 */ }
      });
    });
  }

  // ---------- 悬浮球对话（本地规则层） ----------
  const ASK = /(为什么|为啥|为何|怎么|怎样|如何|解读|解释|依据|理由|建议|怎么看|靠不靠|值不值|要不要|能不能|可以吗|行吗|啥情况|什么情况|怎么回事|分析|讲讲|说说|介绍|了解)/;
  const Q_ONLY = /(为什么|为啥|为何|怎么|怎样|如何|怎么样|咋样|咋办|怎么办|解读|解释|依据|理由|建议|怎么看|靠不靠谱|靠谱吗|值不值|要不要|能不能|可以吗|行吗|啥情况|什么情况|怎么回事|分析|讲讲|说说|介绍一下|了解一下|看看|多少|几家|谁|哪家|哪里|哪儿|哪个|有没有|是不是|吗|呢|？|\?)/;
  const TOPIC = {
    sup: /(份额|主供|供应商|谁供|哪家供|谁在供|供货方|独家|占比|货源|供货情况|谁能供|供什么|供哪些|供货)/,
    risk: /(风险|断供|停线|中断|断货|缺货|断料|台风|事故|出事|靠谱|稳不稳|稳吗|会不会断|延期|延迟|交期不稳|供应不稳|隐患|异常|断供风险)/,
    tco: /(tco|成本|价格|贵|便宜|划算|性价比|多少钱|报价|运费|省钱|降本|预算|溢价|贵不贵|价高|落地价)/,
    geo: /(省|地区|产地|哪里|哪儿|地图|分布|集中|靠近|发货地|地域|省份)/,
    quality: /(质量|品质|不良|次品|良品率|可靠性|一致性|质检|缺陷率|合格率)/
  };
  const DEMAND_VERB = /(要|需要|需求|采购|订|订购|备货|备点|囤|拿|搞|来一?批|加单|下单|买|提|安排|配货|给我配|帮我配|计划用|预计用|用量|多备|多订)/;
  const PRONOUN = /^(那|它|他|她|这|该|其|上面|刚才|之前|前面|还是|换成|改成|再来|继续)|[它他她]呢|这家|这个料|该料|上面那个/;

  // 多轮会话状态（模块内记忆；app 每次把当前上下文同步进来）
  const session = { mid: null, supId: null, req: null, lastApply: null };
  function syncSession(ctx) {
    if (!ctx) return;
    if (ctx.mid) session.mid = ctx.mid;
    if (ctx.supId) session.supId = ctx.supId;
    if (ctx.req && ctx.req.mid === session.mid) session.req = ctx.req;
  }
  const NATIONAL_ASK = /(哪个省|哪些省|全国|各省|省份|全国层面|地区分布|产地分布|哪个地区|哪些地区)/;
  function resolveContext(text, ctx) {
    const ex = findMaterial(text);
    const nationalAsk = NATIONAL_ASK.test(text);
    let mid;
    if (ex) mid = ex.id;                                  // 话里明确点了物料，优先
    else if (nationalAsk) mid = null;                     // 问全国/省份分布时不沿用当前物料
    else mid = (ctx && ctx.mid) || session.mid || null;   // 否则沿用当前上下文
    return { mid, explicit: !!ex, nationalAsk };
  }
  function baselineReq(mid) {
    const m = C.MAT[mid];
    const w = B.sc.qcds_weights || { Q: .25, C: .25, D: .25, S: .25 };
    return { mid, label: "基准", w: Object.assign({}, w), qty: Math.round(m.annual_demand / 12), days: 45, cert: false };
  }
  function explainCurrent(ctx) {
    if (!ctx || !ctx.mid) return null;
    const req = ctx.req && ctx.req.mid === ctx.mid ? ctx.req : baselineReq(ctx.mid);
    const ev = C.evaluateRequirement(ctx.mid, req.w, req.qty, req.days, req.cert, req.label || "基准");
    return explain(ctx.mid, req, ev, { dm: C.DER.materials[ctx.mid], spread: ctx.spread });
  }
  function fmtWeights(w) {
    return `交付 ${pct(w.D)} / 质量 ${pct(w.Q)} / 成本 ${pct(w.C)} / 服务 ${pct(w.S)}`;
  }
  // 文本里出现的数字必须是"数据里有的"（否则判幻觉，回答降级为不含数的事实句）
  function safeOr(text, allowed) { return numbersOK(text, allowed) ? text : null; }

  function matchChitchat(t) {
    if (/^(你好|您好|hi|hello|嗨|在吗|在么|在不在)/i.test(t)) {
      return { kind: "chitchat", reply: "你好，我是这个供应链看板的解读助手。可以直接用大白话问我：要多少、多久到、认不认认证、哪家更靠谱、风险在哪；也可以点右上角齿轮接入大模型，回答会更口语。" };
    }
    if (/(谢谢|感谢|多谢|辛苦)/.test(t)) return { kind: "chitchat", reply: "不客气。所有数字都来自看板同一套计算，最终决策还是你拍板。" };
    if (/(你是谁|你能做什么|你会什么|有什么功能|怎么用|帮助|help)/i.test(t)) {
      return { kind: "chitchat", reply: "我能做四件事：① 把口语需求（数量/到货/认证/权重）解析成待确认回执并回填控件；② 解释当前物料为什么这样排序；③ 查份额、TCO、风险、产地和供应商；④ 配了大模型后用更自然的话回答，失败自动回落本地规则。我只解释、不改原始数据。" };
    }
    return null;
  }
  function applyText(p, mat) {
    return `我理解成这样（${mat.name}）：\n· 需求量 ${n0(p.qty)} ${mat.unit}\n· 到货 ≤ ${p.days} 天\n· ${p.cert ? "只要已认证" : "认证不限"}\n· 权重 ${fmtWeights(p.w)}` +
      (p.warnings.length ? `\n注意：${p.warnings.join("；")}` : "") +
      `\n要我填进「需求驱动评估」控件吗？填完还是你自己改、自己拍板。`;
  }
  function applyResult(p, mat) {
    session.lastApply = p;
    session.mid = p.mid;
    return { kind: "apply", apply: p, reply: applyText(p, mat) };
  }
  function clarifyQty(mat) {
    const monthly = Math.round(mat.annual_demand / 12);
    return {
      kind: "clarify",
      reply: `没听出具体数量，我不能替你编。可以直接说数字（例如“${n0(monthly * 3)} ${mat.unit}”），或点下面的快捷口径：`,
      options: [
        { label: `按基准月需求 ${n0(monthly)} ${mat.unit}`, text: `按基准月需求 ${monthly} ${mat.unit}` },
        { label: `按两个月用量 ${n0(monthly * 2)} ${mat.unit}`, text: `按两个月用量 ${monthly * 2} ${mat.unit}` },
        { label: "先解释当前物料", text: "先解释一下当前物料" }
      ]
    };
  }

  // ---------- 供应商问答 / 对比 ----------
  function locOf(s) {
    if (!s) return "";
    // 海外供应商 province/city 都是“海外”，避免拼成“海外海外”（与 app.js 详情卡口径一致）
    if (s.province === "海外" || (s.city && s.province === s.city)) return s.province || s.city || "";
    return `${s.province || ""}${s.city || ""}`;
  }
  function answerSupplier(supId, mid, ctx) {
    const s = C.SUP[supId];
    if (!s) return null;
    const live = C.recompute(state_cm()).byMat || {};
    const rels = [];
    Object.keys(live).forEach(m2 => {
      live[m2].forEach(x => { if (x.sup.supplier_id === supId && x.rel.is_active) rels.push({ mid: m2, x }); });
    });
    const lines = [];
    lines.push(`${s.name}（${locOf(s)}，${s.established_year} 年成立）`);
    lines.push(`售后响应 ${s.after_sales_hours} 小时、质保 ${s.warranty_months} 个月、账期 ${s.payment_terms_days} 天。`);
    if (rels.length) {
      rels.sort((a, b) => b.x.rel.allocated_share - a.x.rel.allocated_share);
      const top = rels.slice(0, 4).map(r => {
        const x = r.x;
        return `${C.MAT[r.mid].name}：份额 ${pct(x.rel.allocated_share)}、TCO ¥${n0(x.tco.tco)}、OTIF ${pct1(x.metrics.otif)}、不良率 ${pct1(x.metrics.defect_rate)}、风险 ${x.d.risk.label}(${x.d.risk.value})`;
      });
      lines.push(`在供 ${rels.length} 种物料：${top.join("；")}${rels.length > 4 ? " 等" : ""}。`);
    } else {
      lines.push("当前台账里没有该供应商的活跃供货关系（可能未下单或已停用）。");
    }
    let rankRow = null;
    if (mid) {
      const hit = rels.find(r => r.mid === mid);
      if (hit) {
        const req = ctx && ctx.req && ctx.req.mid === mid ? ctx.req : baselineReq(mid);
        try {
          const ev = C.evaluateRequirement(mid, req.w, req.qty, req.days, req.cert, req.label || "基准");
          rankRow = (ev.ranking || []).find(r => r.supplier_id === supId);
          if (rankRow) lines.push(`在当前「${req.label || "基准"}」口径下排名第 ${rankRow.scen_rank}（基准第 ${rankRow.base_rank}，${rankRow.grade}，得分 ${rankRow.scen_score}）。`);
        } catch (e) { /* 排名附加信息失败不影响主回答 */ }
      }
    }
    const text = lines.join("\n");
    const allowed = numSetOf([
      s, rels.map(r => ({ share: r.x.rel.allocated_share, tco: r.x.tco.tco, otif: r.x.metrics.otif, defect: r.x.metrics.defect_rate, risk: r.x.d.risk.value })),
      { rels_count: rels.length },
      rankRow ? { base_rank: rankRow.base_rank, scen_rank: rankRow.scen_rank, base_score: rankRow.base_score, scen_score: rankRow.scen_score } : null
    ], []);
    if (!numbersOK(text, allowed)) {
      return { kind: "supplier", reply: `${s.name}（${locOf(s)}）：售后 ${s.after_sales_hours} 小时响应、质保 ${s.warranty_months} 个月；在供 ${rels.length} 种物料，明细可在供应商详情页查看。` };
    }
    return { kind: "supplier", reply: text };
  }
  function compareSuppliers(hits, mid) {
    const live = C.recompute(state_cm()).byMat || {};
    const rows = hits.slice(0, 3).map(h => {
      let entry = null;
      if (mid && live[mid]) entry = live[mid].find(x => x.sup.supplier_id === h.id && x.rel.is_active);
      if (!entry) {
        Object.keys(live).some(m2 => {
          const e = live[m2].find(x => x.sup.supplier_id === h.id && x.rel.is_active);
          if (e) { entry = e; return true; }
          return false;
        });
      }
      return entry ? { h, entry } : null;
    }).filter(Boolean);
    if (!rows.length) return null;
    const lines = rows.map(r => {
      const x = r.entry;
      return `${r.h.name}（${C.MAT[x.rel.material_id].name}）：份额 ${pct(x.rel.allocated_share)}、TCO ¥${n0(x.tco.tco)}、OTIF ${pct1(x.metrics.otif)}、不良率 ${pct1(x.metrics.defect_rate)}、风险 ${x.d.risk.label}(${x.d.risk.value})`;
    });
    const text = "对比：\n" + lines.join("\n") + "\n口径：份额为台账基线；需求驱动评估里的名次会随数量、交期、认证和权重变化。";
    const allowed = numSetOf(rows.map(r => ({ s: r.entry.rel.allocated_share, t: r.entry.tco.tco, o: r.entry.metrics.otif, d: r.entry.metrics.defect_rate, r: r.entry.d.risk.value })), []);
    if (!numbersOK(text, allowed)) return { kind: "supplier", reply: "这几家供应商的 TCO、OTIF、不良率与风险可在物料比价卡里直接对比。" };
    return { kind: "supplier", reply: text };
  }

  // ---------- 主题问答 ----------
  function topicAnswer(t, mid, ctx) {
    // 风险优先于产地：“最高风险在哪个省”走风险口径，而不是采购额分布
    if (TOPIC.risk.test(t)) {
      if (!mid) {
        const ps = C.DER.province_spend_share || {};
        const s = Object.keys(ps).map(k => [k, ps[k]]).sort((a, b) => b[1] - a[1]).slice(0, 2);
        return { reply: `具体风险值要落到物料上（先点一个物料再问）。全国层面：采购额最集中 ${s.map(x => `${x[0]} ${pct(x[1])}`).join("、")}，断供影响可在「断供模拟」里按省份/城市跑天数。` };
      }
      const dm0 = C.DER.materials[mid] || {};
      const live0 = C.recompute(state_cm()).byMat[mid] || [];
      const act0 = live0.filter(x => x.rel.is_active);
      if (act0.length) {
        const worst = act0.slice().sort((a, b) => (b.d.risk.value || 0) - (a.d.risk.value || 0))[0];
        return { reply: `${C.MAT[mid].name} 最高风险是 ${worst.sup.name}（${locOf(worst.sup)}，风险值 ${worst.d.risk.value}）；库存覆盖 ${dm0.coverage_days} 天，HHI ${n0(dm0.hhi)}（${dm0.hhi_label}）。断供影响可在「断供模拟」里按城市/供应商跑一遍。` };
      }
    }
    // 产地/省份：点了具体物料就答该物料供应商产地，否则答全国采购额分布
    if (TOPIC.geo.test(t)) {
      if (mid) {
        const liveG = C.recompute(state_cm()).byMat[mid] || [];
        const actG = liveG.filter(x => x.rel.is_active);
        if (actG.length) {
          const locs = actG.map(x => `${x.sup.name}（${locOf(x.sup)}）`).join("、");
          return { reply: `${C.MAT[mid].name} 活跃供应商产地：${locs}。各省采购额占比与省→市→区县钻取可看右侧地图。` };
        }
      }
      const ps = C.DER.province_spend_share || {};
      const s = Object.keys(ps).map(k => [k, ps[k]]).sort((a, b) => b[1] - a[1]).slice(0, 3);
      const ans = `可议价采购额前三是 ${s.map(x => `${x[0]} ${pct(x[1])}`).join("、")}；点击省份可以逐级钻到市、区县，看当地供应商与风险。`;
      const allowed = numSetOf([s.map(x => x[1] * 100)], []);
      return { reply: safeOr(ans, allowed) || `采购额最高的是 ${s[0][0]}，其余可在右侧「省份采购金额占比」里看。` };
    }
    if (!mid) {
      if (TOPIC.tco.test(t)) {
        const tot = C.DER.total_annual_spend_cny;
        const ans = `全看板可议价年采购额约 ¥${n0(tot)}。具体到某类物料的 TCO 谁低，先点左侧物料再问“谁最便宜”。`;
        return { reply: safeOr(ans, numSetOf([tot], [])) || "全看板采购额可在总览页查看，物料级 TCO 请先选物料。" };
      }
      return null;
    }
    const mat = C.MAT[mid];
    const live = C.recompute(state_cm()).byMat[mid] || [];
    const act = live.filter(x => x.rel.is_active);
    if (TOPIC.sup.test(t)) {
      if (act.length) {
        const top = act[0];
        const ans = `台账基线份额（未叠加需求评估）：${act.length} 家在供货，${act.map(x => `${x.sup.name} ${pct(x.rel.allocated_share)}`).join("、")}。主供 ${top.sup.name}，TCO ¥${n0(top.tco.tco)}，OTIF ${pct1(top.metrics.otif)}，风险 ${trim(top.d.risk && top.d.risk.label, 12) || "—"}。按需求量/到货/认证重算，要在「需求驱动评估」里填条件。`;
        return { reply: ans };
      }
    }
    if (TOPIC.tco.test(t)) {
      if (act.length) {
        const s = act.slice().sort((a, b) => a.tco.tco - b.tco.tco);
        return { reply: `${mat.name} 活跃供应商 TCO：${s.map(x => `${x.sup.name} ¥${n0(x.tco.tco)}`).join("、")}；极差 ${pct(ctx.spread || 0)}。单价之外主要是运费与库存持有，比较时看落地价不要只看报价。` };
      }
    }
    if (TOPIC.quality.test(t)) {
      if (act.length) {
        const byQ = act.slice().sort((a, b) => a.metrics.defect_rate - b.metrics.defect_rate);
        const best = byQ[0], worst = byQ[byQ.length - 1];
        const ans = `${mat.name} 活跃供应商质量表现：不良率最低 ${best.sup.name} ${pct1(best.metrics.defect_rate)}（OTIF ${pct1(best.metrics.otif)}），最高 ${worst.sup.name} ${pct1(worst.metrics.defect_rate)}（OTIF ${pct1(worst.metrics.otif)}）。返工、退货物流和连带处理已计入 TCO 的质量成本，比价别只看报价。`;
        const allowed = numSetOf(act.map(x => ({ d: x.metrics.defect_rate, o: x.metrics.otif })), []);
        return { reply: safeOr(ans, allowed) || `${mat.name} 的不良率、OTIF 和质量成本可在供应商比价卡查看。` };
      }
    }
    return null;
  }
  function explainAnswer(mid, ctx) {
    const ex = explainCurrent(ctx);
    if (!ex) return null;
    const mat = C.MAT[mid];
    const tag = ctx.req && ctx.req.mid === mid ? `「${ctx.req.label}」口径` : "基准口径：月需求、45 天窗口、认证不限";
    return { kind: "explain", reply: `${mat.name}（${tag}）\n\n${ex.text}${ex.source === "fallback" ? "\n\nAI 解读暂不可用，已使用规则兜底。" : ""}` };
  }
  function fallbackText() {
    return "我只能解读这个看板里已经算出来的东西：物料比价、需求驱动评估、断供模拟、地图钻取。\n可以这样问（大白话也行）：\n· 这批 MLCC 大概 30 万只，急着要、尽快到货、只认正规认证\n· 为什么风禾排第一\n· 风禾和瑞通哪家便宜\n· M07 风险怎么样 / 质量谁最好\n· 最高风险在哪个省";
  }

  function chat(text, ctx) {
    const t = String(text || "").trim();
    syncSession(ctx);
    if (!t) return { reply: "说一句就行，比如“下月 MLCC 要 30 万只、45 天内到、只认已认证”。" };

    const ch = matchChitchat(t);
    if (ch) return ch;

    const ctx0 = resolveContext(t, ctx);
    const mid = ctx0.mid;
    const mat = mid ? C.MAT[mid] : null;
    if (ctx0.explicit && mid) session.mid = mid;   // 话里明确点了编号/物料，后续指代跟随它
    const hasNum = /\d/.test(cnNumbers(cleanText(t)));   // M07/SUP03 编号里的数字不算需求量；中文数字先转阿拉伯（"五千套"）
    const vague = VAGUE_QTY_RE.test(t) && !hasNum;
    const demandVerb = DEMAND_VERB.test(t);
    const questionOnly = Q_ONLY.test(t) && !hasNum;

    // 1) 需求理解（数字/需求动词/模糊数量触发；纯提问不拦截）
    if (mat && (hasNum || demandVerb || vague)) {
      const p = parseRequirement(t, mid);
      if (vague && !p.qtyFound) return clarifyQty(mat);
      if (p.ok && p.qtyFound) return applyResult(p, mat);
      if (p.ok && !questionOnly && (demandVerb || vague)) return clarifyQty(mat);
    }

    // 2) 多轮追问：沿用上一次需求，只改权重/口径（“换成交付优先”）
    // 触发条件收紧：必须是明确的权重调节句式，且不是“要不要换供应商”这类决策问句（r48）
    const weightIntent = /(换成|改成|调成|调整|权重|更看重|更在意|更重视|侧重|倾向|优先|第一)/.test(t) &&
      !/(要不要|该不该|是否需要|是否|还是)/.test(t);
    if (session.lastApply && !hasNum && weightIntent && parseWeights(t)) {
      const ww = parseWeights(t);
      const p = Object.assign({}, session.lastApply, { w: ww.w, label: labelOf(ww.w), source: "rule" });
      p.echo = echoOf(p);
      return applyResult(p, C.MAT[p.mid]);
    }

    // 3) 供应商点名 / 多家对比
    const supHits = findSuppliers(t);
    const supHit = supHits[0] || null;
    const pronounSup = /(这家|他家|该供应商|这个供应商|他们家)/.test(t);
    if (supHits.length >= 2 && /(谁|哪家|哪个|便宜|贵|好|靠谱|对比|比较|vs|还是|区别)/.test(t)) {
      const cmp = compareSuppliers(supHits, mid);
      if (cmp) return cmp;
    }
    const supId = supHit ? supHit.id : (pronounSup ? ((ctx && ctx.supId) || session.supId) : null);
    if (supId && (supHit || pronounSup)) {
      const ans = answerSupplier(supId, mid, ctx);
      if (ans) { session.supId = supId; return ans; }
    }

    // 4) 主题问答（份额/TCO/风险/质量/产地）
    const topic = topicAnswer(t, mid, ctx);
    if (topic) return topic;

    // 4.5) 物料身份：“M07 是什么 / 主板是什么物料 / M01 是谁”
    if (mid && !hasNum && /(是什么|是啥|是谁|什么物料|哪个物料|什么东西|介绍一下|了解一下)/.test(t)) {
      const liveId = C.recompute(state_cm()).byMat[mid] || [];
      const nActive = liveId.filter(x => x.rel.is_active).length;
      const ans = `${mat.material_id} 是「${mat.name}」：${mat.kraljic_type}型供应分类、功能关键度 ${mat.criticality}；台账单位 ${mat.unit}，年需求 ${n0(mat.annual_demand)} ${mat.unit}，单机用量 ${mat.qty_per_server} ${mat.unit}。${mat.spec}。当前 ${nActive} 家活跃供应商，份额/TCO/风险可在右侧比价卡查看。`;
      return { kind: "identity", reply: ans };
    }

    // 5) 解释当前节点（含“那它呢”这类指代追问）
    if (mid && (ASK.test(t) || PRONOUN.test(t) || questionOnly)) {
      const ex = explainAnswer(mid, ctx);
      if (ex) return ex;
    }

    // 6) 兜底
    return { reply: fallbackText() };
  }

  // 异步入口：本地规则先行；配了大模型时，需求类仍以本地为准，问答类交模型润色，失败回落
  function chatAsync(text, ctx) {
    const remember = res => {
      if (!res || res.kind === "chitchat") return res;
      // 需求回执只记口径摘要，别把"要我填进控件吗"这类话术塞进历史（r48）
      const recap = res.kind === "apply" && res.apply ? "（需求回执：" + res.apply.echo + "）" : res.reply;
      pushHist(text, recap, resolveContext(text, ctx).mid);
      return res;
    };
    const local = chat(text, ctx);
    const conf = cfg();
    if (!conf || !conf.enabled) return Promise.resolve(remember(Object.assign({}, local, { engine: "rule" })));
    if (local.kind === "apply" || local.kind === "chitchat") {
      return Promise.resolve(remember(Object.assign({}, local, { engine: "rule" })));
    }
    if (local.kind === "clarify") {
      return llmExtract(text, ctx).then(p => {
        if (p) return remember(Object.assign({}, applyResult(p, C.MAT[p.mid]), { engine: "llm-extract" }));
        // 本地和抽取都没拿到数量：让模型以资深采购的口吻问清楚，而不是固定话术（r48）
        const mid0 = (ctx && ctx.mid) || session.mid;
        const facts0 = buildFacts(mid0, ctx, (ctx && ctx.supId) || session.supId || null);
        return llmAnswer(text, facts0).then(r0 => {
          if (r0.ask) return remember(Object.assign({}, local, { reply: "【需要确认】" + r0.ask, kind: "clarify-llm", engine: "llm", source: "llm-ask" }));
          return remember(Object.assign({}, local, { engine: "rule", llmFailed: true }));
        }).catch(() => remember(Object.assign({}, local, { engine: "rule", llmFailed: true })));
      }).catch(() => remember(Object.assign({}, local, { engine: "rule", llmFailed: true })));
    }
    const mid = resolveContext(text, ctx).mid;
    const supHits = findSuppliers(text);
    const supId = supHits[0] ? supHits[0].id : ((ctx && ctx.supId) || session.supId || null);
    const facts = buildFacts(mid, ctx, supId);
    return llmAnswer(text, facts).then(r => {
      if (r.text) return remember({ reply: r.text, kind: local.kind || "answer", options: local.options, engine: "llm", source: "llm" });
      if (r.ask) return remember({ reply: "【需要确认】" + r.ask, kind: "clarify-llm", engine: "llm", source: "llm-ask" });
      return remember(Object.assign({}, local, { engine: "rule", llmFailed: true, llmError: r.error || "number-check-failed" }));
    }).catch(e => remember(Object.assign({}, local, { engine: "rule", llmFailed: true, llmError: String(e && e.message || e) })));
  }

  // 与 app 的 TCO 系数保持一致的入口（app 会把 state.cm 注入到这里）
  let CM = null;
  function setCm(cm) { CM = cm; }
  function state_cm() { return CM || B.cm; }

  loadHist();
  return {
    parseRequirement, explain, explainAsync, warm, chat, chatAsync, numbersOK, setCm, clearHist,
    getCfg: cfg, saveCfg, clearCfg, testCfg, findSupplier: findSuppliers,
    _cache: cache, _hist: hist
  };
})();
