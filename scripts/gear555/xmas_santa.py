"""Christmas 2026: add the Santa Hat (G587) to the Gear 555 market art without rebuilding the catalogue:
its thumb cell in gear-thumbs.png, its try-on cells (boy and girl), and the NFT images (square PNG + animated GIF
with falling snow) in scripts/nft/assets/. Needs hat-santa in art.json first (scripts/xmas_add_hat.py).
"""
import json, os, random
from PIL import Image, ImageChops

REPO = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..'))
art = json.load(open(os.path.join(REPO, 'app/src/engine/art.json')))
R, H = art['atlas']['rects'], art['actors']['hats']
HEAD = art['actors']['miner']['head']['idle'][0]
A = Image.open(os.path.join(REPO, 'app/assets/pixel/atlas.png')).convert('RGBA')
MK = os.path.join(REPO, 'app/assets/market')
CELL, TW, TH, COLS = 40, 40, 56, 24
IDX = 586  # first free cell after G586


def crop(n):
    x, y, w, h = R[n][:4]
    return A.crop((x, y, x + w, y + h))


def tint(img, hexcol):
    c = tuple(int(hexcol[i:i + 2], 16) for i in (1, 3, 5))
    f = Image.new('RGBA', img.size, (*c, 255))
    f.putalpha(img.getchannel('A'))
    return f


def miner(hat, sex, fit='#2f5fd0', pick='#c9c9c9'):
    cv = Image.new('RGBA', (40, 40), (0, 0, 0, 0))
    for l in ['base', 'fit', 'fit-shade', 'hat', 'pick', 'pick-shade']:
        if l == 'hat':
            cv.alpha_composite(crop(hat), (10 + HEAD[0] - H[hat]['ax'], 12 + HEAD[1] - H[hat]['ay']))
        elif l == 'fit':
            cv.alpha_composite(tint(crop('miner-idle-0-fit'), fit), (10, 12))
        elif l == 'pick':
            cv.alpha_composite(tint(crop('miner-idle-0-pick'), pick), (10, 12))
        elif l == 'base' and sex == 'f':
            cv.alpha_composite(crop('minerf-idle-0-base'), (10, 12))
        else:
            cv.alpha_composite(crop(f'miner-idle-0-{l}'), (10, 12))
    return cv


def place(sheet, idx, w, h, img):
    x, y = (idx % COLS) * w, (idx // COLS) * h
    sheet.paste((0, 0, 0, 0), (x, y, x + w, y + h))
    sheet.alpha_composite(img, (x, y))


# try-on: line the composed miner up with the shipped Yellow Hardhat cell (G003, cell 2)
for sex in ('m', 'f'):
    p = os.path.join(MK, f'gear-tryon-{sex}.png')
    sheet = Image.open(p).convert('RGBA')
    ref = sheet.crop((2 * TW, 0, 3 * TW, TH))
    yellow = miner('hat-yellow', sex)
    best = min(((ox, oy) for ox in range(-4, 5) for oy in range(0, 24)),
               key=lambda o: sum(ImageChops.difference(ref, (lambda c: (c.alpha_composite(yellow, o), c)[1])(Image.new('RGBA', (TW, TH)))).convert('L').getdata()))
    cv = Image.new('RGBA', (TW, TH))
    cv.alpha_composite(miner('hat-santa', sex), best)
    place(sheet, IDX, TW, TH, cv)
    sheet.save(p, optimize=True)
    print('try-on', sex, 'offset', best)

# thumb: the hat at 2x on a dark silhouette head, like the other hats
p = os.path.join(MK, 'gear-thumbs.png')
sheet = Image.open(p).convert('RGBA')
ref = sheet.crop((0, 0, CELL, CELL))  # G001 Red Hardhat: copy its silhouette (the dark pixels)
sil = Image.new('RGBA', (CELL, CELL))
for y in range(CELL):
    for x in range(CELL):
        px = ref.getpixel((x, y))
        if px[3] and max(px[:3]) < 90:
            sil.putpixel((x, y), px)
hat = crop('hat-santa')
big = hat.resize((hat.width * 2, hat.height * 2), Image.NEAREST)
cv = sil.copy()
# sit the hat where the Red Hardhat sits: its top-left bright pixel box
bb = Image.eval(ref.convert('L'), lambda v: 255 if v >= 90 else 0).getbbox()
hx = bb[0] + (bb[2] - bb[0]) // 2 - big.width // 2 + 3
hy = max(0, bb[3] - big.height + 1)
cv.alpha_composite(big, (max(0, hx), hy))
place(sheet, IDX, CELL, CELL, cv)
sheet.save(p, optimize=True)
print('thumb at cell', IDX)

# NFT images: 960x960 still and a 480x480 GIF with falling snow
NFT = os.path.join(REPO, 'scripts/nft/assets')
S = 960
K = 30  # art pixel size
def scene(flakes, frame):
    im = Image.new('RGBA', (S // 6, S // 6), (22, 26, 52, 255))
    px = im.load()
    n = S // 6
    for y in range(n):  # night gradient
        for x in range(n):
            t = y / n
            px[x, y] = (int(18 + 20 * t), int(22 + 18 * t), int(48 + 30 * t), 255)
    for y in range(n - 26, n):  # snow ground
        for x in range(n):
            px[x, y] = (226, 232, 246, 255) if (x * 7 + y * 3) % 23 else (196, 206, 232, 255)
    big = hat.resize((hat.width * 6, hat.height * 6), Image.NEAREST)
    bx, by = (n - big.width) // 2 + 6, n - 26 - big.height + 9
    for x in range(bx + 10, bx + big.width - 4):  # a soft shadow on the snow
        for y in (n - 22, n - 21):
            px[x, y] = (180, 190, 220, 255)
    im.alpha_composite(big, (bx, by))
    for (fx, fy, sp, sz) in flakes:
        y = int((fy + frame * sp) % n)
        x = int(fx + 2 * ((frame + fy) % 8 < 4)) % n
        for dx in range(sz):
            for dy in range(sz):
                if 0 <= x + dx < n and 0 <= y + dy < n:
                    px[x + dx, y + dy] = (255, 255, 255, 255)
    return im
rnd = random.Random(2026)
flakes = [(rnd.randrange(160), rnd.randrange(160), rnd.choice([1, 2]), rnd.choice([1, 1, 2])) for _ in range(70)]
still = scene(flakes, 0).resize((S, S), Image.NEAREST).convert('RGB')
still.save(os.path.join(NFT, 'santa-hat.png'), optimize=True)
rgb = [scene(flakes, f).resize((480, 480), Image.NEAREST).convert('RGB') for f in range(0, 160, 2)]
pal = rgb[0].quantize(colors=64, method=Image.MEDIANCUT)  # one palette for every frame
frames = [im.quantize(palette=pal, dither=Image.Dither.NONE) for im in rgb]
frames[0].save(os.path.join(NFT, 'santa-hat.gif'), save_all=True, append_images=frames[1:], duration=80, loop=0, optimize=True)
print('NFT images in', NFT)
