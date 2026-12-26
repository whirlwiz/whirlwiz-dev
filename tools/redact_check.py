#!/usr/bin/env python3
"""redact_check.py - pre-push redaction check for whirlwiz's repos (personal-ops, grok-bot-team).

Rules (all text files under --root, read-only):
  name      real name or name-based handles (use the moniker `whirlwiz`; Gmail handles -> [main Gmail] / [shopping Gmail])
  email     any email address (allowed: noreply github addresses, example.com, [redacted])
  phone     Singapore 8-digit and international phone numbers
  nric      NRIC / FIN pattern
  booking   booking, order, invoice and e-ticket codes
  card      card numbers (Luhn) and "ending 1234" style card hints
  secret    tokens, API keys, password assignments
  work      work keywords (generic list; extend in redact_config.json). Warning only, so guardrail text can say "no work".
  amount    money amounts, only in paths listed under "no_amounts" in redact_config.json
  identity  (--git-identity) git author/committer must be whirlwiz or a noreply address
  schema    status/*.json must follow the status schema (short titles, enum results, learning line)

Exit code 0 = clean (warnings allowed), 1 = at least one error. Matches are masked in output.
Usage: python3 redact_check.py [--root DIR] [--config FILE] [--exclude GLOB ...] [--all-tracked] [--git-identity] [--json] [PATH ...]
"""
import argparse, fnmatch, json, os, re, subprocess, sys

HERE = os.path.dirname(os.path.abspath(__file__))
SELF_SKIP = {"redact_check.py", "redact_config.json"}  # the rules live in these two files
DEFAULT_EXCLUDES = [".git/*", "*/.git/*", "__pycache__/*", "*/__pycache__/*", "*.png", "*.jpg", "*.jpeg", "*.gif", "*.pdf", "*.zip"]

def _j(*p):  # assemble strings at runtime so this file never contains a literal match for its own rules
    return "".join(p)

