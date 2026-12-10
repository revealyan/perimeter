#!/usr/bin/env python3
# Перенос стилей из утверждённого макета (docs/design/v2/mockups/d3-glass/glass.css) в приложение — по правилам, не по
# строкам: правило с продолжением на следующей строке не разрезается. Правки для живого приложения — не здесь, а в
# src/styles/app.css (он подключается последним и переопределяет).
#   python3 apps/web/scripts/sync-styles.py
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
SRC = ROOT / 'docs/design/v2/mockups/d3-glass/glass.css'
OUT = ROOT / 'apps/web/src/styles'
NOTE = {
    'tokens': 'токены: тема, палитры, геометрия (части 0 и 9 макета). Значения — зеркала токенов Figma «Стекло» (docs/design/v2/ds).',
    'base': 'шрифт и база страницы (шрифты — часть 0 макета).',
    'icons': 'иконки — маски (набор «Стекла»; имена те же, что у компонентов icon/… в Figma).',
    'glass': 'компоненты окна: база, сайдбар, центр, колонка карточек, поповеры (части 2–7 и 9 макета).',
    'pages': 'страницы: настройки, доска задач, поиск, база знаний, списки, телефон (части 8, 10+ макета).',
}


def parse(css):
    """Куски верхнего уровня: комментарии и целые правила (строки в кавычках не считаются за скобки)."""
    items, buf, i, n = [], '', 0, len(css)
    while i < n:
        if css.startswith('/*', i):
            j = css.index('*/', i) + 2
            if buf.strip(): items.append(('rule', buf.strip()))
            buf = ''
            items.append(('comment', css[i:j]))
            i = j
        elif css[i] == '{':
            j, depth = i + 1, 1
            while depth:
                c = css[j]
                if c in '"\'':
                    q = c
                    j += 1
                    while css[j] != q:
                        j += 2 if css[j] == '\\' else 1
                elif c == '{': depth += 1
                elif c == '}': depth -= 1
                j += 1
            buf += css[i:j]
            items.append(('rule', buf.strip()))
            buf = ''
            i = j
        else:
            buf += css[i]
            i += 1
    if buf.strip(): items.append(('rule', buf.strip()))
    return items


def main():
    parts = {k: [] for k in NOTE}
    section = 'icons'  # до части 0 в макете — только иконки
    for kind, text in parse(SRC.read_text(encoding='utf-8')):
        if kind == 'comment':
            m = re.search(r'=+\s*(\d+)\.', text)
            if m: section = int(m.group(1))
            continue
        sel = text.split('{', 1)[0].strip()
        if section == 'icons':
            parts['icons'].append(text)
        elif section == 0:
            parts['base' if sel.startswith('@font-face') else 'tokens'].append(text)
        elif section == 1:
            continue  # страница галереи макета — приложению не нужна
        elif 2 <= section <= 7:
            if sel.startswith('html[data-view'): continue
            parts['glass'].append(text)
        elif section == 8:
            parts['pages'].append(text)
        elif section == 9:
            if sel.startswith('[data-theme=') and '[data-palette' in sel: parts['tokens'].append(text)
            elif sel.startswith(('.swgrid', '.swc ', '.swc.', '.wallbg', '.ovw')) or sel in ('.swc', '.ovw', '.wallbg'): continue  # обзорная таблица палитр — только макет
            else: parts['glass'].append(text)
        else:
            parts['pages'].append(text)
    for name, rules in parts.items():
        body = '\n'.join(rules)
        if name == 'base':
            body = body.replace('url(fonts/', 'url(/fonts/')
        head = f'/* Perimeter v2 · «Стекло» — {NOTE[name]} Сгенерировано scripts/sync-styles.py из макета; руками не править. */\n'
        (OUT / f'{name}.css').write_text(head + body + '\n', encoding='utf-8')
        print(f'{name}.css: {len(rules)} правил, {len(body)} символов, скобки {body.count("{")}/{body.count("}")}')


if __name__ == '__main__':
    main()
