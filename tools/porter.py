#!/usr/bin/env python3
"""Who is porting this game?  Stores the name shown in the web build's "Ported by <name>" credit (guide G7).

The name is whatever the person doing THIS port tells you. It is never guessed, never copied from the guide's
author line, and never carried over from another port. Everything that prints the credit reads it from here.

usage:
  porter.py ask                 prompt on the terminal (for a human at a keyboard)
  porter.py set "Your Name"     store a name the person has just told you (agents: ask them first, see G7)
  porter.py set --none          the person wants NO credit line; builds must then print no byline
  porter.py get                 print the stored name        (exit 1 = never asked, 3 = declined a credit)
  porter.py credit              print the full line: Ported by <name>
  porter.py link "text" "https://..."   optional link shown with the credit (ask the person; never invent one)
  porter.py link --none         remove the link
  porter.py gen-cs <file.cs>    write a C# class PortCredit { Name, Line, HasCredit, LinkText, LinkUrl, HasLink }
  porter.py check <dir> ...     scan source/text files; exit 1 if any "Ported by X" differs from the stored name

The answer is kept in ./porter.json (the project root). Override the location with $PORTER_FILE.
"""
import json
import os
import re
import sys

FILE = os.environ.get("PORTER_FILE", "porter.json")
MAX_LEN = 40
SKIP_DIRS = {".git", "Library", "Temp", "obj", "node_modules", "__pycache__", "Logs", "UserSettings"}
TEXT_EXT = {".cs", ".js", ".jslib", ".html", ".htm", ".json", ".txt", ".xml", ".uxml", ".css", ".tsv"}


def clean(raw):
    name = " ".join(raw.split())
    if not name:
        raise ValueError("the name is empty")
    if len(name) > MAX_LEN:
        raise ValueError("keep it to %d characters or fewer (it is drawn on a small label)" % MAX_LEN)
    if any(ord(c) < 32 or ord(c) == 127 for c in name):
        raise ValueError("control characters are not allowed")
    if "<" in name or ">" in name:
        raise ValueError("'<' and '>' are not allowed (TextMeshPro would read them as rich-text tags)")
    return name


def load():
    try:
        with open(FILE, encoding="utf-8") as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return None


def save(data):
    with open(FILE, "w", encoding="utf-8", newline="\n") as fh:
        json.dump(data, fh, ensure_ascii=False, indent=2)
        fh.write("\n")


def state():
    """-> ('name', str) | ('declined', None) | ('unset', None)"""
    d = load()
    if not d:
        return "unset", None
    if d.get("declined"):
        return "declined", None
    n = d.get("name")
    return ("name", n) if n else ("unset", None)


def need():
    kind, name = state()
    if kind == "unset":
        sys.exit("porter: no name stored yet. Ask the person who is porting, then run:  python3 tools/porter.py set \"<their answer>\"")
    return kind, name


def cmd_ask():
    if not sys.stdin.isatty():
        sys.exit("porter: ask needs a terminal. Agents: put the question to the person, then use  porter.py set \"<answer>\".")
    print('This name appears in the web build as:  "Ported by <your name>"')
    while True:
        raw = input("Name to show (leave empty for no credit line): ")
        if not raw.strip():
            save({"declined": True})
            print("ok - no credit line will be added")
            return
        try:
            name = clean(raw)
        except ValueError as exc:
            print("  " + str(exc))
            continue
        save({"name": name})
        print('ok - credit will read: Ported by %s' % name)
        return


def cmd_set(args):
    if args == ["--none"]:
        save({"declined": True})
        print("ok - no credit line will be added")
        return
    if not args:
        sys.exit("usage: porter.py set \"Your Name\"   |   porter.py set --none")
    try:
        name = clean(" ".join(args))
    except ValueError as exc:
        sys.exit("porter: " + str(exc))
    d = load() or {}
    d.pop("declined", None)
    d["name"] = name
    save(d)
    print("ok - credit will read: Ported by %s" % name)


