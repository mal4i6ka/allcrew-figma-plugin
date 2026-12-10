"""Render Product Radar PNGs with Python, Pillow, rsvg-convert and the Onest variable font.

Install Onest from https://fonts.google.com/specimen/Onest. Run this file from any
working directory, passing --font /path/to/Onest.ttf if fontconfig is unavailable.
To replace the demo, pass --screen path/to/theme-settings.png --crop-height 510
--detail 249 215 760 391 (left, top, right, bottom in source pixels). Use --only 2
to rerender just that slide.
"""
from argparse import ArgumentParser
from functools import lru_cache
from io import BytesIO
from pathlib import Path
import subprocess

from PIL import Image, ImageDraw, ImageFont

OUT = Path(__file__).resolve().parents[1]
ROOT = OUT.parents[1]
PAPER = '#FFF4F3'
INK = '#151311'
YELLOW = '#FFCA38'
RED = '#EE0628'
DIM = '#B9AFA9'
W, H, S = 1080, 1920, 2
M = 72

parser = ArgumentParser(description=__doc__)
parser.add_argument('--font', type=Path)
parser.add_argument('--screen', type=Path, default=Path(__file__).with_name('panel-ru.png'))
parser.add_argument('--crop-height', type=int, default=540)
parser.add_argument('--detail', type=int, nargs=4, default=(575,170,868,276))
parser.add_argument('--only', choices=['1', '2', '3', 'logo'])
parser.add_argument('--out', type=Path, default=OUT)
args = parser.parse_args()
args.out.mkdir(parents=True, exist_ok=True)


def logo(size):
    data = subprocess.check_output(['rsvg-convert', '-w', str(size), '-h', str(size), str(ROOT / 'plugin-ico.svg')])
    return Image.open(BytesIO(data)).convert('RGBA')


@lru_cache(maxsize=None)
def font(size, weight):
    path = args.font
    if not path:
        hits = subprocess.check_output(['fc-list', 'Onest', '-f', '%{file}\\n'], text=True).splitlines()
        if not hits:
            raise SystemExit('Install the Onest variable font or pass --font /path/to/Onest.ttf')
        path = next((x for x in hits if 'Variable' in x or 'wght' in x), hits[0])
    face = ImageFont.truetype(str(path), size * S)
    face.set_variation_by_axes([weight])
    return face


class Poster:
    def __init__(self, background):
        self.im = Image.new('RGB', (W*S, H*S), background)
        self.pen = ImageDraw.Draw(self.im)

    def rect(self, box, color):
        self.pen.rectangle(tuple(round(v*S) for v in box), fill=color)

    def line(self, points, color, width=2):
        self.pen.line([(round(x*S), round(y*S)) for x, y in points], fill=color, width=round(width*S), joint='curve')

    def poly(self, points, color):
        self.pen.polygon([(round(x*S), round(y*S)) for x, y in points], fill=color)

    def text(self, x, y, content, size, weight, color, right=False):
        face = font(size, weight)
        anchor = 'rs' if right else 'ls'
        point = x*S, y*S
        bounds = self.pen.textbbox(point, content, font=face, anchor=anchor)
        if min(bounds[:2]) < 0 or bounds[2] > W*S or bounds[3] > H*S:
            raise ValueError(f'Text leaves poster: {content!r}, {bounds}')
        self.pen.text(point, content, fill=color, font=face, anchor=anchor)

    def header(self, number, ink):
        mark = logo(72*S)
        self.im.paste(mark, (M*S, 56*S), mark)
        self.text(M+91, 104, 'AllCrew Figma Workspace', 36, 650, ink)
        self.text(W-M, 104, f'0{number} / 03', 30, 550, ink, right=True)

    def save(self, name):
        self.im.resize((W,H), Image.Resampling.LANCZOS).save(args.out / name, optimize=True)


