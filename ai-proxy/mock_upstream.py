"""
本地假上游（仅用于联调/自测，不是产品代码）。
模拟一个 OpenAI 兼容的模型服务，用来在没有真实 Key 的情况下验证：
  看板页面 → LiteLLM 网关 → 上游模型 这条链路是否通、鉴权头是否被网关替换、CORS 是否放行。

启动： python mock_upstream.py [端口，默认 4010]
接口： POST /v1/chat/completions
"""
import json
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 4010
CALLS = []


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def _send(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "*")
        self.send_header("Access-Control-Allow-Methods", "POST, OPTIONS")
        self.end_headers()

    def do_POST(self):
        n = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(n) if n else b"{}"
        try:
            req = json.loads(raw or b"{}")
        except Exception:
            req = {}
        auth = self.headers.get("Authorization", "")
        CALLS.append({"t": time.time(), "auth": auth, "model": req.get("model")})
        print(f"[mock] 收到调用 model={req.get('model')} auth={auth[:18]}... 累计 {len(CALLS)} 次", flush=True)
        # 返回不含任何数字的文本，确保看板的“数字白名单”校验能通过（无数字即视为无幻觉）
        content = (
            "（本地网关联调回答）事实包已收到：看板的份额、TCO、风险与淘汰原因以规则版计算结果为准。"
            "这句话由本地假上游返回，用于验证网关链路，不代表真实模型输出。"
        )
        self._send(200, {
            "id": "chatcmpl-mock",
            "object": "chat.completion",
            "created": int(time.time()),
            "model": req.get("model") or "mock",
            "choices": [{
                "index": 0,
                "message": {"role": "assistant", "content": content},
                "finish_reason": "stop",
            }],
            "usage": {"prompt_tokens": 100, "completion_tokens": 50, "total_tokens": 150},
        })

    def do_GET(self):
        # 给一个极简健康检查/计数查询，便于验证请求确实经过了上游
        if self.path.startswith("/stats"):
            self._send(200, {"calls": len(CALLS), "last": CALLS[-1] if CALLS else None})
        else:
            self._send(404, {"error": "not found"})

    def log_message(self, fmt, *args):
        pass


if __name__ == "__main__":
    print(f"[mock] OpenAI 兼容假上游已启动 http://127.0.0.1:{PORT}/v1/chat/completions", flush=True)
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
