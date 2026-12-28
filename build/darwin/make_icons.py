#!/usr/bin/env python3
"""生成 macOS 图标：build/darwin/iconfile.icns（程序 / 程序坞 / DMG 卷图标）与 build/darwin/tray.png（菜单栏模板图）。

  python3 build/darwin/make_icons.py

源图：build/appicon.png（1024×1024，已是圆角方形）。
  · 大尺寸（≥128）：按 macOS 图标规范留边（内容 824/1024，居中，带轻微阴影），与系统其他图标大小一致；
  · 小尺寸（16 / 32 px）：裁到人物脸部 + 眼镜并略增对比度，几乎占满画布，菜单 / 列表中仍能认出；
  · 菜单栏：单色模板图（工具箱 + 扳手剪影），系统按深浅色自动着色，18pt（@2x = 36px）。
"""
import os
from PIL import Image, ImageDraw, ImageEnhance, ImageFilter

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, "..", "appicon.png")


def rounded(im, r=0.225):
    s = im.size[0]
    big = s * 4
    m = Image.new("L", (big, big), 0)
    ImageDraw.Draw(m).rounded_rectangle([0, 0, big - 1, big - 1], radius=int(big * r), fill=255)
    m = m.resize((s, s), Image.LANCZOS)
    out = im.convert("RGBA")
    a = out.getchannel("A")
    out.putalpha(Image.composite(a, Image.new("L", (s, s), 0), m))
    return out


def mac_large(src, size):
    """macOS 大图标：内容 824/1024 居中 + 阴影。"""
    canvas = Image.new("RGBA", (1024, 1024), (0, 0, 0, 0))
    body = rounded(src.resize((824, 824), Image.LANCZOS))
    shadow = Image.new("RGBA", (1024, 1024), (0, 0, 0, 0))
    sm = Image.new("L", (824, 824), 0)
    ImageDraw.Draw(sm).rounded_rectangle([0, 0, 823, 823], radius=int(824 * 0.225), fill=90)
    shadow.paste((0, 0, 0, 255), (100, 112), sm)
    shadow = shadow.filter(ImageFilter.GaussianBlur(14))
    canvas.alpha_composite(shadow)
    canvas.alpha_composite(body, (100, 100))
    return canvas.resize((size, size), Image.LANCZOS)


def mac_small(src, size):
    """小尺寸：裁到脸部，留 1px 边。"""
    face = src.convert("RGB").crop((250, 120, 790, 660))
    inner = size - 2 if size <= 32 else size - int(size * 0.08)
    im = face.resize((inner, inner), Image.LANCZOS)
    im = ImageEnhance.Contrast(im).enhance(1.15)
    im = ImageEnhance.Sharpness(im).enhance(1.6 if size <= 32 else 1.2)
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    off = (size - inner) // 2
    out.alpha_composite(rounded(im, 0.22), (off, off))
    return out


def tray(size=36):
    """菜单栏模板图：工具箱 + 扳手（黑色 + 透明，系统自动着色）。"""
    s = 8
    W = size * s
    im = Image.new("L", (W, W), 0)
    d = ImageDraw.Draw(im)
    k = W / 36.0
    # 箱体
    d.rounded_rectangle([3 * k, 14 * k, 33 * k, 31 * k], radius=3.5 * k, fill=255)
    # 提手
    d.rounded_rectangle([12 * k, 8 * k, 24 * k, 15 * k], radius=3 * k, outline=255, width=int(2.6 * k))
    # 箱盖分隔线 + 锁扣（挖空）
    d.rectangle([3 * k, 19.2 * k, 33 * k, 21.0 * k], fill=0)
    d.rounded_rectangle([15 * k, 17.5 * k, 21 * k, 23.5 * k], radius=1.2 * k, fill=0)
    d.rounded_rectangle([16.4 * k, 18.9 * k, 19.6 * k, 22.1 * k], radius=0.8 * k, fill=255)
    im = im.resize((size, size), Image.LANCZOS)
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.putalpha(im)
    return out


def main():
    src = Image.open(SRC).convert("RGBA")
    sizes = {}
    for px in (16, 32, 64, 128, 256, 512, 1024):
        sizes[px] = mac_small(src, px) if px <= 32 else mac_large(src, px)
    big = sizes[1024]
    # Pillow 写 ICNS 时按需从 append_images 中取各尺寸（16/32 用裁剪版）
    big.save(os.path.join(HERE, "iconfile.icns"), format="ICNS",
             append_images=[sizes[p] for p in (16, 32, 64, 128, 256, 512)])
    sizes[1024].save(os.path.join(HERE, "appicon-mac.png"))
    tray().save(os.path.join(HERE, "tray.png"))
    # 预览
    pv = Image.new("RGBA", (760, 300), (236, 236, 236, 255))
    x = 10
    for px in (16, 32, 64, 128, 256):
        pv.alpha_composite(sizes[px], (x, 10))
        x += px + 12
    t = tray()
    pv.alpha_composite(t, (10, 280 - 36))
    dark = Image.new("RGBA", (56, 56), (40, 40, 40, 255))
    white = Image.new("RGBA", t.size, (255, 255, 255, 255))
    white.putalpha(t.getchannel("A"))
    dark.alpha_composite(white, (10, 10))
    pv.alpha_composite(dark, (60, 300 - 60))
    for i, px in enumerate((16, 32)):
        z = sizes[px].resize((px * 4, px * 4), Image.NEAREST)
        pv.alpha_composite(z, (140 + i * 90, 300 - px * 4 - 4))
    pv.save(os.path.join("/tmp", "icon_preview_mac.png"))


if __name__ == "__main__":
    main()
