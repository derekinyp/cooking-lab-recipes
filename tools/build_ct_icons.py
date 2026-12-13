#!/usr/bin/env python3
"""產生振達廚房 CT 圖示與 og:image（圖示：頂欄同款松綠 #203C35 底、米白 #FFF9E9 字；og:image 維持原配色；Figtree 800、Noto Sans TC 700）。
用法：python3 tools/build_ct_icons.py
輸出：site/static/icons/
"""
from pathlib import Path
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.misc.transform import Transform
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
SRC = Path('/workspace/design-system/fonts/src')
OUT = ROOT / 'site' / 'static' / 'icons'
TMP = Path('/tmp/zd-ct-fonts')

WALNUT = (0x6B, 0x4A, 0x2E)  # og:image 用
BIRCH = (0xFF, 0xFD, 0xF8)  # og:image 用
# 圖示底色與字色：對齊全站頂欄（topbar.css .zd-top background #203c35、color #fff9e9）
ICON_BG = (0x20, 0x3C, 0x35)
ICON_FG = (0xFF, 0xF9, 0xE9)
ICON_BG_HEX = '#203C35'
ICON_FG_HEX = '#FFF9E9'
CANVAS = (0xF6, 0xF1, 0xE7)
BARK = (0x2A, 0x21, 0x1A)
MUTED = (0x54, 0x48, 0x3D)
WALNUT_HEX = '#6B4A2E'
BIRCH_HEX = '#FFFDF8'


def instantiate(src, weight, dest):
    dest.parent.mkdir(parents=True, exist_ok=True)
    font = instancer.instantiateVariableFont(TTFont(str(src)), {'wght': weight})
    # drop variations so Pillow can open
    font.save(str(dest))
    return dest


def load_fonts():
    TMP.mkdir(parents=True, exist_ok=True)
    fig = instantiate(SRC / 'Figtree[wght].ttf', 800, TMP / 'figtree-800.ttf')
    noto = instantiate(SRC / 'NotoSansTC[wght].ttf', 700, TMP / 'noto-sans-tc-700.ttf')
    return fig, noto


def glyph_path(font, ch, scale, tx, ty):
    gs = font.getGlyphSet()
    name = font.getBestCmap()[ord(ch)]
    upem = font['head'].unitsPerEm
    s = scale / upem
    pen = SVGPathPen(gs)
    # font y-up, svg y-down; place origin at (tx, ty) as baseline
    tp = TransformPen(pen, Transform(s, 0, 0, -s, tx, ty))
    gs[name].draw(tp)
    return pen.getCommands()


def text_width(font, text, scale):
    gs = font.getGlyphSet()
    cmap = font.getBestCmap()
    upem = font['head'].unitsPerEm
    s = scale / upem
    w = 0
    for i, ch in enumerate(text):
        g = gs[cmap[ord(ch)]]
        w += g.width * s
    return w


def favicon_svg(fig_path):
    font = TTFont(str(fig_path))
    # 64x64, rounded square; CT optically centered
    size = 64
    letter_h = 30  # cap height in px roughly
    # measure
    w = text_width(font, 'CT', letter_h)
    # add a little tracking between C and T (2px)
    tracking = 1.5
    total = w + tracking
    x0 = (size - total) / 2
    # vertical: cap height is below baseline? Figtree cap height
    os2 = font['OS/2']
    upem = font['head'].unitsPerEm
    cap = os2.sCapHeight / upem * letter_h
    # baseline so caps are vertically centered
    baseline = (size + cap) / 2
    c_w = text_width(font, 'C', letter_h)
    d_c = glyph_path(font, 'C', letter_h, x0, baseline)
    d_t = glyph_path(font, 'T', letter_h, x0 + c_w + tracking, baseline)
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {size} {size}">'
        f'<!-- 振達廚房 CT 圖示：頂欄同款松綠 {ICON_BG_HEX} 底、米白 {ICON_FG_HEX} 字（Figtree 800 轉 path） -->'
        f'<rect width="{size}" height="{size}" rx="14" fill="{ICON_BG_HEX}"/>'
        f'<path fill="{ICON_FG_HEX}" d="{d_c}"/>'
        f'<path fill="{ICON_FG_HEX}" d="{d_t}"/>'
        f'</svg>\n'
    )


def font_obj(path, size):
    return ImageFont.truetype(str(path), size=size)


