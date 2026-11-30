#!/usr/bin/env python3
# Собирает самодостаточные HTML мокапов: шрифты (fontsource, лицензия OFL), базовый CSS и спрайт иконок
# вставляются на место плейсхолдеров в исходниках. «Смесь» перед этим генерируется из mix_helpers.py + mix.css.txt.
#   python3 src/build.py            — все четыре концепта
#   python3 src/build.py mix        — один
# Шрифты скачиваются один раз в src/.fonts/ (в git их нет: около 230 КБ).
import base64, pathlib, subprocess, sys, urllib.request

SRC = pathlib.Path(__file__).resolve().parent
OUT = SRC.parent
FONTS = SRC / '.fonts'
FAMILIES = [('inter', 'Inter', [400, 500, 600, 700]), ('jetbrains-mono', 'JetBrains Mono', [400, 500]), ('source-serif-4', 'Source Serif 4', [600])]
SUBSETS = ['latin', 'cyrillic']
RANGES = {'cyrillic': 'U+0301,U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116',
          'latin': 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215'}


def ensure_fonts() -> None:
    FONTS.mkdir(exist_ok=True)
    for slug, _family, weights in FAMILIES:
        for sub in SUBSETS:
            for w in weights:
                f = FONTS / f'{slug}-{sub}-{w}.woff2'
                if f.exists() and f.stat().st_size > 1000:
                    continue
                url = f'https://cdn.jsdelivr.net/fontsource/fonts/{slug}@latest/{sub}-{w}-normal.woff2'
                with urllib.request.urlopen(url, timeout=60) as r:
                    f.write_bytes(r.read())


def font_css() -> str:
    faces = []
    for slug, family, weights in FAMILIES:
        for sub in SUBSETS:
            for w in weights:
                b64 = base64.b64encode((FONTS / f'{slug}-{sub}-{w}.woff2').read_bytes()).decode()
                faces.append(f"@font-face{{font-family:'{family}';font-style:normal;font-weight:{w};font-display:block;"
                             f"src:url(data:font/woff2;base64,{b64}) format('woff2');unicode-range:{RANGES[sub]};}}")
    return '\n'.join(faces)


def build(name: str) -> None:
    if name == 'mix':
        subprocess.run([sys.executable, str(SRC / 'gen_mix.py'), str(SRC / 'mix.html')], check=True)
    html = (SRC / f'{name}.html').read_text('utf8')
    html = html.replace('<!--FONTS-->', '<style>' + font_css() + '</style>')
    html = html.replace('<!--BASE-->', '<style>' + (SRC / 'base.css').read_text('utf8') + '</style>')
    html = html.replace('<!--SPRITE-->', (SRC / 'sprite.html').read_text('utf8'))
    (OUT / f'{name}.html').write_text(html, 'utf8')
    print(f'{name}.html → {len(html) // 1024} КБ')


if __name__ == '__main__':
    ensure_fonts()
    for n in (sys.argv[1:] or ['codex', 'claude', 'harness', 'mix']):
        build(n)
