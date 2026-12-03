#!/usr/bin/env python3
"""validate_site.py: stdlib-only site check. HTML parses, local links/src resolve, no external scripts.
Scans the site folders given as arguments (default: site lab apps) that exist. Empty or missing folders pass.
Placeholder written by Byte 4 Dec 2026 SGT; the owner's engineer (Claude) extends it by PR."""
import sys, os
from html.parser import HTMLParser
from urllib.parse import urlparse, unquote

class P(HTMLParser):
    def __init__(self): super().__init__(); self.refs=[]; self.ext_scripts=[]
    def handle_starttag(self, tag, attrs):
        a=dict(attrs)
        for k in ("href","src"):
            v=a.get(k)
            if v: self.refs.append(v)
        if tag=="script" and a.get("src","").startswith(("http://","https://","//")): self.ext_scripts.append(a["src"])

def main():
    roots=[r for r in (sys.argv[1:] or ["site","lab","apps"]) if os.path.isdir(r)]
    errors=0; pages=0
    for root in roots:
        for d,_,fs in os.walk(root):
            for f in fs:
                if not f.lower().endswith((".html",".htm")): continue
                pages+=1; path=os.path.join(d,f)
                p=P()
                try: p.feed(open(path,encoding="utf-8").read())
                except Exception as e: print(f"ERROR {path}: {e}"); errors+=1; continue
                for s in p.ext_scripts: print(f"ERROR {path}: external script {s}"); errors+=1
                for r in p.refs:
                    u=urlparse(r)
                    if u.scheme or r.startswith(("//","#","mailto:","tel:","data:")) or not u.path: continue
                    t=os.path.join(root,unquote(u.path.lstrip("/"))) if u.path.startswith("/") else os.path.join(d,unquote(u.path))
                    if os.path.isdir(t): t=os.path.join(t,"index.html")
                    if not os.path.exists(t): print(f"ERROR {path}: broken link {r}"); errors+=1
    print(f"validate_site: {pages} page(s) in {roots or 'no site folders yet'}, {errors} error(s)")
    return 1 if errors else 0
sys.exit(main())
