# -*- coding: utf-8 -*-
import json, urllib.parse, urllib.request, urllib.error, io, sys
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
BASE = "http://gisserver.tianditu.gov.cn/TDTService/wfs"
UA = {'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      'Accept': 'application/json,text/plain,*/*',
      'Referer': 'http://lbs.tianditu.gov.cn/'}
def get(params, tag, hdr=None):
    url = BASE + "?" + urllib.parse.urlencode(params)
    req = urllib.request.Request(url, headers=hdr or {})
    try:
        with urllib.request.urlopen(req, timeout=90) as r:
            raw = r.read().decode('utf-8', 'replace')
            try:
                d = json.loads(raw)
                print(tag, 'OK matched=', d.get('numberMatched'), 'returned=', d.get('numberReturned'))
            except Exception:
                print(tag, 'NONJSON', raw[:160].replace('\n', ' '))
    except urllib.error.HTTPError as e:
        b = e.read().decode('utf-8', 'replace')
        print(tag, 'HTTP', e.code, ('WAF' if 'CloudWAF' in b else b[150:350].replace('\n', ' ')))
    except Exception as e:
        print(tag, 'ERR', e)
p0 = {"service": "WFS", "version": "2.0.0", "request": "GetFeature",
      "typeNames": "TDTService:LRRL", "outputFormat": "application/json",
      "bbox": "113,22.5,114.5,23.5,EPSG:4326", "count": 2}
get(p0, 'plain-noua')
get(p0, 'plain-ua', UA)
get(dict(p0, CQL_FILTER="GB>=410000 AND GB<420000", resultType='hits'), 'cql-ua', UA)
get(dict(p0, CQL_FILTER="GB>=410000 AND GB<420000", resultType='hits'), 'cql-noua')