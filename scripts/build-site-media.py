"""Turns the captures of tests/e2e/site-media.spec.ts into the landing page's media (site/media).

Needs Pillow and ffmpeg. Run from the project folder: python scripts/build-site-media.py [name ...]
"""

import json
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from PIL import Image

SRC = Path('test-results/site')
OUT = Path('site/media')

# Parts of the 2880 x 1800 captures: left, top, right, bottom.
CANVAS = (424, 266, 2156, 1796)
VIEW = (424, 96, 2880, 1796)
CHART = (926, 476, 2404, 1796)
GLOBE = (690, 431, 1890, 1631)
STILLS = {
    'records': (VIEW, 1800),
    'path': (CANVAS, 1200),
    'patterns': (VIEW, 1800),
    'dashboard': (VIEW, 1800),
    'sankey': (CHART, 1100),
    'treemap': (CHART, 1100),
    'share': ((484, 380, 2396, 1420), 1400),
    'lineage': (VIEW, 1800),
}
# Name: crop, width, start and length in the capture (seconds), speed, back and forth.
CLIPS = {
    'graph': (GLOBE, 900, 1.0, 36.0, 4.0, True),
    'race': (CHART, 1100, 1.2, 14.6, 1.0, False),
    'story': ((0, 0, 2880, 1800), 1280, 0.2, 7.3, 0.8, False),
}


def still(name: str, crop: tuple, width: int) -> None:
    im = Image.open(SRC / f'{name}.png').convert('RGB').crop(crop)
    im = im.resize((width, round(im.height * width / im.width)), Image.LANCZOS)
    im.save(OUT / f'{name}.webp', quality=84, method=6)


def clip(name: str, crop: tuple, width: int, start: float, length: float, speed: float, bounce: bool) -> None:
    frames = sorted((SRC / name).glob('*.jpg'))
    times = json.loads((SRC / name / 'times.json').read_text())
    t0 = times[0] + start
    left, top, right, bottom = crop
    height = round((bottom - top) * width / (right - left) / 2) * 2
    with tempfile.TemporaryDirectory() as tmp:
        picks = []
        i = 0
        # One frame for each 1/30 s of the result: the last one drawn by then.
        for n in range(int(length / speed * 30)):
            while i + 1 < len(times) and times[i + 1] <= t0 + n / 30 * speed:
                i += 1
            picks.append(frames[i])
        if bounce:
            picks += picks[-2:0:-1]
        listing = Path(tmp) / 'frames.txt'
        listing.write_text(''.join(f"file '{p.resolve().as_posix()}'\nduration {1 / 30}\n" for p in picks))
        vf = f'crop={right - left}:{bottom - top}:{left}:{top},scale={width}:{height}:flags=lanczos,fps=30,format=yuv420p'
        subprocess.run(
            ['ffmpeg', '-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', str(listing), '-vf', vf, '-an',
             '-c:v', 'libx264', '-preset', 'medium', '-crf', '34' if name == 'graph' else '27', '-threads', '4', '-movflags', '+faststart', str(OUT / f'{name}.mp4')],
            check=True,
        )
    im = Image.open(picks[len(picks) // 2 if name == 'race' else 0]).convert('RGB').crop(crop)
    im.resize((width, height), Image.LANCZOS).save(OUT / f'{name}.webp', quality=80, method=6)


OUT.mkdir(parents=True, exist_ok=True)
only = sys.argv[1:]
jobs = [(still, n, a) for n, a in STILLS.items()] + [(clip, n, a) for n, a in CLIPS.items()]
with ThreadPoolExecutor(3) as pool:
    done = [pool.submit(f, n, *a) for f, n, a in jobs if not only or n in only]
    for d in done:
        d.result()
for f in sorted(OUT.iterdir()):
    print(f'{f.name}: {f.stat().st_size // 1024} KB')