def draw_ct_mark(img, box, fig_path, radius_ratio=14 / 64, bg=None, fg=None):
    """Draw rounded-square CT mark into `box` (x, y, size) on img（預設 og:image 配色；圖示傳 bg/fg）。"""
    bg = WALNUT if bg is None else bg
    fg = BIRCH if fg is None else fg
    x, y, size = box
    r = int(round(size * radius_ratio))
    overlay = Image.new('RGBA', img.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(overlay)
    d.rounded_rectangle((x, y, x + size, y + size), radius=r, fill=bg + (255,))
    if img.mode != 'RGBA':
        base = img.convert('RGBA')
        base.alpha_composite(overlay)
        img_out = base.convert(img.mode)
        img.paste(img_out)
    else:
        img.alpha_composite(overlay)
    draw = ImageDraw.Draw(img)
    # letter size ~ 47% of box
    fs = int(size * 0.47)
    font = font_obj(fig_path, fs)
    text = 'CT'
    # tracking via manual draw
    bbox_c = font.getbbox('C')
    bbox_t = font.getbbox('T')
    gap = size * 0.02
    w = (bbox_c[2] - bbox_c[0]) + gap + (bbox_t[2] - bbox_t[0])
    h = max(bbox_c[3] - bbox_c[1], bbox_t[3] - bbox_t[1])
    # getbbox includes top bearing
    cx0 = x + (size - w) / 2 - bbox_c[0]
    # vertical center using cap-ish bbox
    cy = y + (size - (bbox_c[3] - bbox_c[1])) / 2 - bbox_c[1]
    draw.text((cx0, cy), 'C', font=font, fill=fg)
    tx = cx0 + (bbox_c[2] - bbox_c[0]) + gap
    draw.text((tx, cy), 'T', font=font, fill=fg)


def square_icon(fig_path, size, rounded=True):
    img = Image.new('RGB', (size, size), ICON_BG)
    if rounded:
        # start transparent and draw rounded rect
        img = Image.new('RGBA', (size, size), (0, 0, 0, 0))
        draw_ct_mark(img, (0, 0, size), fig_path, bg=ICON_BG, fg=ICON_FG)
        return img
    draw_ct_mark(img, (0, 0, size), fig_path, radius_ratio=0, bg=ICON_BG, fg=ICON_FG)
    return img


def og_image(fig_path, noto_path):
    W, H = 1200, 630
    img = Image.new('RGB', (W, H), CANVAS)
    draw = ImageDraw.Draw(img)
    # All key content sits in the center 630×630 so LINE's square crop keeps it.
    mark = 200
    # typography
    name_font = font_obj(noto_path, 72)
    en_font = font_obj(fig_path, 32)
    slogan_font = font_obj(noto_path, 28)
    name = '振達廚房'
    en = "ChenTa's Kitchen"
    slogan = '成就一桌好菜，溫暖全家的胃'

    def tw(font, text):
        b = font.getbbox(text)
        return b[2] - b[0], b[3] - b[1], b

    nw, nh, nb = tw(name_font, name)
    ew, eh, eb = tw(en_font, en)
    sw, sh, sb = tw(slogan_font, slogan)
    gap_mark = 28
    gap_name = 12
    gap_en = 28
    # two 2px lines around slogan, 10px padding
    line_pad = 10
    stack = mark + gap_mark + nh + gap_name + eh + gap_en + sh + line_pad * 2
    top = (H - stack) / 2
    mx = (W - mark) / 2
    draw_ct_mark(img, (int(mx), int(top), mark), fig_path)
    y = top + mark + gap_mark
    draw.text(((W - nw) / 2 - nb[0], y - nb[1]), name, font=name_font, fill=WALNUT)
    y += nh + gap_name
    draw.text(((W - ew) / 2 - eb[0], y - eb[1]), en, font=en_font, fill=MUTED)
    y += eh + gap_en
    # thin walnut lines above/below slogan
    line_w = min(sw + 40, 520)
    lx0 = (W - line_w) / 2
    draw.line((lx0, y, lx0 + line_w, y), fill=WALNUT, width=2)
    y += line_pad
    draw.text(((W - sw) / 2 - sb[0], y - sb[1]), slogan, font=slogan_font, fill=WALNUT)
    y += sh + line_pad
    draw.line((lx0, y, lx0 + line_w, y), fill=WALNUT, width=2)
    return img


def save_ico(pngs, dest):
    # PIL can write ICO from a list of images
    imgs = [p if isinstance(p, Image.Image) else Image.open(p) for p in pngs]
    imgs = [im.convert('RGBA') for im in imgs]
    imgs[0].save(dest, format='ICO', sizes=[(im.width, im.height) for im in imgs], append_images=imgs[1:])


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    fig, noto = load_fonts()
    (OUT / 'favicon.svg').write_text(favicon_svg(fig), encoding='utf-8')

    # apple-touch: full-bleed square (iOS rounds it)
    apple = Image.new('RGB', (180, 180), ICON_BG)
    draw_ct_mark(apple, (0, 0, 180), fig, radius_ratio=0, bg=ICON_BG, fg=ICON_FG)
    apple.save(OUT / 'apple-touch-icon.png', 'PNG')

    icon192 = Image.new('RGB', (192, 192), ICON_BG)
    draw_ct_mark(icon192, (0, 0, 192), fig, radius_ratio=0, bg=ICON_BG, fg=ICON_FG)
    icon192.save(OUT / 'icon-192.png', 'PNG')

    icon512 = Image.new('RGB', (512, 512), ICON_BG)
    draw_ct_mark(icon512, (0, 0, 512), fig, radius_ratio=0, bg=ICON_BG, fg=ICON_FG)
    icon512.save(OUT / 'icon-512.png', 'PNG')

    # favicon pngs
    for s in (32, 48):
        im = square_icon(fig, s, rounded=True)
        im.save(OUT / f'favicon-{s}.png', 'PNG')
    # 16 from 32
    im16 = square_icon(fig, 32, rounded=True).resize((16, 16), Image.Resampling.LANCZOS)
    save_ico([im16, Image.open(OUT / 'favicon-32.png'), Image.open(OUT / 'favicon-48.png')], OUT / 'favicon.ico')

    og = og_image(fig, noto)
    og.save(OUT / 'og-image.png', 'PNG', optimize=True)
    print(f'wrote icons → {OUT}')
    for p in sorted(OUT.iterdir()):
        if p.name.startswith('.'):
            continue
        print(f'  {p.name:24} {p.stat().st_size:7d}')


if __name__ == '__main__':
    main()
