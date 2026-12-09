# -*- coding: utf-8 -*-
"""
data_guard.py —— 数据链路一致性守卫（D-06-r50 / D-06-r51）

用途：防止“源数据改了、派生结果没重算、前端没重打包”导致页面与 AI 都在引用旧数字。
做法：
  1) 对 data/*.json 与 config/*.yaml 取内容哈希 → derived.json 的 _meta.source_hash
  2) 同时把源数据的“字段快照”（字段路径 → 值）写进 _meta.snapshot
     - 小文件逐字段登记（suppliers / material_supplier / materials / routes / inventory / sites / meta / cost_model / score_config）
     - 大流水文件（orders，800+ 条）按 id 登记整条指纹，只报“哪几条新增/改动/删除”
  3) 打包前比对；不一致就停下来，并直接说出“哪个字段从多少改成了多少”

单独运行（只看状态，不改任何文件）：
    python scripts/data_guard.py                  # 检查 + 差异明细
    python scripts/data_guard.py --show data/suppliers.json   # 看某文件登记了哪些字段
退出码 0 = 全绿；1 = 有问题（会打印问题、影响、修复步骤）。
"""
import hashlib
import json
import os
import sys
from datetime import datetime

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

DERIVED = "data/derived.json"
DATA_JS = "js/data.js"

# 逐字段登记（配置/参数类，条目少，改了要能一眼看出是哪个字段）
FIELD_FILES = [
    "data/materials.json",
    "data/material_supplier.json",
    "data/suppliers.json",
    "data/sites.json",
    "data/inventory.json",
    "data/routes.json",
    "data/meta.json",
    "config/cost_model.yaml",
    "config/score_config.yaml",
]
# 按主键登记（流水类，条目多，只报哪几条变了）
RECORD_FILES = {"data/orders.json": "order_id"}

SOURCE_FILES = sorted(FIELD_FILES + list(RECORD_FILES.keys()))

MAX_FIELD_ITEMS = 8000      # 字段快照条数上限，超了自动降为文件级（防 derived 膨胀）
MAX_SHOW_DIFF = 8           # 差异明细最多列几条，其余汇总
VALUE_MAX_LEN = 48          # 字符串值超长截断，避免 note 之类把快照撑大

# 高频字段的中文名（只影响报错文案，不影响计算）
FIELD_CN = {
    "moq": "最小起订量",
    "unit_price": "单价",
    "monthly_capacity": "月产能",
    "allocated_share": "分配份额",
    "on_avl": "是否在合格供应商名录",
    "is_active": "是否在供",
    "cert_status": "认证状态",
    "cert_lead_weeks": "认证周期(周)",
    "promised_lead_weeks": "承诺交期(周)",
    "price_valid_from": "价格生效日",
    "annual_demand": "年需求量",
    "qty_per_server": "单机用量",
    "unit_weight_kg": "单件重量(kg)",
    "safety_stock": "安全库存",
    "current_stock": "当前库存",
    "daily_usage": "日耗量",
    "reorder_point": "再订货点",
    "in_transit": "在途",
    "transit_hours": "运输时效(小时)",
    "distance_km": "距离(km)",
    "truck_type": "车型",
    "load_qty_per_trip": "单车装载量",
    "payment_terms_days": "账期(天)",
    "after_sales_hours": "售后响应(小时)",
    "warranty_months": "质保(月)",
    "qcds_weights": "QCDS 权重",
    "single_supplier_cap": "单供上限",
    "capacity_utilization": "产能利用率",
    "hhi_thresholds": "HHI 阈值",
    "grade_thresholds": "分级阈值",
    "share_steps": "份额阶梯",
    "hard_gates": "硬门槛",
    "capital_cost_rate": "资金成本率",
    "truck_rate_4_2m": "4.2m 车费率",
    "truck_rate_9_6m": "9.6m 车费率",
    "expedite_premium": "加急溢价",
    "penalty_daily_rate": "延迟罚率/天",
    "penalty_cap": "罚款上限比例",
    "holding_rate_high_tech": "高值物料持有率",
    "holding_rate_commodity": "通用物料持有率",
}

