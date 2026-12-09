# -*- coding: utf-8 -*-
"""probe_drive.py — 天地图驾车规划 API 探测（密钥仅本地使用，不入库不入前端）"""
import io, json, os, sys, urllib.parse, urllib.request, urllib.error
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
KEY = open(os.path.join(os.path.dirname(__file__), '..', 'config', 'tianditu_key.txt'), encoding='utf-8').read().strip()
# 武汉洪山 → 东莞（本厂）
postStr = json.dumps({"orig": "114.3419,30.4999", "dest": "113.7518,23.0207", "style": "0"}, separators=(',', ':'))
url = 'http://api.tianditu.gov.cn/drive?' + urllib.parse.urlencode({'postStr': postStr, 'type': 'search', 'tk': KEY})
try:
    with urllib.request.urlopen(url, timeout=60) as r:
        raw = r.read().decode('utf-8', 'replace')
except urllib.error.HTTPError as e:
    raw = 'HTTP %d BODY: %s' % (e.code, e.read().decode('utf-8', 'replace')[:600])
print(raw[:1500])
print('...LEN', len(raw))