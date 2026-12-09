# -*- coding: utf-8 -*-
"""
build_frontend.py —— 把数据/配置/地图资产打包为 JS 文件，
保证 index.html 双击离线可运行（file:// 下 fetch 会被浏览器拦截，故用 script 注入）。
运行：python scripts/build_frontend.py
"""
import json
import os
import sys

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from data_guard import check, source_hash  # noqa: E402


def read(p):
    with open(os.path.join(BASE, p), encoding="utf-8") as f:
        return json.load(f)


# 打包前先确认“源数据 → derived → 前端包”是一条链上的同一份数据（D-06-r50）
_ok, _msgs = check(BASE, require_built=False)
if not _ok:
    print("\n".join(_msgs))
    print("\n已停止打包：宁可不更新 js/data.js，也不要把过期数据打进页面。")
    sys.exit(1)
elif _msgs:
    print(_msgs[-1])


def write_js(name, var, obj):
    # 原子写：先写 .tmp 再替换，避免中途被打断（Ctrl+C、管道提前关闭）留下半截 data.js
    p = os.path.join(BASE, "js", name)
    tmp = p + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(f"window.{var} = ")
        json.dump(obj, f, ensure_ascii=False, separators=(",", ":"))
        f.write(";\n")
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, p)
    print(f"  js/{name:<14} {os.path.getsize(p)/1024:>8.1f} KB")


board = {
    "suppliers": read("data/suppliers.json"),
    "materials": read("data/materials.json"),
    "relations": read("data/material_supplier.json"),
    "routes": read("data/routes.json"),
    "inventory": read("data/inventory.json"),
    "sites": read("data/sites.json"),
    "orders": read("data/orders.json"),
    "meta": read("data/meta.json"),
    "derived": read("data/derived.json"),
    "cm": read("config/cost_model.yaml"),
    "sc": read("config/score_config.yaml"),
}

# _meta.snapshot 只给守卫脚本（data_guard.py）比对字段用，页面不需要；
# 打包前剔除，避免 data.js 里多背几十 KB
_dmeta = board["derived"].get("_meta") if isinstance(board["derived"], dict) else None
if isinstance(_dmeta, dict):
    _dmeta.pop("snapshot", None)

# 打包指纹：独立检查脚本（data_guard.py）靠它判断页面数据包是否过期
from datetime import datetime as _dt  # noqa: E402
board["build"] = {"source_hash": source_hash(BASE), "built_at": _dt.now().strftime("%Y-%m-%d %H:%M:%S")}

os.makedirs(os.path.join(BASE, "js"), exist_ok=True)
print("打包前端数据：")
write_js("data.js", "BOARD", board)
write_js("china.js", "CHINA_GEO", read("assets/china.json"))
write_js("trunks.js", "TRUNKS", read("assets/trunk_lines.json"))
write_js("corridors.js", "CORRIDORS", read("assets/corridors_real.json"))
write_js("real_routes.js", "REAL_ROUTES", read("assets/real_routes.json"))
write_js("subgeo.js", "SUBGEO", read("assets/subgeo.json"))
print("完成。双击 index.html 即可离线运行。")