FIX_STEPS = (
    "  修复：在本项目根目录依次执行两条命令（顺序不能反）\n"
    "        python scripts/engine.py            # ① 重算派生指标（份额/HHI/覆盖天数/TCO）\n"
    "        python scripts/build_frontend.py    # ② 重新打包 js/data.js\n"
    "      然后刷新页面（Ctrl+F5）。\n"
    "  提示：如果你确认没改过数据、只是用编辑器打开保存了一次（换行/编码变化也会改指纹），\n"
    "       照上面两步跑一遍即可消除；不会改变任何计算结果。"
)


# ---------------------------------------------------------------- 基础读写

def _read_bytes(rel, base=BASE):
    with open(os.path.join(base, rel), "rb") as f:
        return f.read()


def _load(rel, base=BASE):
    """读源数据。config/*.yaml 是 YAML 的 JSON 子集，可直接按 JSON 解析；
    解析不了就原样返回文本（走文本级兜底）。"""
    raw = _read_bytes(rel, base).decode("utf-8-sig")
    try:
        return json.loads(raw)
    except Exception:
        return {"__raw_text__": raw}


def now_text():
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def source_hash(base=BASE):
    """源数据内容哈希（前 12 位）。文件缺失记为空并按名排序，保证可复现。"""
    h = hashlib.sha256()
    for rel in SOURCE_FILES:
        h.update(rel.encode("utf-8"))
        h.update(b"\0")
        p = os.path.join(base, rel)
        h.update(_read_bytes(rel, base) if os.path.exists(p) else b"<missing>")
        h.update(b"\0")
    return h.hexdigest()[:12]


def file_hashes(base=BASE):
    out = {}
    for rel in SOURCE_FILES:
        p = os.path.join(base, rel)
        out[rel] = hashlib.sha256(_read_bytes(rel, base)).hexdigest()[:8] if os.path.exists(p) else "<missing>"
    return out


# ---------------------------------------------------------------- 快照

def _trim(v):
    if isinstance(v, str) and len(v) > VALUE_MAX_LEN:
        return v[:VALUE_MAX_LEN] + "…"
    if v is None:
        return None
    if isinstance(v, bool):
        return v
    return v


def _label_of(item):
    """给列表元素起一个能读懂的名字：优先 name/short_name，其次各种主键。"""
    if not isinstance(item, dict):
        return None
    for k in ("name", "short_name"):
        v = item.get(k)
        if isinstance(v, str) and v.strip():
            return v.strip()
    main = None
    for k in ("relation_id", "order_id", "route_id", "supplier_id", "material_id", "id", "code"):
        v = item.get(k)
        if isinstance(v, (str, int)) and str(v).strip():
            main = str(v)
            break
    if not main:
        return None
    extra = []
    for k in ("material_id", "supplier_id"):
        v = item.get(k)
        if k in item and str(v) != main and v:
            extra.append(str(v))
    return main + (" " + "/".join(extra) if extra else "")


def _flatten(obj, prefix, values, labels):
    if isinstance(obj, dict):
        for k, v in obj.items():
            _flatten(v, f"{prefix}.{k}" if prefix else str(k), values, labels)
    elif isinstance(obj, list):
        for i, it in enumerate(obj):
            lb = _label_of(it)
            seg = f"[{lb}]" if lb else f"[{i}]"
            path = prefix + seg
            if lb:
                labels[path] = lb
            _flatten(it, path, values, labels)
    else:
        values[prefix] = _trim(obj)


# 报错里显示的“集合名”，让路径更像人话
ROOT_CN = {
    "materials": "物料",
    "material_supplier": "物料-供应商关系",
    "suppliers": "供应商",
    "sites": "厂址",
    "inventory": "库存",
    "orders": "订单",
    "routes": "线路",
    "meta": "元信息",
    "cost_model": "成本模型",
    "score_config": "评分配置",
}


def _root_name(rel):
    stem = os.path.splitext(os.path.basename(rel))[0]
    return ROOT_CN.get(stem, stem)


