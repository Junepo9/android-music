from PIL import Image, ImageDraw
import os

densities = {'mdpi': 48, 'hdpi': 72, 'xhdpi': 96, 'xxhdpi': 144, 'xxxhdpi': 192}
for name, sz in densities.items():
    img = Image.new('RGBA', (sz, sz), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    bg = (27, 94, 107, 255)
    d.rounded_rectangle([0, 0, sz - 1, sz - 1], radius=max(4, sz // 5), fill=bg)
    green = (61, 220, 132, 255)
    blue = (30, 144, 255, 255)
    sc = sz / 192.0

    def S(v):
        return int(v * sc)

    d.rounded_rectangle([S(40), S(30), S(152), S(95)], radius=S(56), fill=green)
    d.ellipse([S(62), S(52), S(74), S(64)], fill=(255, 255, 255, 255))
    d.ellipse([S(118), S(52), S(130), S(64)], fill=(255, 255, 255, 255))
    d.line([S(70), S(30), S(58), S(14)], fill=green, width=max(1, S(4)))
    d.line([S(122), S(30), S(134), S(14)], fill=green, width=max(1, S(4)))
    d.ellipse([S(54), S(10), S(62), S(18)], fill=green)
    d.ellipse([S(130), S(10), S(138), S(18)], fill=green)
    d.rounded_rectangle([S(46), S(98), S(146), S(150)], radius=S(12), fill=green)
    d.rounded_rectangle([S(24), S(100), S(44), S(140)], radius=S(10), fill=green)
    d.rounded_rectangle([S(148), S(100), S(168), S(140)], radius=S(10), fill=green)
    d.rounded_rectangle([S(60), S(152), S(80), S(178)], radius=S(10), fill=green)
    d.rounded_rectangle([S(112), S(152), S(132), S(178)], radius=S(10), fill=green)
    d.ellipse([S(20), S(52), S(46), S(78)], fill=blue)
    d.ellipse([S(28), S(60), S(38), S(70)], fill=(255, 255, 255, 255))
    d.ellipse([S(146), S(52), S(172), S(78)], fill=blue)
    d.ellipse([S(154), S(60), S(164), S(70)], fill=(255, 255, 255, 255))

    outdir = 'android/app/src/main/res/mipmap-' + name
    os.makedirs(outdir, exist_ok=True)
    img.save(outdir + '/ic_launcher.png', 'PNG')
    print('generated ' + name + ' ' + str(sz) + 'x' + str(sz))
