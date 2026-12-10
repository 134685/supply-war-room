"""
供应链看板 · 本地 AI 网关（零依赖，Python 标准库）

为什么不用 One API / LiteLLM：它们面向多人团队，虚拟 Key 与额度依赖数据库
（LiteLLM 需要 Postgres，One API 需要 MySQL/Docker）。本项目是离线双击运行的单机演示，
多维护一个数据库是负担；但"真实 Key 不外泄、模型白名单、额度、审计"这几件事本身值得做，
所以用一个约 300 行的本地网关实现，效果等价、零依赖、关机即停。

它做三件事（对应虚拟 Key 方案的 Query / Key / Value）：
  1. 谁在调用  —— 页面只拿虚拟 Key，虚拟 Key 绑定 project / env / role
  2. 是否合规  —— 模型白名单、每日请求额度、每分钟速率
  3. 花了多少  —— 每次调用写一条 audit/YYYY-MM-DD.jsonl（延迟、字符数、token 用量）

用法：
  start-gateway.cmd          接真实上游（Key 读 config/ai_upstream_key.txt）
  selftest.cmd               无 Key 自测（假上游 4010 + 网关 4000）
  页面 ⚙：endpoint=http://127.0.0.1:4000/v1  model=board-ai  key=<keys.json 里的虚拟 Key>

注意：这是本地网关，只监听 127.0.0.1，不对公网暴露。
"""
import hashlib
import json
import os
import sys
import time
import threading
import urllib.error
import urllib.request
from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

BASE = os.path.dirname(os.path.abspath(__file__))
CFG_PATH = os.path.join(BASE, "gateway.config.json")
LOCK = threading.Lock()
DAILY = {}      # key_id -> 当日成功调用数
RPM = {}        # key_id -> deque[时间戳]


def load_json(path, default=None):
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        return default


def key_id(k):
    return hashlib.sha256(k.encode("utf-8")).hexdigest()[:10]


def today():
    return time.strftime("%Y-%m-%d")


def audit_path(cfg):
    d = os.path.join(BASE, cfg.get("audit_dir", "audit"))
    os.makedirs(d, exist_ok=True)
    return os.path.join(d, today() + ".jsonl")


def restore_daily(cfg, keys):
    """重启后从当天审计文件恢复额度计数，避免重启就能绕过日额度。"""
    p = audit_path(cfg)
    if not os.path.exists(p):
        return
    try:
        with open(p, "r", encoding="utf-8") as f:
            for line in f:
                try:
                    r = json.loads(line)
                except Exception:
                    continue
                if r.get("status") == 200 and r.get("key_id"):
                    DAILY[r["key_id"]] = DAILY.get(r["key_id"], 0) + 1
    except Exception:
        pass


def admin_key(cfg):
    """管理 Key 只从环境变量读（默认 BOARD_ADMIN_KEY），仓库里不写死任何值。
    未设置时返回空串，调用方必须拒绝请求——否则空串会与"没带 Authorization 头"相等而放行。"""
    env = cfg.get("admin_key_env") or "BOARD_ADMIN_KEY"
    return (os.environ.get(env) or "").strip()