def _snapshot_fields(rel, base=BASE):
    data = _load(rel, base)
    values, labels = {}, {}
    _flatten(data, _root_name(rel), values, labels)
    if len(values) > MAX_FIELD_ITEMS:
        return {"kind": "hash_only", "n": len(values)}
    return {"kind": "fields", "values": values, "labels": labels, "n": len(values)}


def _snapshot_records(rel, key, base=BASE):
    data = _load(rel, base)
    rows = data if isinstance(data, list) else []
    digest = {}
    for r in rows:
        if isinstance(r, dict) and str(r.get(key, "")) != "":
            s = json.dumps(r, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
            digest[str(r[key])] = hashlib.sha256(s.encode("utf-8")).hexdigest()[:6]
    return {"kind": "records", "key": key, "n": len(rows), "digest": digest}


def build_snapshot(base=BASE):
    files = {}
    for rel in FIELD_FILES:
        p = os.path.join(base, rel)
        if os.path.exists(p):
            try:
                files[rel] = _snapshot_fields(rel, base)
            except Exception as e:
                files[rel] = {"kind": "error", "error": str(e)}
    for rel, key in RECORD_FILES.items():
        p = os.path.join(base, rel)
        if os.path.exists(p):
            try:
                files[rel] = _snapshot_records(rel, key, base)
            except Exception as e:
                files[rel] = {"kind": "error", "error": str(e)}
    return {"version": 2, "files": files}


def stamp(derived, base=BASE):
    """给 derived 盖上“我是用哪份源数据算出来的”标记。engine.py 写盘前调用。"""
    derived["_meta"] = {
        "source_hash": source_hash(base),
        "file_hashes": file_hashes(base),
        "generated_at": now_text(),
        "source_files": SOURCE_FILES,
        "snapshot": build_snapshot(base),
        "note": "源数据一变哈希就变；snapshot 记着每个字段的原值，build_frontend.py 拿它比对，不一致就拒绝打包。",
    }
    return derived


# ---------------------------------------------------------------- 差异

def _fmt_num(v):
    if isinstance(v, bool):
        return "是" if v else "否"
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    if isinstance(v, str):
        return f"“{v}”"
    if v is None:
        return "（空）"
    if isinstance(v, (list, tuple)):
        return json.dumps(list(v), ensure_ascii=False)
    return str(v)


def _cn(field):
    tail = field.split(".")[-1]
    cn = FIELD_CN.get(tail)
    return f"{tail}（{cn}）" if cn else tail


def _pretty_path(rel, path, labels):
    """物料-供应商关系[R024 M07/SUP21].moq → 物料-供应商关系[R024 M07/SUP21] · 最小起订量"""
    if "." not in path:
        return path
    head, tail = path.rsplit(".", 1)
    head_show = head.rstrip(".") or rel
    return f"{head_show} · {_cn(tail)}"


def diff_snapshot(old, new, base=BASE):
    """对比两份快照，返回给人看的差异行列表（已排序、已限量）。"""
    lines = []
    if not isinstance(old, dict) or not isinstance(new, dict):
        return lines
    if old.get("version") != new.get("version"):
        return lines  # 快照格式升级过，字段路径不可比，退回文件级提示
    of, nf = old.get("files") or {}, new.get("files") or {}
    field_hits, record_lines = [], []

    for rel in FIELD_FILES:
        a, b = of.get(rel), nf.get(rel)
        if not a or not b or a.get("kind") != "fields" or b.get("kind") != "fields":
            continue
        av, bv = a.get("values") or {}, b.get("values") or {}
        labels = b.get("labels") or a.get("labels") or {}
        for k in sorted(set(av) | set(bv)):
            if k not in av:
                field_hits.append(f"{rel} → {_pretty_path(rel, k, labels)}：新增，值为 {_fmt_num(bv[k])}")
            elif k not in bv:
                field_hits.append(f"{rel} → {_pretty_path(rel, k, labels)}：已删除（原值 {_fmt_num(av[k])}）")
            elif av[k] != bv[k]:
                field_hits.append(
                    f"{rel} → {_pretty_path(rel, k, labels)}：{_fmt_num(av[k])} → {_fmt_num(bv[k])}"
                )

    for rel, key in RECORD_FILES.items():
        a, b = of.get(rel), nf.get(rel)
        if not a or not b or a.get("kind") != "records" or b.get("kind") != "records":
            continue
        ad, bd = a.get("digest") or {}, b.get("digest") or {}
        added = [k for k in bd if k not in ad]
        removed = [k for k in ad if k not in bd]
        changed = [k for k in bd if k in ad and ad[k] != bd[k]]
        if not (added or removed or changed):
            continue
        parts = []
        if added:
            parts.append(f"新增 {len(added)} 条（{('、'.join(added[:3]))}{' 等' if len(added) > 3 else ''}）")
        if changed:
            parts.append(f"内容改动 {len(changed)} 条（{('、'.join(changed[:3]))}{' 等' if len(changed) > 3 else ''}）")
        if removed:
            parts.append(f"删除 {len(removed)} 条（{('、'.join(removed[:3]))}{' 等' if len(removed) > 3 else ''}）")
        record_lines.append(f"{rel} → " + "，".join(parts))

    all_lines = field_hits + record_lines
    shown = all_lines[:MAX_SHOW_DIFF]
    for i, s in enumerate(shown, 1):
        lines.append(f"    {i}. {s}")
    if len(all_lines) > MAX_SHOW_DIFF:
        lines.append(f"    …另有 {len(all_lines) - MAX_SHOW_DIFF} 处变化未列出")
    return lines


def _changed_files(base, meta):
    """文件级兜底：拿逐文件哈希看哪些文件变过。"""
    old = meta.get("file_hashes")
    if not isinstance(old, dict):
        return []
    out = []
    for rel in SOURCE_FILES:
        p = os.path.join(base, rel)
        h = hashlib.sha256(_read_bytes(rel, base)).hexdigest()[:8] if os.path.exists(p) else "<missing>"
        if old.get(rel) and old.get(rel) != h:
            out.append(rel)
    return out


# ---------------------------------------------------------------- 校验

def check(base=BASE, verbose=True, require_built=True):
    """返回 (ok, messages)。require_built=False 时只校验“源数据 vs derived”。"""
    msgs = []
    cur = source_hash(base)

    dp = os.path.join(base, DERIVED)
    if not os.path.exists(dp):
        msgs.append("✗ 找不到 data/derived.json（派生结果还没算）")
        msgs.append("  影响：页面打开会是空白或报错，AI 也拿不到任何数字。")
        msgs.append("  修复：python scripts/engine.py  →  python scripts/build_frontend.py")
        return False, msgs

    try:
        with open(dp, encoding="utf-8") as f:
            der = json.load(f)
    except Exception as e:
        msgs.append(f"✗ data/derived.json 解析失败：{e}")
        msgs.append("  修复：python scripts/engine.py（会重新生成这个文件）")
        return False, msgs

    meta = der.get("_meta") if isinstance(der, dict) else None
    if not meta or not meta.get("source_hash"):
        msgs.append("✗ data/derived.json 没有数据来源标记（旧版本生成的文件）")
        msgs.append("  原因：这一版之前没有哈希校验，无法判断它是否还跟得上 data/。")
        msgs.append("  影响：页面数字可能已经是旧的，但你从界面上看不出来。")
        msgs.append(FIX_STEPS)
        return False, msgs

    if meta["source_hash"] != cur:
        msgs.append("✗ 数据不同步：data/ 下的源数据改过了，但 data/derived.json 还是旧的")
        msgs.append(f"  derived 记录的数据指纹：{meta['source_hash']}（生成于 {meta.get('generated_at', '未知')}）")
        msgs.append(f"  当前 data/ 的数据指纹：{cur}")

        try:
            diff = diff_snapshot(meta.get("snapshot"), build_snapshot(base), base)
        except Exception:
            diff = []
        if diff:
            msgs.append("  改了什么（左=派生产物记着的旧值，右=data/ 里的现值）：")
            msgs.extend(diff)
        else:
            changed = _changed_files(base, meta)
            if changed:
                msgs.append("  疑似改动过的文件：" + "、".join(changed[:6]) + ("（等）" if len(changed) > 6 else ""))
            msgs.append("  （这份 derived 的字段快照较旧或缺失，只能定位到文件；重算一次后就能精确到字段。）")

        msgs.append("  影响：页面上的份额、HHI、覆盖天数、TCO、断供损失仍是旧数字，AI 回答也会照旧数据说话。")
        msgs.append(FIX_STEPS)
        return False, msgs

    if not require_built:
        if verbose:
            msgs.append(f"✓ 源数据与 derived.json 一致（指纹 {cur}，生成于 {meta.get('generated_at', '未知')}）")
        return True, msgs

    jp = os.path.join(base, DATA_JS)
    if not os.path.exists(jp):
        msgs.append("✗ 找不到 js/data.js（前端数据包还没生成）")
        msgs.append("  修复：python scripts/build_frontend.py")
        return False, msgs
    built = _js_build_hash(jp)
    if not built:
        msgs.append("✗ js/data.js 里没有打包标记（旧版本打包的）")
        msgs.append("  影响：无法确认页面用的是不是最新的 derived.json。")
        msgs.append("  修复：python scripts/build_frontend.py")
        return False, msgs
    if built != meta["source_hash"]:
        msgs.append("✗ 前端数据包过期：js/data.js 打包时用的源数据，和现在的 derived.json 不是同一份")
        msgs.append(f"  js/data.js 打包指纹：{built}")
        msgs.append(f"  derived.json 指纹：{meta['source_hash']}")
        msgs.append("  影响：双击 index.html 看到的还是上次打包时的数据。")
        msgs.append("  修复：python scripts/build_frontend.py   然后刷新页面（Ctrl+F5）")
        return False, msgs

    if verbose:
        snap = meta.get("snapshot") or {}
        nf = len(snap.get("files") or {})
        msgs.append(
            f"✓ 数据链路一致：源数据 {cur}｜derived 生成于 {meta.get('generated_at', '未知')}｜js/data.js 已同步"
            f"｜已登记 {nf} 个文件的字段快照"
        )
    return True, msgs


def _js_build_hash(path):
    """从 js/data.js 的 "build":{"source_hash":"xxxx"} 取打包指纹。
    整文件读取再正则，避免按字节偏移 seek 落在多字节字符中间。"""
    try:
        with open(path, "r", encoding="utf-8", errors="ignore") as f:
            txt = f.read()
        import re
        m = re.search(r'"source_hash"\s*:\s*"([0-9a-f]{8,})"', txt)
        return m.group(1) if m else None
    except Exception:
        return None


def show(rel, base=BASE):
    """打印某文件登记了哪些字段及其现值（排查用）。"""
    snap = build_snapshot(base).get("files", {}).get(rel)
    if not snap:
        return [f"✗ 没有登记 {rel}（可用文件：{'、'.join(SOURCE_FILES)}）"]
    if snap.get("kind") == "records":
        out = [f"{rel}：{snap['n']} 条，按 {snap['key']} 登记指纹"]
        out += [f"  {k}  {v}" for k, v in list(snap["digest"].items())[:10]]
        return out
    vals, labels = snap.get("values") or {}, snap.get("labels") or {}
    out = [f"{rel}：{snap.get('n', len(vals))} 个字段"]
    for k in sorted(vals):
        out.append(f"  {_pretty_path(rel, k, labels)} = {_fmt_num(vals[k])}")
    return out


if __name__ == "__main__":
    args = sys.argv[1:]
    if args and args[0] == "--show":
        target = args[1] if len(args) > 1 else ""
        print("\n".join(show(target.replace("\\", "/").lstrip("./"))))
        sys.exit(0)
    ok, msgs = check()
    print("\n".join(msgs))
    if not ok:
        print("\n（这一步只是检查，没有改动任何文件。）")
    sys.exit(0 if ok else 1)
