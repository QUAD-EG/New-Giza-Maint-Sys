#!/usr/bin/env python3
"""Local pricing office server (stdlib only). Binds 127.0.0.1."""
import argparse
import glob
import json
import os
import re
import tempfile
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
STATIC = os.path.join(HERE, "static")
PRICING = os.path.join(ROOT, "company", "pricing.json")
MAX_BODY = 1024 * 1024
ID_RE = re.compile(r"^[a-z0-9]+(-[a-z0-9]+)*$")
MIME = {".html": "text/html; charset=utf-8", ".js": "application/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8",
        ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon"}


def isnum(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def validate(d):
    errs = []
    if not isinstance(d, dict):
        return ["body must be a JSON object"]
    seen = set()
    for key in ("services", "addons"):
        items = d.get(key)
        if not isinstance(items, list):
            errs.append(f"{key} must be a list")
            continue
        for i, it in enumerate(items):
            p = f"{key}[{i}]"
            if not isinstance(it, dict):
                errs.append(f"{p} must be an object")
                continue
            iid = it.get("id")
            if not isinstance(iid, str) or not ID_RE.match(iid):
                errs.append(f"{p}.id invalid")
            elif iid in seen:
                errs.append(f"{p}.id duplicate: {iid}")
            else:
                seen.add(iid)
            if it.get("pricing_type") not in ("fixed", "custom", "percent"):
                errs.append(f"{p}.pricing_type must be fixed, custom or percent")
            if it.get("pricing_type") == "percent" and not (isnum(it.get("percent")) and it.get("percent") >= 0):
                errs.append(f"{p}.percent must be a number >= 0")
            for f in ("listed_price", "min_price", "duration_days"):
                v = it.get(f)
                if v is not None and not (isnum(v) and v >= 0):
                    errs.append(f"{p}.{f} must be null or number >= 0")
            lp, mp = it.get("listed_price"), it.get("min_price")
            if isnum(lp) and isnum(mp) and mp > lp:
                errs.append(f"{p}.min_price must be <= listed_price")
            if not isinstance(it.get("active"), bool):
                errs.append(f"{p}.active must be boolean")
            n = it.get("name_ar")
            if not isinstance(n, str) or not n.strip():
                errs.append(f"{p}.name_ar must be a non-empty string")
    dr = d.get("discount_rules")
    if not isinstance(dr, dict):
        errs.append("discount_rules must be an object")
    else:
        a, b = dr.get("max_discount_pct_without_approval"), dr.get("max_total_discount_pct")
        ok = True
        for k, v in (("max_discount_pct_without_approval", a), ("max_total_discount_pct", b)):
            if not (isnum(v) and 0 <= v <= 100):
                errs.append(f"discount_rules.{k} must be a number 0..100")
                ok = False
        if ok and a > b:
            errs.append("max_discount_pct_without_approval must be <= max_total_discount_pct")
        r = dr.get("rules_ar")
        if not isinstance(r, list) or not all(isinstance(x, str) for x in r):
            errs.append("discount_rules.rules_ar must be a list of strings")
    return errs


def waiting():
    out = []
    base = os.path.join(ROOT, "projects")
    paths = glob.glob(os.path.join(base, "*", "finance", "stage.json")) + \
        glob.glob(os.path.join(base, "*", "sales", "stage.json"))
    for p in sorted(paths):
        try:
            with open(p, encoding="utf-8") as f:
                s = json.load(f)
        except (OSError, ValueError):
            continue
        if not isinstance(s, dict) or s.get("status") != "needs_approval":
            continue
        parts = os.path.relpath(p, base).split(os.sep)
        out.append({"project": parts[0], "agent": s.get("agent", parts[1]),
                    "approval_reason": s.get("approval_reason"),
                    "summary_ar": s.get("summary_ar"),
                    "path": "projects/" + "/".join(parts)})
    return out


AGENT_IDS = ["intake", "finance", "orchestrator", "requirements", "uiux", "architecture", "database",
             "backend", "frontend", "review", "qa", "devops", "sales", "account-manager", "monitoring"]


def agents():
    titles = {}
    try:
        with open(os.path.join(ROOT, "docs", "JOB-DESCRIPTIONS.md"), encoding="utf-8") as f:
            for m in re.finditer(r"^##\s+\d+\.\s+(\S+)\s+—\s+(.+?)\s*$", f.read(), re.M):
                titles[m.group(1)] = m.group(2)
    except OSError:
        pass
    base = os.path.join(ROOT, "projects")
    out = []
    for aid in AGENT_IDS:
        best = None
        for p in glob.glob(os.path.join(base, "*", aid, "stage.json")):
            try:
                mt = os.path.getmtime(p)
                if best and mt <= best[0]:
                    continue
                with open(p, encoding="utf-8") as f:
                    s = json.load(f)
            except (OSError, ValueError):
                continue
            if isinstance(s, dict):
                best = (mt, p, s)
        item = {"id": aid, "title_ar": titles.get(aid, aid), "status": "idle", "project": None,
                "summary_ar": None, "approval_reason": None, "updated": None}
        if best:
            mt, p, s = best
            item.update(status=s.get("status") or "idle", project=os.path.relpath(p, base).split(os.sep)[0],
                        summary_ar=s.get("summary_ar"), approval_reason=s.get("approval_reason"),
                        updated=datetime.fromtimestamp(mt, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"))
        out.append(item)
    return out


class H(BaseHTTPRequestHandler):
    def send(self, code, body, ctype="application/json; charset=utf-8"):
        if not isinstance(body, bytes):
            body = json.dumps(body, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path == "/api/pricing":
            try:
                with open(PRICING, encoding="utf-8") as f:
                    return self.send(200, json.load(f))
            except (OSError, ValueError) as e:
                return self.send(500, {"errors": [f"cannot read pricing: {e}"]})
        if path == "/api/waiting":
            return self.send(200, waiting())
        if path == "/api/agents":
            return self.send(200, agents())
        if path.startswith("/api/"):
            return self.send(404, {"errors": ["not found"]})
        rel = "index.html" if path == "/" else path.lstrip("/")
        full = os.path.realpath(os.path.join(STATIC, rel))
        if "\x00" in rel or not full.startswith(os.path.realpath(STATIC) + os.sep) or not os.path.isfile(full):
            return self.send(404, {"errors": ["not found"]})
        with open(full, "rb") as f:
            self.send(200, f.read(), MIME.get(os.path.splitext(full)[1].lower(), "application/octet-stream"))

    def do_PUT(self):
        if self.path.split("?", 1)[0] != "/api/pricing":
            return self.send(404, {"errors": ["not found"]})
        try:
            n = int(self.headers.get("Content-Length", ""))
        except ValueError:
            return self.send(400, {"errors": ["Content-Length required"]})
        if n < 0 or n > MAX_BODY:
            return self.send(413, {"errors": ["body too large (max 1 MB)"]})
        try:
            data = json.loads(self.rfile.read(n).decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            return self.send(400, {"errors": ["invalid JSON"]})
        errs = validate(data)
        if errs:
            return self.send(400, {"errors": errs})
        data["updated_at"] = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        try:
            fd, tmp = tempfile.mkstemp(dir=os.path.dirname(PRICING), suffix=".tmp")
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump(data, f, ensure_ascii=False, indent=2)
                f.write("\n")
            os.replace(tmp, PRICING)
        except OSError as e:
            return self.send(500, {"errors": [f"write failed: {e}"]})
        self.send(200, data)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8765)
    a = ap.parse_args()
    print(f"Serving on http://127.0.0.1:{a.port}")
    ThreadingHTTPServer(("127.0.0.1", a.port), H).serve_forever()