def cmd_link(args):
    d = load() or {}
    if args == ["--none"]:
        d.pop("link", None)
        save(d)
        print("ok - no link")
        return
    if len(args) != 2:
        sys.exit("usage: porter.py link \"text\" \"https://...\"   |   porter.py link --none")
    text, url = " ".join(args[0].split()), args[1].strip()
    if not text or len(text) > MAX_LEN or "<" in text or ">" in text:
        sys.exit("porter: link text must be 1-%d characters with no '<' or '>'" % MAX_LEN)
    if not re.match(r"^https://[^\s\"<>]+$", url):
        sys.exit("porter: the link must be a plain https:// URL")
    d["link"] = {"text": text, "url": url}
    save(d)
    print("ok - link: %s -> %s" % (text, url))


def cmd_gen_cs(path):
    kind, name = need()
    name = name or ""
    lit = json.dumps(name)          # JSON string escapes are valid C# string-literal escapes
    line = json.dumps("Ported by " + name if name else "")
    lk = (load() or {}).get("link") or {} if kind == "name" else {}
    ltext, lurl = json.dumps(lk.get("text", "")), json.dumps(lk.get("url", ""))
    src = (
        "// Generated by tools/porter.py gen-cs - do not edit; re-run it if the porter changes.\n"
        "// Every on-screen \"Ported by\" credit must read PortCredit.Line (guide G7). Empty means: show no credit.\n"
        "public static class PortCredit\n{\n"
        "    public const string Name = %s;\n"
        "    public const string Line = %s;\n"
        "    public static bool HasCredit { get { return Name.Length > 0; } }\n"
        "    public const string LinkText = %s;\n"
        "    public const string LinkUrl = %s;\n"
        "    public static bool HasLink { get { return LinkUrl.Length > 0; } }\n"
        "}\n" % (lit, line, ltext, lurl)
    )
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(src)
    print("wrote", path)


def cmd_check(dirs):
    kind, name = need()
    pat = re.compile(r"Ported by ([^\r\n<]{1,80})")
    bad = []
    seen = 0
    for root in dirs:
        walker = [(os.path.dirname(root) or ".", [], [os.path.basename(root)])] if os.path.isfile(root) else os.walk(root)
        for dp, dns, fns in walker:
            dns[:] = [d for d in dns if d not in SKIP_DIRS]
            for fn in fns:
                if os.path.splitext(fn)[1].lower() not in TEXT_EXT:
                    continue
                p = os.path.join(dp, fn)
                try:
                    if os.path.getsize(p) > 4_000_000:
                        continue
                    text = open(p, encoding="utf-8").read()
                except (OSError, UnicodeDecodeError):
                    continue
                for m in pat.finditer(text):
                    seen += 1
                    got = m.group(1).strip()
                    if kind == "declined":
                        bad.append((p, got, "no credit was wanted"))
                    elif not (got == name or (got.startswith(name) and not got[len(name)].isalnum())):
                        bad.append((p, got, "expected %r" % name))
    for p, got, why in bad:
        print("MISMATCH %s: 'Ported by %s' (%s)" % (p, got, why))
    print("porter check: %d credit mention(s) scanned, %d mismatch(es)" % (seen, len(bad)))
    return 1 if bad else 0


def main(argv):
    if not argv or argv[0] in ("-h", "--help", "help"):
        print(__doc__)
        return 0
    cmd, rest = argv[0], argv[1:]
    if cmd == "ask":
        cmd_ask()
    elif cmd == "set":
        cmd_set(rest)
    elif cmd == "get":
        kind, name = state()
        if kind == "unset":
            print("porter: no name stored", file=sys.stderr)
            return 1
        if kind == "declined":
            return 3
        print(name)
    elif cmd == "credit":
        kind, name = need()
        if kind == "name":
            print("Ported by " + name)
    elif cmd == "link":
        cmd_link(rest)
    elif cmd == "gen-cs" and len(rest) == 1:
        cmd_gen_cs(rest[0])
    elif cmd == "check" and rest:
        return cmd_check(rest)
    else:
        print(__doc__)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
