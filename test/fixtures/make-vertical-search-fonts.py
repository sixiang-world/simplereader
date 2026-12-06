"""Generate original geometric glyphs for deterministic Japanese search fixtures."""
from pathlib import Path
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen

characters = "縦書本の短い文。"
names = [".notdef"] + [f"uni{ord(char):04X}" for char in characters]

for variant in ["advancing", "zero"]:
    builder = FontBuilder(1000, isTTF=True)
    builder.setupGlyphOrder(names)
    builder.setupCharacterMap({ord(char): name for char, name in zip(characters, names[1:])})
    glyphs = {}
    for i, name in enumerate(names):
        pen = TTGlyphPen(None)
        for left in (150, 440 + i * 10):
            pen.moveTo((left, 130))
            pen.lineTo((left + 120, 130))
            pen.lineTo((left + 120, 700))
            pen.lineTo((left, 700))
            pen.closePath()
        glyphs[name] = pen.glyph()
    builder.setupGlyf(glyphs)
    builder.setupHorizontalMetrics({name: (1000, 150) for name in names})
    builder.setupHorizontalHeader(ascent=800, descent=-200)
    builder.setupVerticalMetrics({
        name: (0 if variant == "zero" and name in names[1:3] else 1000, 100)
        for name in names
    })
    builder.setupVerticalHeader(ascent=500, descent=-500)
    family = "Synthetic Vertical Search " + variant.capitalize()
    builder.setupNameTable({
        "familyName": family, "styleName": "Regular",
        "uniqueFontIdentifier": family, "fullName": family,
        "psName": family.replace(" ", ""),
    })
    builder.setupOS2(sTypoAscender=800, sTypoDescender=-200, usWinAscent=800, usWinDescent=200)
    builder.setupPost()
    builder.font["head"].created = builder.font["head"].modified = 2082844800
    builder.font.recalcTimestamp = False
    builder.save(Path(__file__).with_name("vertical-search-" + variant + ".ttf"))
