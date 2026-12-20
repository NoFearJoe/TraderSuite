#!/usr/bin/env python3
"""Import the website's own strings (web/src/i18n/web/<lang>.json) into the iOS app.

The web features ported to iOS (2026-12-20) reuse the web's copy, already in all five languages.
Keys keep their `web_` names, so a later re-run picks up the web's edits. The script owns a marked
block at the end of each Localizable.strings and the `web_*` plural entries of each
Localizable.stringsdict; everything else in those files is left as it is.

Skipped: the interactive tutorials (not ported yet), web-only chrome (app promo, language/theme
switchers, footer), and any key iOS already defines itself.

Run from anywhere: python3 ios/scripts/import-web-strings.py
"""
import json
from xml.sax.saxutils import escape as xml_escape
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
WEB = ROOT / 'web' / 'src' / 'i18n' / 'web'
APP = ROOT / 'ios' / 'App'
LANGS = ['ru', 'en', 'de', 'fr', 'it']
BEGIN = '/* BEGIN strings imported from the website (ios/scripts/import-web-strings.py) */'
END = '/* END strings imported from the website */'
XML_BEGIN = '\t<!-- BEGIN plurals imported from the website (ios/scripts/import-web-strings.py) -->'
XML_END = '\t<!-- END plurals imported from the website -->'
SKIP_PREFIXES = (
    'web_tutorial', 'web_promo', 'web_language', 'web_theme', 'web_footer', 'web_get_the_app',
    'web_select_instrument', 'web_not_found', 'web_drag',
)


def wanted(key: str) -> bool:
    return key.startswith('web_') and not key.startswith(SKIP_PREFIXES)


def to_ios_format(text: str) -> str:
    # %s / %1$s are C strings to Foundation: Swift Strings go through %@.
    return re.sub(r'%(\d+\$)?s', lambda m: '%' + (m.group(1) or '') + '@', text)


def escape(text: str) -> str:
    return text.replace('\\', '\\\\').replace('"', '\\"').replace('\n', '\\n')


def existing_keys(strings: str) -> set[str]:
    return set(re.findall(r'^"([^"]+)"\s*=', strings, flags=re.M))


def main() -> None:
    for lang in LANGS:
        source = json.loads((WEB / f'{lang}.json').read_text(encoding='utf-8'))
        strings_path = APP / f'{lang}.lproj' / 'Localizable.strings'
        dict_path = APP / f'{lang}.lproj' / 'Localizable.stringsdict'

        text = strings_path.read_text(encoding='utf-8')
        if BEGIN in text:
            text = text[:text.index(BEGIN)].rstrip() + '\n'
        own = existing_keys(text)
        xml = dict_path.read_text(encoding='utf-8')
        if XML_BEGIN in xml:
            xml = xml[:xml.index(XML_BEGIN)] + xml[xml.index(XML_END) + len(XML_END) + 1:]
        own |= set(re.findall(r'^\t<key>([^<]+)</key>', xml, flags=re.M))
        plural_xml = []
        lines = []
        count = 0
        for key in sorted(source):
            value = source[key]
            if not wanted(key) or key in own:
                continue
            if isinstance(value, dict):
                forms = ''.join(
                    f'\t\t\t<key>{form}</key>\n\t\t\t<string>{xml_escape(to_ios_format(form_text))}</string>\n'
                    for form, form_text in value.items()
                )
                plural_xml.append(
                    f'\t<key>{key}</key>\n\t<dict>\n'
                    '\t\t<key>NSStringLocalizedFormatKey</key>\n\t\t<string>%#@value@</string>\n'
                    '\t\t<key>value</key>\n\t\t<dict>\n'
                    '\t\t\t<key>NSStringFormatSpecTypeKey</key>\n\t\t\t<string>NSStringPluralRuleType</string>\n'
                    '\t\t\t<key>NSStringFormatValueTypeKey</key>\n\t\t\t<string>d</string>\n'
                    f'{forms}\t\t</dict>\n\t</dict>\n'
                )
            else:
                lines.append(f'"{key}" = "{escape(to_ios_format(value))}";')
            count += 1

        text = text.rstrip() + '\n\n' + BEGIN + '\n' + '\n'.join(lines) + '\n' + END + '\n'
        strings_path.write_text(text, encoding='utf-8')
        tail = xml.rindex('</dict>')
        xml = xml[:tail] + XML_BEGIN + '\n' + ''.join(plural_xml) + XML_END + '\n' + xml[tail:]
        dict_path.write_text(xml, encoding='utf-8')
        print(f'{lang}: {count} keys')


if __name__ == '__main__':
    main()
