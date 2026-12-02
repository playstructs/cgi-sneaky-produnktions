"""Makes sneaky/public/sneaky/img/loading.gif, the "connecting" animation shown while
a player logs in and while the tutorial loads, from webapp's own
(structs-webapp/src/public/img/loading.gif).

Webapp's animation links a computer to a box reading SN.C. This one is the same
frame for frame, with the box reading TAG in the same 3x5 pixel letters,
centred, the box widened to the left when the text needs it (up to 4 letters).

    python3 -I sneaky/make_loading.py   (any Python with Pillow)
"""
from pathlib import Path

from PIL import Image, ImageSequence

# The guild's tag, SNEAK, is one letter too many for the box.
TAG = 'SNKY'
HERE = Path(__file__).resolve().parent
SOURCE = HERE.parent / 'structs-webapp/src/public/img/loading.gif'
OUT = HERE / 'public' / HERE.name / 'img/loading.gif'

# 3x5 letters in the style of webapp's S, N and C.
FONT = {
    'A': ['###', '#.#', '###', '#.#', '#.#'],
    'B': ['##.', '#.#', '###', '#.#', '###'],
    'C': ['###', '#..', '#..', '#..', '###'],
    'D': ['##.', '#.#', '#.#', '#.#', '##.'],
    'E': ['###', '#..', '###', '#..', '###'],
    'F': ['###', '#..', '###', '#..', '#..'],
    'G': ['###', '#..', '#.#', '#.#', '###'],
    'H': ['#.#', '#.#', '###', '#.#', '#.#'],
    'I': ['###', '.#.', '.#.', '.#.', '###'],
    'K': ['#.#', '#.#', '##.', '#.#', '#.#'],
    'L': ['#..', '#..', '#..', '#..', '###'],
    'M': ['###', '###', '#.#', '#.#', '#.#'],
    'N': ['###', '#.#', '#.#', '#.#', '#.#'],
    'O': ['###', '#.#', '#.#', '#.#', '###'],
    'P': ['###', '#.#', '###', '#..', '#..'],
    'R': ['###', '#.#', '###', '##.', '#.#'],
    'S': ['###', '#..', '###', '..#', '###'],
    'T': ['###', '.#.', '.#.', '.#.', '.#.'],
    'U': ['#.#', '#.#', '#.#', '#.#', '###'],
    'Y': ['#.#', '#.#', '###', '.#.', '.#.'],
    'Z': ['###', '..#', '.#.', '#..', '###'],
}

# Webapp's box: its border runs x 78..95 and y 12..20, with the letters on
# y 14..18 one pixel in from the border. The bracket it docks into ends at x 75.
LEFT, RIGHT, TOP, BOTTOM, TEXT_TOP = 78, 95, 12, 20, 14
LEFTMOST = 77


def main():
    text_width = 4 * len(TAG) - 1
    left = min(LEFT, RIGHT - text_width - 3)
    assert left >= LEFTMOST, f'{TAG} is too long for the box'
    text_left = left + 2 + (RIGHT - left - 3 - text_width) // 2

    source = Image.open(SOURCE)
    # Frames carry their own palettes: one palette of every colour drawn, with
    # index 0 transparent.
    colours = sorted({p[:3] for frame in ImageSequence.Iterator(source)
                      for p in frame.convert('RGBA').getdata() if p[3]})
    transparent = 0
    index = {c: i + 1 for i, c in enumerate(colours)}
    palette = [0, 0, 0] + [v for c in colours for v in c]

    frames, durations = [], []
    for frame in ImageSequence.Iterator(source):
        durations.append(frame.info.get('duration', 100))
        rgba = frame.convert('RGBA')
        colour = rgba.getpixel((RIGHT, TOP))  # the box's colour in this frame
        assert colour[3] == 255, 'no box where webapp draws it'
        pixels = rgba.load()
        # Clear webapp's box, then draw the new one in the same colour.
        for x in range(LEFTMOST - 1, RIGHT + 1):
            for y in range(TOP - 1, BOTTOM + 2):
                pixels[x, y] = (0, 0, 0, 0)
        for x in range(left, RIGHT + 1):
            pixels[x, TOP] = pixels[x, BOTTOM] = colour
        for y in range(TOP, BOTTOM + 1):
            pixels[left, y] = pixels[RIGHT, y] = colour
        for n, letter in enumerate(TAG):
            for dy, row in enumerate(FONT[letter]):
                for dx, bit in enumerate(row):
                    if bit == '#':
                        pixels[text_left + 4 * n + dx, TEXT_TOP + dy] = colour
        # Every colour drawn is one of webapp's.
        out = Image.new('P', rgba.size, transparent)
        out.putpalette(palette)
        out.putdata([transparent if p[3] == 0 else index[p[:3]] for p in rgba.getdata()])
        frames.append(out)

    frames[0].save(OUT, save_all=True, append_images=frames[1:], duration=durations,
                   loop=0, transparency=transparent, disposal=1, optimize=False)
    print(f'{OUT.relative_to(HERE.parent)}: {TAG}, {len(frames)} frames, box x {left}..{RIGHT}')


if __name__ == '__main__':
    main()
