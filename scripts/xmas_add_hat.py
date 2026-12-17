"""Christmas 2026: put the Santa hat (actors_hats.santa) into the shipped atlas without re-running pixel-art.py
(which no longer matches the shipped island art). Finds a free transparent spot, pastes the sprite, and adds
`hat-santa` to art.json (rect + actors.hats). Safe to run again: it replaces its own earlier copy.
"""
import hashlib, json, os, shutil, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from PIL import Image
import actors_hats

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PNG = os.path.join(ROOT, 'app/assets/pixel/atlas.png')
PUB = os.path.join(ROOT, 'app/public/pixel/atlas.png')
ART = os.path.join(ROOT, 'app/src/engine/art.json')
KEY = 'hat-santa'

art = json.load(open(ART))
atlas = Image.open(PNG).convert('RGBA')
rects = art['atlas']['rects']
if KEY in rects:  # clear the old copy
    x, y, w, h = rects[KEY][:4]
    atlas.paste((0, 0, 0, 0), (x, y, x + w, y + h))
    del rects[KEY]
h, lamp = actors_hats.santa()
img, ax, ay = h.finish()
w, hh = img.size
W, H = atlas.size
alpha = atlas.getchannel('A')
used = [(r[0], r[1], r[2], r[3]) for r in rects.values()]
def free(x, y):
    if x + w + 1 > W or y + hh + 1 > H:
        return False
    for (rx, ry, rw, rh) in used:
        if x - 1 < rx + rw and rx < x + w + 1 and y - 1 < ry + rh and ry < y + hh + 1:
            return False
    return alpha.crop((x - 1, y - 1, x + w + 1, y + hh + 1)).getbbox() is None
spot = next(((x, y) for y in range(1, H, 2) for x in range(1, W, 2) if free(x, y)), None)
if not spot:
    sys.exit('no room in the atlas')
atlas.alpha_composite(img, spot)
atlas.save(PNG, optimize=True)
shutil.copyfile(PNG, PUB)
rects[KEY] = [spot[0], spot[1], w, hh, ax, ay]
art['actors']['hats'][KEY] = {'ax': ax, 'ay': ay, 'lamp': lamp}
art['atlas']['v'] = hashlib.md5(open(PNG, 'rb').read()).hexdigest()[:10]
json.dump(art, open(ART, 'w'), separators=(',', ':'))
print(KEY, 'at', spot, (w, hh), 'anchor', (ax, ay), 'lamp', lamp)