def upstream_key(up):
    """真实厂商 Key：优先环境变量，其次 key_file 指向的文件。"""
    env = up.get("key_env")
    if env and os.environ.get(env):
        return os.environ[env].strip()
    kf = up.get("key_file")
    if kf:
        p = kf if os.path.isabs(kf) else os.path.join(BASE, kf)
        if os.path.exists(p):
            try:
                with open(p, "r", encoding="utf-8") as f:
                    return f.read().strip()
            except Exception:
                return ""
    return up.get("api_key", "")


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "BoardAIGateway/1.0"

    # ---------- 基础设施 ----------
    def cors(self):
        # file:// 页面的 Origin 是 "null"，用 * 放行；只监听本机，风险可控
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "POST, GET, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
        self.send_header("Access-Control-Max-Age", "600")

    def reply(self, code, obj, extra_note=None):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.cors()
        if extra_note:
            self.send_header("X-Gateway-Note", extra_note)
        self.end_headers()
        self.wfile.write(body)

    def err(self, code, msg, kind):
        self.reply(code, {"error": {"message": msg, "type": kind, "code": code}})

    def do_OPTIONS(self):
        self.send_response(204)
        self.cors()
        self.send_header("Content-Length", "0")
        self.end_headers()

    # ---------- 鉴权 ----------
    def auth(self):
        h = self.headers.get("Authorization", "")
        if not h.lower().startswith("bearer "):
            return None
        token = h[7:].strip()
        if not token:
            return None
        for k in self.server.keys:
            if k.get("enabled", True) and k.get("key") == token:
                return k
        return None

    # ---------- 路由 ----------
    def do_GET(self):
        path = self.path.split("?")[0].rstrip("/")
        if path in ("/v1/models", "/models"):
            k = self.auth()
            if not k:
                return self.err(401, "虚拟 Key 无效或缺失", "invalid_api_key")
            data = [{"id": m, "object": "model", "owned_by": "board-gateway"}
                    for m in k.get("models", []) if m != "*"]
            if "*" in k.get("models", []):
                data = [{"id": m, "object": "model", "owned_by": "board-gateway"}
                        for m in self.server.cfg.get("upstreams", {}).keys()]
            return self.reply(200, {"object": "list", "data": data})
        if path in ("/gateway/usage", "/usage"):
            admin = self.headers.get("Authorization", "")[7:].strip()
            expected = admin_key(self.server.cfg)
            if not expected:
                return self.err(503, "未配置管理 Key：请设置环境变量 BOARD_ADMIN_KEY", "admin_key_unset")
            if admin != expected:
                return self.err(401, "需要管理 Key（BOARD_ADMIN_KEY）才能查看用量", "invalid_admin_key")
            with LOCK:
                rows = []
                for k in self.server.keys:
                    kid = key_id(k.get("key", ""))
                    rows.append({
                        "key_id": kid,
                        "project": k.get("project"),
                        "env": k.get("env"),
                        "role": k.get("role"),
                        "models": k.get("models"),
                        "used_today": DAILY.get(kid, 0),
                        "daily_limit": k.get("daily_limit"),
                        "rpm_limit": k.get("rpm_limit"),
                        "enabled": k.get("enabled", True),
                    })
            return self.reply(200, {"date": today(), "keys": rows})
        if path in ("/health", ""):
            return self.reply(200, {"ok": True, "models": list(self.server.cfg.get("upstreams", {}).keys()),
                                    "date": today()})
        return self.err(404, "没有这个接口", "not_found")

    def do_POST(self):
        path = self.path.split("?")[0].rstrip("/")
        if path not in ("/v1/chat/completions", "/chat/completions"):
            return self.err(404, "没有这个接口", "not_found")

        n = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(n) if n else b"{}"
        t0 = time.time()

        k = self.auth()
        if not k:
            self.audit(None, None, 401, t0, 0, "虚拟 Key 无效或缺失")
            return self.err(401, "虚拟 Key 无效或缺失", "invalid_api_key")

        try:
            req = json.loads(raw or b"{}")
        except Exception:
            self.audit(k, None, 400, t0, 0, "请求体不是 JSON")
            return self.err(400, "请求体不是合法 JSON", "invalid_json")

        model = req.get("model") or ""
        up = self.server.cfg.get("upstreams", {}).get(model)
        allow = k.get("models", [])
        if not up or not ("*" in allow or model in allow):
            self.audit(k, model, 403, t0, len(raw), "模型不在该 Key 的白名单")
            return self.err(403, f"Key 无权调用模型 {model}（白名单：{','.join(allow)}）", "model_not_allowed")

        kid = key_id(k["key"])
        now = time.time()
        with LOCK:
            day_used = DAILY.get(kid, 0)
            limit = k.get("daily_limit")
            if isinstance(limit, int) and limit > 0 and day_used >= limit:
                over = ("daily", day_used, limit)
            else:
                over = None
            if not over:
                q = RPM.setdefault(kid, deque())
                while q and now - q[0] > 60:
                    q.popleft()
                rl = k.get("rpm_limit")
                if isinstance(rl, int) and rl > 0 and len(q) >= rl:
                    over = ("rpm", len(q), rl)
        if over:
            kind, used, lim = over
            msg = (f"今日额度已用完（{used}/{lim}），明天自动恢复" if kind == "daily"
                   else f"触发速率上限（{used}/{lim} 次/分钟），请稍后再问")
            self.audit(k, model, 429, t0, len(raw), msg)
            self.send_response(429)
            self.send_header("Retry-After", "60")
            self.send_header("Content-Type", "application/json; charset=utf-8")
            body = json.dumps({"error": {"message": msg, "type": "rate_limit", "code": 429}},
                              ensure_ascii=False).encode("utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.cors()
            self.end_headers()
            self.wfile.write(body)
            return

        # 转发：把模型名换成上游真实名、注入真实 Key（真实 Key 不离开网关）
        payload = dict(req)
        payload["model"] = up.get("upstream_model") or model
        url = up["base_url"].rstrip("/") + "/chat/completions"
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        rq = urllib.request.Request(url, data=data, method="POST")
        rq.add_header("Content-Type", "application/json")
        rq.add_header("Authorization", "Bearer " + upstream_key(up))
        try:
            with urllib.request.urlopen(rq, timeout=up.get("timeout", 30)) as r:
                body = r.read()
                status = r.status
        except urllib.error.HTTPError as e:
            body = e.read() or b'{"error":{"message":"upstream error"}}'
            status = e.code
        except Exception as e:
            self.audit(k, model, 502, t0, len(raw), f"上游不可达：{e}")
            return self.err(502, f"上游不可达（{up['base_url']}）：{e}", "upstream_unreachable")

        usage = {}
        try:
            usage = json.loads(body).get("usage") or {}
        except Exception:
            pass
        with LOCK:
            q = RPM.setdefault(kid, deque())
            q.append(now)
            if status == 200:
                DAILY[kid] = DAILY.get(kid, 0) + 1
        self.audit(k, model, status, t0, len(raw), None, usage=usage)

        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.cors()
        self.send_header("X-Gateway-Project", str(k.get("project", "")))
        self.end_headers()
        self.wfile.write(body)

    # ---------- 审计 ----------
    def audit(self, k, model, status, t0, prompt_bytes, note=None, usage=None):
        rec = {
            "ts": time.strftime("%Y-%m-%dT%H:%M:%S"),
            "key_id": key_id(k["key"]) if k else None,
            "project": (k or {}).get("project"),
            "env": (k or {}).get("env"),
            "role": (k or {}).get("role"),
            "model": model,
            "status": status,
            "latency_ms": int((time.time() - t0) * 1000),
            "prompt_bytes": prompt_bytes,
            "usage": usage or {},
            "note": note,
        }
        try:
            with open(audit_path(self.server.cfg), "a", encoding="utf-8") as f:
                f.write(json.dumps(rec, ensure_ascii=False) + "\n")
        except Exception:
            pass
        flag = "OK " if status == 200 else "!! "
        print(f"[gateway] {flag}{model or '-'} key={rec['key_id']} {rec['project']}/{rec['env']} "
              f"{status} {rec['latency_ms']}ms" + (f" {note}" if note else ""), flush=True)

    def log_message(self, fmt, *args):
        pass


def main():
    cfg = load_json(CFG_PATH)
    if not cfg:
        print(f"[gateway] 缺少配置文件 {CFG_PATH}", flush=True)
        sys.exit(1)
    keys_path = cfg.get("keys_file", "keys.json")
    keys_doc = load_json(os.path.join(BASE, keys_path), {"keys": []})
    keys = keys_doc.get("keys", [])
    restore_daily(cfg, keys)

    host = cfg.get("host", "127.0.0.1")
    port = int(os.environ.get("BOARD_GATEWAY_PORT") or cfg.get("port", 4000))
    srv = ThreadingHTTPServer((host, port), Handler)
    srv.cfg = cfg
    srv.keys = keys
    print(f"[gateway] 已启动 http://{host}:{port}/v1  模型：{', '.join(cfg.get('upstreams', {}).keys())}", flush=True)
    print(f"[gateway] 虚拟 Key 数：{len([k for k in keys if k.get('enabled', True)])}，"
          f"审计目录：{os.path.join(BASE, cfg.get('audit_dir', 'audit'))}", flush=True)
    for k in keys:
        print(f"  - {k.get('project')}/{k.get('env')}/{k.get('role')}  models={k.get('models')}  "
              f"daily={k.get('daily_limit')} rpm={k.get('rpm_limit')}  key_id={key_id(k.get('key',''))}", flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\n[gateway] 已停止", flush=True)


if __name__ == "__main__":
    main()