def cover():
    p = Poster(INK)
    p.header(1, PAPER)
    for i, line in enumerate(['ИИ-агент', 'в вашем', 'файле Figma']):
        p.text(M-5, 327+128*i, line, 136, 760, PAPER)

    # An exploded axonometric illustration, not a screenshot or a UI mockup.
    def plane(u, v, z):
        return 69+578*u+358*v, 1001-261*u+185*v+z

    def box(u1, v1, u2, v2, z):
        return [plane(u1,v1,z),plane(u2,v1,z),plane(u2,v2,z),plane(u1,v2,z)]

    for z, face, edge in [(216, RED, '#A90923'), (115, YELLOW, '#AD800E'), (0, PAPER, '#CBBEB7')]:
        top = box(0,0,1,1,z)
        a,b,c,d = top
        for i,j in ((b,c),(c,d),(d,a)):
            p.poly([i,j,(j[0],j[1]+12),(i[0],i[1]+12)], edge)
        p.poly(top, face)
        if z == 0:
            # Component anatomy: a drawing, a title, two copy lines, a button.
            p.poly(box(.065,.10,.435,.89,z), INK)
            p.poly([plane(.095,.73,z),plane(.255,.245,z),plane(.319,.52,z),plane(.345,.405,z),plane(.415,.73,z)], YELLOW)
            p.poly(box(.495,.145,.922,.275,z), INK)
            p.poly(box(.495,.39,.88,.435,z), '#77716C')
            p.poly(box(.495,.505,.787,.55,z), '#77716C')
            p.poly(box(.495,.685,.69,.85,z), RED)

    for u,v in [(0,0),(1,0),(1,1),(0,1)]:
        x,y = plane(u,v,0)
        p.rect((x-9,y-9,x+9,y+9),INK)
        p.rect((x-6,y-6,x+6,y+6),PAPER)
    p.text(M, 1530, 'Соберите компонент с Auto Layout', 48, 550, PAPER)
    p.text(M, 1590, 'и привяжите цвет к дизайн-токену.', 48, 550, PAPER)
    p.text(M, 1686, 'Менять макет можно только', 46, 450, DIM)
    p.text(M, 1743, 'с вашего разрешения.', 46, 450, DIM)
    p.line([(M,1815),(W-M,1815)], '#504944')
    p.text(M, 1870, 'Claude Code   /   Codex   /   Cursor', 34, 550, PAPER)
    p.save('01-agent.png')


def demo():
    p = Poster(PAPER)
    p.header(2, INK)
    p.text(M-3, 316, 'Настройки', 120, 740, INK)
    p.text(M-3, 439, 'на русском', 120, 740, INK)
    p.text(M, 529, 'Панель AllCrew Figma Workspace', 43, 500, INK)
    with Image.open(args.screen) as src:
        if not 0 < args.crop_height <= src.height:
            raise ValueError('Crop height must fit the source screenshot')
        shot = src.crop((0,0,src.width,args.crop_height)).convert('RGB')
    left, top, right, bottom = args.detail
    if not (0 <= left < right <= shot.width and 0 <= top < bottom <= shot.height):
        raise ValueError('The enlarged detail must come from the visible screenshot')
    w = W-2*M
    for img, y, limit in [(shot,597,1210),(shot.crop(args.detail),1300,1685)]:
        h = round(w*img.height/img.width)
        if y+h > limit:
            raise ValueError('Select a shorter crop to leave space for the caption')
        p.im.paste(img.resize((w*S,h*S), Image.Resampling.LANCZOS), (M*S,y*S))
    p.text(M, 1258, 'Выбор языка в панели', 39, 650, INK)
    p.text(M, 1770, 'Язык запоминается.', 47, 600, INK)
    p.text(M, 1833, 'Имена слоёв не меняются.', 47, 450, INK)
    p.save('02-settings-ru.png')


def benchmark():
    p = Poster(YELLOW)
    p.header(3, INK)
    p.text(M-4, 321, 'Один файл.', 116, 760, INK)
    p.text(M-4, 439, 'Четыре задачи.', 116, 760, INK)
    p.text(M, 559, 'Агент перечислил страницы, выгрузил', 46, 480, INK)
    p.text(M, 617, 'тему, описал шапку и собрал компонент.', 44, 480, INK)

    # Source: bench/README.md, “Against Figma MCP”, Sonnet row. Shared scale
    # and zero: the coloured lengths encode the actual input token totals.
    top, bottom = 722, 1447
    p.rect((0,top,W,bottom),INK)
    p.text(M, 839, 'Входные токены', 68, 650, PAPER)
    p.text(M, 968, 'Figma MCP (облачный)', 40, 550, PAPER)
    p.text(W-M, 971, '919 тыс.', 53, 650, PAPER, right=True)
    p.rect((M,1002,W-M,1045), '#C8BDB8')
    p.text(M, 1129, 'AllCrew', 40, 550, PAPER)
    p.text(W-M, 1132, '108 тыс.', 53, 650, YELLOW, right=True)
    p.rect((M,1163,M+(W-2*M)*108/919,1206),YELLOW)
    p.line([(M,1261),(W-M,1261)], '#504944')
    p.text(M, 1332, 'Доля пройденных проверок:', 38, 500, DIM)
    p.text(M, 1396, 'Figma MCP 83%   /   AllCrew 100%', 46, 600, PAPER)

    p.text(M, 1553, 'Как считали', 57, 710, INK)
    p.text(M, 1630, 'Claude Sonnet 5.5, один тестовый макет.', 40, 480, INK)
    p.text(M, 1684, 'Для каждой задачи взяли медиану трёх', 40, 480, INK)
    p.text(M, 1738, 'запусков. Чтение из кеша не учитывали.', 40, 480, INK)
    p.line([(M,1815),(W-M,1815)], '#917319')
    p.text(M, 1870, 'Источник: bench/README.md', 35, 600, INK)
    p.save('03-benchmark.png')


if args.only in (None,'logo'):
    logo(1024).save(args.out / 'logo.png', optimize=True)
for index, render in [('1',cover),('2',demo),('3',benchmark)]:
    if args.only in (None,index):
        render()