NAME_PATTERNS = [r"jen[\s_.\-]?way", r"choo[\s_.\-]?jen", r"\bjen[\s_.\-]?w\b"]
GMAIL_WARN = [r"shooting[\s_.\-]?star"]
EMAIL = re.compile(r"[A-Za-z0-9._%+\-]+@[A-Za-z0-9\-]+(?:\.[A-Za-z0-9\-]+)*\.[A-Za-z]{2,}")
EMAIL_ALLOW = re.compile(r"(@users\.noreply\.github\.com|@example\.(com|org)|@notify\.cloudflare\.com)$", re.I)
PHONE_SG = re.compile(r"(?<![\w.])(?:\+?65[\s\-]?)?[3689]\d{3}[\s\-]?\d{4}(?![\w])")
PHONE_INTL = re.compile(r"(?<![\w])\+\d{1,3}[\s\-]?\(?\d{2,4}\)?[\s\-]?\d{3,4}[\s\-]?\d{3,4}(?!\d)")
NRIC = re.compile(r"\b[STFGM]\d{7}[A-Z]\b", re.I)
BOOK_KEY = re.compile(r"(booking|confirmation|reference|\bref\b\.?|pnr|record locator|reservation|e-?ticket|order|invoice|receipt)\s*(?:code|no\.?|number|#|id)?\s*[:#=\-]?\s*", re.I)
BOOK_TOKEN = re.compile(r"\b([A-Z0-9]{6,10})\b")
ETICKET = re.compile(r"\b\d{3}-?\d{10}\b")
ORDER_ID = re.compile(r"#?\b\d{6}(?=[A-Z0-9]{0,9}[A-Z])[A-Z0-9]{8,10}\b")
INVOICE = re.compile(r"\b[A-Z]{2,6}[-_]INV[-_][A-Z0-9\-]{4,}\b|\bINV[-_][A-Z0-9\-]{4,}\b")
CARD = re.compile(r"(?<![\d/=])(?:\d[ \-]?){13,19}(?!\d)")
CARD_HINT = re.compile(r"(card|visa|mastercard|amex|dbs|ocbc|uob|citi|hsbc)[^\n]{0,24}?(?:ending|\.\.\.|\*{2,}|x{2,}|•+)\s*\d{4}\b", re.I)
SECRET = [re.compile(r"gh[pousr]_[A-Za-z0-9]{20,}"), re.compile(r"github_pat_[A-Za-z0-9_]{20,}"), re.compile(r"sk-[A-Za-z0-9_\-]{20,}"),
          re.compile(r"(?i)(password|passwd|pwd|api[_ -]?key|secret|token)\s*[:=]\s*[^\s\[\]<>]{6,}"),
          re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----")]
AMOUNT = re.compile(r"(?:S\$|SGD\s?|US\$|USD\s?|\$)\s?\d[\d,]*(?:\.\d+)?")
DEFAULT_WORK = [_j("chief of ", "work"), _j("work ", "calendar"), _j("work ", "email"), _j("work ", "laptop"), _j("civil ", "servant"), _j("statutory ", "board"), _j("ministry ", "of"), _j("agency ", "name"), _j("public-", "service")]
DEFAULT_WORK_ALLOW = [r"Will \| Chief of Work", r"(?i)no work", r"(?i)never discuss his work", r"(?i)work (or|and) public-service", r"(?i)work content", r"(?i)work information", r"(?i)work topics", r"(?i)work detail redacted", r"(?i)\(work\)", r"(?i)redirect to Will", r"(?i)never handle work", r"(?i)anti-jobs"]
SCHEMA_KEYS = {"bot", "run", "at_sgt", "result", "next_sgt", "waiting_on_him", "handoffs_open", "learning"}

def luhn(s):
    d = [int(c) for c in re.sub(r"\D", "", s)]
    if not 13 <= len(d) <= 19: return False
    t = 0
    for i, x in enumerate(reversed(d)):
        if i % 2: x *= 2; x -= 9 if x > 9 else 0
        t += x
    return t % 10 == 0

def mask(s):
    return s[:2] + "*" * max(1, min(len(s) - 2, 6)) if len(s) > 2 else "**"

def load_config(path):
    cfg = {"work_keywords": DEFAULT_WORK, "work_allow_lines": DEFAULT_WORK_ALLOW, "no_amounts": [], "allow": [], "extra_name_patterns": [], "allow_emails": []}
    p = path or os.path.join(HERE, "redact_config.json")
    if os.path.exists(p):
        with open(p, encoding="utf-8") as f: cfg.update(json.load(f))
    return cfg

def scan_text(rel, text, cfg):
    hits = []  # (severity, rule, line, masked)
    allow = [re.compile(a) for a in cfg["allow"]]
    work_allow = [re.compile(a) for a in cfg["work_allow_lines"]]
    names = [re.compile(p, re.I) for p in NAME_PATTERNS + cfg["extra_name_patterns"]]
    gm = [re.compile(p, re.I) for p in GMAIL_WARN]
    work = [re.compile(re.escape(k), re.I) for k in cfg["work_keywords"]]
    no_amt = any(fnmatch.fnmatch(rel, g) for g in cfg["no_amounts"])
    allow_emails = {e.lower() for e in cfg.get("allow_emails", [])}
    for n, line in enumerate(text.split("\n"), 1):
        if any(a.search(line) for a in allow): continue
        for r in names:
            for m in r.finditer(line): hits.append(("error", "name", n, mask(m.group())))
        for r in gm:
            for m in r.finditer(line): hits.append(("warn", "name", n, mask(m.group()) + " (handle: use [Carousell Gmail])"))
        for m in EMAIL.finditer(line):
            if not (EMAIL_ALLOW.search(m.group()) or m.group().lower() in allow_emails): hits.append(("error", "email", n, mask(m.group())))
        for r in (PHONE_SG, PHONE_INTL):
            for m in r.finditer(line):
                if m.group().strip(): hits.append(("error", "phone", n, mask(m.group())))
        for m in NRIC.finditer(line): hits.append(("error", "nric", n, mask(m.group())))
        for m in BOOK_KEY.finditer(line):
            tail = line[m.end(): m.end() + 24]
            t = BOOK_TOKEN.match(tail.strip())
            if t and t.group(1) == t.group(1).upper() and (any(c.isdigit() for c in t.group(1)) or (t.group(1).isalpha() and len(t.group(1)) == 6)):
                hits.append(("error", "booking", n, mask(t.group(1))))
        for r in (ETICKET, ORDER_ID, INVOICE):
            for m in r.finditer(line): hits.append(("error", "booking", n, mask(m.group())))
        for m in CARD.finditer(line):
            if luhn(m.group()): hits.append(("error", "card", n, mask(m.group())))
        for m in CARD_HINT.finditer(line): hits.append(("error", "card", n, mask(m.group())))
        for r in SECRET:
            for m in r.finditer(line): hits.append(("error", "secret", n, mask(m.group())))
        if not any(w.search(line) for w in work_allow):
            for r in work:
                for m in r.finditer(line): hits.append(("warn", "work", n, mask(m.group())))
        if no_amt:
            for m in AMOUNT.finditer(line): hits.append(("error", "amount", n, mask(m.group())))
    return hits

def check_schema(rel, text):
    if not (rel.startswith("status/") and rel.endswith(".json")) or os.path.basename(rel) in ("schema.json", "schedule.json"): return []
    try: d = json.loads(text)
    except Exception: return [("error", "schema", 1, "invalid JSON")]
    out = []
    if set(d) - SCHEMA_KEYS: out.append(("error", "schema", 1, "unknown keys: " + ",".join(sorted(set(d) - SCHEMA_KEYS))))
    if d.get("result") not in ("ok", "quiet", "failed"): out.append(("error", "schema", 1, "result must be ok|quiet|failed"))
    for k in ("waiting_on_him", "handoffs_open"):
        for it in d.get(k, []) or []:
            for v in (it.values() if isinstance(it, dict) else [it]):
                if isinstance(v, str) and len(v) > 60: out.append(("error", "schema", 1, k + " text over 60 characters"))
    for it in d.get("learning", []) or []:
        if not isinstance(it, dict) or set(it) - {"plan", "percent", "next", "due"}:
            out.append(("error", "schema", 1, "learning item needs only plan, percent, next, due")); continue
        if not isinstance(it.get("percent"), int) or isinstance(it.get("percent"), bool) or not 0 <= it["percent"] <= 100:
            out.append(("error", "schema", 1, "learning percent must be an integer 0-100"))
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", str(it.get("due", ""))):
            out.append(("error", "schema", 1, "learning due must be YYYY-MM-DD"))
        for k in ("plan", "next"):
            if not isinstance(it.get(k), str) or not it.get(k) or len(it[k]) > 60:
                out.append(("error", "schema", 1, "learning " + k + " must be 1 to 60 characters"))
    return out

def git_identity(root):
    hits = []
    def run(*a):
        try: return subprocess.run(["git", "-C", root] + list(a), capture_output=True, text=True).stdout.strip()
        except Exception: return ""
    ids = set(run("log", "--format=%an|%ae|%cn|%ce").split("\n")) - {""}
    ids.add("|".join([run("config", "user.name"), run("config", "user.email")] * 2))
    for i in ids:
        for f in i.split("|"):
            if not f: continue
            if "@" in f:
                if not re.search(r"@users\.noreply\.github\.com$", f): hits.append(("error", "identity", 0, "non-noreply email in git identity"))
            elif f.lower() != "whirlwiz": hits.append(("error", "identity", 0, "git name is not whirlwiz: " + mask(f)))
    return hits

def tracked(root):
    out = subprocess.run(["git", "-C", root, "ls-files", "-z", "--cached", "--others", "--exclude-standard"], capture_output=True)
    return [p for p in out.stdout.decode().split("\0") if p]

def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("paths", nargs="*"); ap.add_argument("--root", default="."); ap.add_argument("--config")
    ap.add_argument("--exclude", action="append", default=[]); ap.add_argument("--all-tracked", action="store_true")
    ap.add_argument("--git-identity", action="store_true"); ap.add_argument("--json", action="store_true")
    a = ap.parse_args(argv)
    root = os.path.abspath(a.root); cfg = load_config(a.config)
    if a.all_tracked: files = tracked(root)
    elif a.paths:
        files = []
        for p in a.paths:
            ap_ = os.path.abspath(p)
            if os.path.isdir(ap_): files += [os.path.relpath(os.path.join(d, f), root) for d, _, fs in os.walk(ap_) for f in fs]
            else: files.append(os.path.relpath(ap_, root))
    else: files = [os.path.relpath(os.path.join(d, f), root) for d, _, fs in os.walk(root) for f in fs]
    excl = DEFAULT_EXCLUDES + a.exclude + cfg.get("exclude", [])
    results = []; scanned = 0
    for rel in sorted(files):
        rel = rel.replace(os.sep, "/")
        if os.path.basename(rel) in SELF_SKIP or any(fnmatch.fnmatch(rel, g) for g in excl): continue
        full = os.path.join(root, rel)
        if os.path.isdir(full): continue
        try:
            with open(full, "rb") as fh: raw = fh.read()
            if b"\0" in raw: continue
            text = raw.decode("utf-8", "replace")
        except OSError: continue
        scanned += 1
        for sev, rule, ln, m in scan_text(rel, text, cfg) + check_schema(rel, text): results.append((sev, rule, rel, ln, m))
    if a.git_identity:
        for sev, rule, ln, m in git_identity(root): results.append((sev, rule, "(git identity)", ln, m))
    errs = [r for r in results if r[0] == "error"]; warns = [r for r in results if r[0] == "warn"]
    if a.json: print(json.dumps({"scanned": scanned, "errors": len(errs), "warnings": len(warns), "hits": results}, indent=1))
    else:
        for sev, rule, rel, ln, m in results: print(f"{sev.upper():5} {rule:8} {rel}:{ln}  {m}")
        print(f"redact_check: {scanned} files scanned, {len(errs)} error(s), {len(warns)} warning(s)")
    return 1 if errs else 0

if __name__ == "__main__":
    sys.exit(main())
