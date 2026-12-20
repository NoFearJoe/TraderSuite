#!/usr/bin/env python3
"""Regenerate web/src/i18n/locales/<lang>.json from the Android string resources.

The Android app is the source of the shared UI copy (five languages at key parity). Web-only keys live
in web/src/i18n/web/<lang>.json and win over Android keys of the same name. Run from anywhere:
    python3 web/scripts/import-strings.py
Placeholders stay printf-style (%s, %d, %1$s); plurals become {"one": …, "few": …, "many": …, "other": …}.
"""
import json
import pathlib
import re
import xml.etree.ElementTree as ET

ROOT = pathlib.Path(__file__).resolve().parents[2]
RES = ROOT / "android/features/src/main/res"
OUT = ROOT / "web/src/i18n/locales"
WEB = ROOT / "web/src/i18n/web"
LANGS = {"en": "values", "ru": "values-ru", "de": "values-de", "fr": "values-fr", "it": "values-it"}


def text_of(node):
    # Inner text including any inline markup, then Android's backslash escapes.
    raw = (node.text or "") + "".join(ET.tostring(c, encoding="unicode") for c in node)
    raw = raw.strip()
    if len(raw) >= 2 and raw[0] == '"' and raw[-1] == '"':
        raw = raw[1:-1]
    return re.sub(r"\\(u[0-9a-fA-F]{4}|.)", lambda m: chr(int(m.group(1)[1:], 16)) if m.group(1)[0] == "u" and len(m.group(1)) == 5
                  else {"n": "\n", "t": "\t"}.get(m.group(1), m.group(1)), raw)


def load(lang, folder):
    strings = {}
    for path in sorted((RES / folder).glob("strings*.xml")):
        for node in ET.parse(path).getroot():
            name = node.get("name")
            if node.tag == "string":
                strings[name] = text_of(node)
            elif node.tag == "plurals":
                strings[name] = {item.get("quantity"): text_of(item) for item in node}
    web = WEB / f"{lang}.json"
    if web.exists():
        strings.update(json.loads(web.read_text()))
    return dict(sorted(strings.items()))


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    tables = {lang: load(lang, folder) for lang, folder in LANGS.items()}
    keys = set(tables["en"])
    for lang, table in tables.items():
        missing, extra = keys - set(table), set(table) - keys
        if missing or extra:
            raise SystemExit(f"{lang}: missing {sorted(missing)[:10]} extra {sorted(extra)[:10]}")
        (OUT / f"{lang}.json").write_text(json.dumps(table, ensure_ascii=False, indent=1) + "\n")
    print(f"wrote {len(keys)} keys x {len(tables)} languages")


if __name__ == "__main__":
    main()
