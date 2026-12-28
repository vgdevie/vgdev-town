import json
import math
from pathlib import Path

import bpy
from mathutils import Vector


STEEL = "#3a4751"
VENT = "#262f36"
METAL = "#8ca1b3"
PALE = "#c4ccd8"
WHITE = "#e0e3ea"
CONCRETE = "#9f9988"
TRIM = "#c9be94"
RUST = "#88493d"
RED = "#aa614c"
GREEN = "#586c42"
LEAF = "#637b4b"
BLUE = "#466c86"
WATER = "#5f87ab"
FOAM = "#87a1c0"
SOIL = "#76513d"
MEADOW = "#6e8a54"
LAVENDER = "#8a6f9e"


class Model:
    def __init__(self, collection, step, materials, detailed):
        self.collection = collection
        self.step = step
        self.materials = materials
        self.detailed = detailed
        self.fans = []

    def mesh(self, name, color, points, faces):
        mesh = bpy.data.meshes.new(name)
        mesh.from_pydata(
            [(x * self.step, -z * self.step, y * self.step) for x, y, z in points],
            [],
            faces,
        )
        material = self.materials.get(color)
        if material is None:
            material = bpy.data.materials.new(color)
            rgb = [int(color[i:i + 2], 16) / 255 for i in (1, 3, 5)]
            material.diffuse_color = (
                *(c / 12.92 if c <= .04045 else ((c + .055) / 1.055) ** 2.4 for c in rgb),
                1,
            )
            material.use_nodes = True
            material.node_tree.nodes.get("Principled BSDF").inputs["Base Color"].default_value = material.diffuse_color
            self.materials[color] = material
        mesh.materials.append(material)
        obj = bpy.data.objects.new(name, mesh)
        self.collection.objects.link(obj)
        return obj

    def box(self, color, x, y, z, w, h, d, taper=1):
        return self.loft(color, x, z, [(y, w, d), (y + h, w * taper, d * taper)], 4, True)

    def loft(self, color, x, z, rings, sides=8, square=False, caps=True):
        # Lower caps keep ring order; upper caps reverse it to face up.
        circle = (
            [(1, 1), (-1, 1), (-1, -1), (1, -1)]
            if square else
            [(math.cos(i * math.tau / sides), math.sin(i * math.tau / sides)) for i in range(sides)]
        )
        points = [(x + u * w / 2, y, z + v * d / 2) for y, w, d in rings for u, v in circle]
        faces = []
        for row in range(len(rings) - 1):
            for i in range(sides):
                a, b = row * sides + i, row * sides + (i + 1) % sides
                faces.append((b, a, a + sides, b + sides))
        if caps:
            faces += [tuple(range(sides)), tuple(reversed(range(len(points) - sides, len(points))))]
        return self.mesh("section", color, points, faces)

    def cylinder(self, color, x, y, z, w, h, sides=8, taper=1):
        return self.loft(color, x, z, [(y, w, w), (y + h, w * taper, w * taper)], sides)

    def beam(self, color, a, b, width, depth=None):
        a, b = Vector(a), Vector(b)
        axis = b - a
        rotation = Vector((0, 1, 0)).rotation_difference(axis)
        obj = self.box(color, 0, 0, 0, width, axis.length, depth or width)
        for vertex in obj.data.vertices:
            x, z, y = vertex.co / self.step
            x, y, z = a + rotation @ Vector((x, y, -z))
            vertex.co = (x * self.step, -z * self.step, y * self.step)

    def fan(self, x, y, z, diameter):
        self.cylinder(VENT, x, y, z, diameter, .15, 10 if self.detailed else 6)
        # Blades are not baked: the game spins a shared rotor at each LOD0 fan.
        if self.detailed:
            self.fans.append([round(v, 4) for v in (x, y + .17, z, diameter)])

    def fan_effect(self):
        return {"kind": "fans", "height": 0, "fans": self.fans} if self.fans else None


def ac(m, style):
    w, d, h = [(5.8, 3.4, 3), (10.4, 5.2, 3.8), (6.2, 6, 4.6)][style]
    for z in (-d * .32, d * .32):
        m.box(STEEL, 0, 0, z, w * .87, .4, .45)
    m.box(PALE, 0, .35, 0, w, h, d, .96)
    if style < 2:
        m.box(VENT, 0, .9, d * .493, w * .77, h * .62, .15)
        if m.detailed:
            for y in range(4):
                m.box(METAL, 0, 1.08 + y * h * .14, d * .52, w * .74, .11, .13)
    if style:
        for x in ([0] if style == 2 else [-w * .25, w * .25]):
            m.fan(x, h + .35, 0, d * .73)
    if m.detailed:
        m.box(WHITE, 0, h + .15, -d * .435, w, .29, .21)
        m.box(BLUE, w * .36, 1.3, -d * .495, .62, .64, .18)
    return m.fan_effect()


def solar_panel(m, style):
    columns, rows = ((1, 1), (2, 1), (3, 2))[style]
    width, depth, spacing = 6.9, 6.2, 7.35
    slope = .18

    def tilted_box(color, x, y, z, w, h, d, center_z):
        obj = m.box(color, x, y, z, w, h, d)
        for vertex in obj.data.vertices:
            vertex.co.z += (-vertex.co.y / m.step - center_z) * slope * m.step

    for row in range(rows):
        z = (row - (rows - 1) / 2) * spacing
        for column in range(columns):
            x = (column - (columns - 1) / 2) * spacing
            for dz in (-2.25, 2.25):
                height = 1.08 + dz * slope
                m.box(STEEL, x, 0, z + dz, 4.8, height, .26)
            tilted_box(STEEL, x, 1.08, z, width, .22, depth, z)
            if m.detailed:
                for cell_z in range(3):
                    for cell_x in range(3):
                        color = BLUE if (cell_x + cell_z) % 2 else WATER
                        tilted_box(color, x + (cell_x - 1) * 2.12, 1.3,
                                   z + (cell_z - 1) * 1.85, 1.96, .08, 1.68, z)
            else:
                tilted_box(BLUE, x, 1.3, z, width - .4, .08, depth - .4, z)


def antenna(m, style):
    height = (8, 6, 13)[style]
    m.box(CONCRETE, 0, 0, 0, 2.4, .65, 2.4)
    m.cylinder(STEEL, 0, .6, 0, .58, height - .6, 6 if m.detailed else 4)
    if style == 0:
        m.beam(PALE, (0, 6, -2.7), (0, 7.3, 2.7), .38)
        for i in (range(5) if m.detailed else (0, 2, 4)):
            z = -2.45 + 1.2 * i
            radius = 2.55 - i * .29
            y = 6.05 + i * .3
            m.beam(METAL, (-radius, y, z), (radius, y, z), .23)
    elif style == 1:
        # Dish opens north and up. Two rings create an actual concave reflector.
        tilt = Vector((0, 1, 0)).rotation_difference(Vector((0, .42, .91)).normalized())
        n = 12 if m.detailed else 6
        points = [(0, 0, 0)]
        for radius, y in ((1.38, .32), (2.7, 1.15)) if m.detailed else ((2.7, 1.15),):
            points += [(radius * math.cos(i * math.tau / n), y,
                        radius * math.sin(i * math.tau / n)) for i in range(n)]
        faces = [(0, (i + 1) % n + 1, i + 1) for i in range(n)]
        if m.detailed:
            faces += [(i + 1, (i + 1) % n + 1, (i + 1) % n + n + 1, i + n + 1)
                      for i in range(n)]
        m.mesh("dish", WHITE, [tilt @ Vector(p) + Vector((0, 4.65, 0)) for p in points],
               faces + [f[::-1] for f in faces])
        m.beam(STEEL, (0, 4.65, 0), (0, 5.67, 2.15), .33)
        if m.detailed:
            m.box(PALE, 0, 5.45, 2.22, .62, .62, .75)
    else:
        for a in range(3):
            u, v = math.cos(a * math.tau / 3), math.sin(a * math.tau / 3)
            m.beam(STEEL, (0, 9.3, 0), (1.25 * u, 9.3, 1.25 * v), .23)
            m.box(PALE, 1.45 * u, 8.15, 1.45 * v, .54, 3.6, .54, .85)
        if m.detailed:
            m.box(METAL, .67, 2.2, 0, .78, 1.8, 1)


def spire(m, lattice):
    height = 20 if lattice else 15
    m.box(CONCRETE, 0, 0, 0, 4 if lattice else 3.2, .75, 4 if lattice else 3.2)
    if lattice:
        for x in (-1, 1):
            for z in (-1, 1):
                m.beam(STEEL, (1.5 * x, .65, 1.5 * z), (.23 * x, 17.5, .23 * z), .27)
        if m.detailed:
            for i in range(5):
                lo, hi = 1.5 - i * .25, 1.25 - i * .25
                y = .8 + i * 3.3
                m.box(METAL, 0, y + 3.1, 0, hi * 2.06, .16, hi * 2.06)
                for z in (-1, 1):
                    m.beam(METAL, (-lo, y, lo * z), (hi, y + 3.15, hi * z), .15)
        m.cylinder(METAL, 0, 17, 0, .61, height - 17, 5)
    else:
        m.loft(METAL, 0, 0, [(.7, 2.6, 2.6), (4.4, 1.53, 1.53),
                              (12, .45, .45), (height, .28, .28)], 6 if m.detailed else 4)
        if m.detailed:
            m.cylinder(STEEL, 0, 3.45, 0, 1.95, .47, 8)
    m.cylinder(RUST, 0, height - .32, 0, .74, .76, 8 if m.detailed else 4, .81)
    return {"kind": "beacon", "height": height + .07}


def pool(m, style):
    w, d, sides, h = [(20, 12, 4, 1), (13, 13, 12, 1.6), (24, 11, 4, 1.15)][style]
    sq = sides == 4
    if not m.detailed and not sq:
        sides = 8
    m.loft(CONCRETE, 0, 0, [(0, w, d), (h - .38, w * .99, d * .99)], sides, sq)
    m.loft(TRIM, 0, 0, [(h - .21, w, d), (h, w, d),
                       (h, w - 1.5, d - 1.5), (h - .38, w - 1.5, d - 1.5)], sides, sq, False)
    m.loft(WATER, 0, 0, [(h - .38, w - 1.45, d - 1.45),
                        (h - .28, w - 1.45, d - 1.45)], sides, sq)
    if m.detailed:
        for i in range(4):
            m.box(FOAM, (i - 1.5) * w / 5, h - .28, (-1) ** i * d / 5,
                  (2 + i % 2) * w / 13, .025, .24)
        for x in (w * .19, w * .19 + .9):
            m.beam(PALE, (x, h, d * .45), (x, h + 1.27, d * .45), .15)
            m.beam(PALE, (x, h + 1.27, d * .45), (x, h + 1.27, d * .33), .15)
            m.beam(PALE, (x, h + 1.27, d * .33), (x, h - .15, d * .31), .15)
        if style == 2:
            for z in (-2.4, 0, 2.4):
                m.box(BLUE, 0, h - .28, z, w - 3.2, .018, .22)


def fence(m, style):
    if style == "hedge":
        m.box(GREEN, 0, 0, 0, 15.9, 3.6, 3.7)
        if m.detailed:
            for i in range(7):
                y = 3.65 + (i % 3) * .19
                m.loft(LEAF if i % 3 else "#6e8a54", -6.55 + i * 2.18, 0,
                       [(2.4, 2.9, 4.2), (y, 2.65, 4.08), (4.55 + i % 2 * .31, 1.9, 2.8)], 6)
        return
    height = 5.65 if style == "concrete" else 6.5
    color = CONCRETE if style == "concrete" else STEEL
    for x in (-7.45, 0, 7.45):
        m.box(color, x, 0, 0, .9 if style == "concrete" else .45, height, .96)
    if style == "concrete":
        m.box(CONCRETE, 0, .3, 0, 15.35, 4.7, .61)
        m.box(TRIM, 0, 4.93, 0, 15.55, .28, .82)
        if m.detailed:
            for y in (1.6, 2.8, 4):
                m.box("#827968", 0, y, 0, 15.29, .09, .64)
        return
    for y in (.55, 6.05):
        m.box(METAL, 0, y, 0, 15.4, .19, .23)
    if m.detailed:
        for direction in (-1, 1):
            for i in range(-4, 12):
                x = i * 1.34
                t0, t1 = max(0, -x), min(7.5, 15 - x)
                if t1 <= t0:
                    continue
                m.beam(METAL, (x + t0 - 7.5, 3.41 + direction * (t0 * .72 - 2.7), 0),
                       (x + t1 - 7.5, 3.41 + direction * (t1 * .72 - 2.7), 0), .12)
    else:
        for x in (-5.5, -2.3, 1, 4.3):
            m.beam(METAL, (x - 1.25, .66, 0), (x + 1.25, 6.08, 0), .21)


def emission_point(m, kind, level):
    if m.detailed:
        marker = bpy.data.objects.new(f"{kind.title()} emission point", None)
        marker.empty_display_type = "SPHERE"
        marker.empty_display_size = m.step
        m.collection.objects.link(marker)
    return {"kind": kind, "height": 0, "intensity": level + 1}


def chiller(m, style):
    w, d, h = ((14, 7, 4.8), (21.5, 12, 6.8), (30, 14.5, 8.2), (46, 21.5, 10))[style]
    m.box(STEEL, 0, 0, 0, w * .99, .61, d * .92)
    m.box(PALE, 0, .6, 0, w, h, d, .97)
    for z in (-d * .489, d * .489):
        m.box(VENT, 0, 1.22, z, w * .82, h * .69, .25)
        if m.detailed:
            for j in range(6):
                m.box(METAL, 0, 1.4 + j * h * .104, z * 1.035, w * .79, .15, .16)
    columns, rows = ((2, 1), (2, 2), (3, 2), (4, 2))[style]
    xs = [-w * .242, w * .242] if columns == 2 else [(i - (columns - 1) / 2) * w * .93 / columns for i in range(columns)]
    zs = [0] if rows == 1 else [-d * .23, d * .23]
    for x in xs:
        for z in zs:
            m.fan(x, h + .6, z, d * (.83 if rows == 1 else .43))
    if style > 1:
        # Larger units get a header pipe and end cabinet for silhouette.
        for z in (-d * .47, d * .47):
            m.box(STEEL, 0, h + .6, z, w * .94, .45, .5)
    if m.detailed:
        m.box(BLUE, -w * .47, 2.6, d * .5, .6, 1.16, .15)
    return m.fan_effect()


def dumpster(m, style):
    w, d, h = ((7, 5, 4.1), (13.7, 6.9, 4.7))[style]
    color = RUST if style else GREEN
    m.box(STEEL, 0, 0, 0, w * .76, .53, d * .75)
    m.box(color, 0, .5, 0, w * .83, h, d * .78, 1.18)
    m.box(STEEL, 0, h + .43, 0, w, .38, d)
    if style:
        m.box(VENT, 0, h + .81, 0, w * .89, .09, d * .87)
    else:
        for x in (-w * .25, w * .25):
            m.box(METAL, x, h + .8, 0, w * .478, .38, d * .99)
    if m.detailed:
        for i in range(5):
            x = (i - 2) * w / 5.5
            m.beam(color, (x, 1.05, d * .421), (x, h + .44, d * .487), .27, .39)
        m.box(TRIM, -w * .28, h * .64, d * .487, 1.14, .74, .13)


def container(m, color):
    w, d, h = 18.9, 7.6, 8.05
    m.box(color, 0, 0, 0, w, h, d * .96)
    for y in (0, h - .31):
        for z in (-d * .47, d * .47):
            m.box(color, 0, y, z, w + .1, .32, .44)
    if m.detailed:
        for x in (-w * .487, w * .487):
            for z in (-d * .47, d * .47):
                m.box(color, x, 0, z, .46, h, .41)
        for i in range(17):
            x = (i - 8) * 1.03
            for z in (-d * .48, d * .48):
                m.box(color, x, .36, z, .41, h - .72, .24)
        m.box(STEEL, w * .503, .38, 0, .11, h - .71, .15)
        for z in (-2.73, -.76, .76, 2.73):
            m.cylinder(METAL, w * .505, .43, z, .18, h - .87, 5)
            m.box(STEEL, w * .511, 2.35, z + .22, .16, .14, .58)
        m.box(PALE, w * .508, 5.7, -1.9, .075, .49, 1.08)


def barrels(m, pallet):
    if pallet:
        for z in (-2.5, 0, 2.5):
            m.box("#76513d", 0, 0, z, 7.4, .32, .59)
        m.box("#a27454", 0, .32, 0, 7.5, .27, 7.15)
    height = .59 if pallet else 0
    positions = [(-1.65, -1.65), (1.65, -1.65), (-1.65, 1.65), (1.65, 1.65)] if pallet else [(0, 0)]
    n = 10 if m.detailed else 6
    for i, (x, z) in enumerate(positions):
        color = BLUE if i == 2 else RUST
        m.cylinder(color, x, height, z, 2.95, 3.42, n)
        if m.detailed:
            for y in (.1, 1.15, 2.3, 3.25):
                m.cylinder(color, x, height + y, z, 3.13, .16, n)
            m.cylinder(STEEL, x + .56, height + 3.41, z, .39, .13, 6)
            m.box(TRIM, x, height + 1.53, z + 1.46, .72, .65, .12)


WOOD = "#a27454"
BARK = "#76513d"
CARDBOARD = "#c0a385"
YELLOW = "#bcab7a"


def pallet(m, y=0):
    """Europallet footprint 7.4×6.2 px; returns the top of its deck."""
    if not m.detailed:
        m.box(WOOD, 0, y, 0, 7.4, 1, 6.2)
        return y + 1
    for x in (-3.25, 0, 3.25):
        for z in (-2.7, 0, 2.7):
            m.box(BARK, x, y + .2, z, .9, .55, .8)
    for z in (-2.7, 0, 2.7):
        m.box(WOOD, 0, y, z, 7.4, .22, .8)
    for z in (-2.7, -1.35, 0, 1.35, 2.7):
        m.box(WOOD, 0, y + .75, z, 7.4, .25, .85)
    return y + 1


def carton_load(m, y):
    if not m.detailed:
        m.box(CARDBOARD, 0, y, 0, 6.8, 5, 5.7)
        return
    for level in range(2):
        for x in (-1.72, 1.72):
            for z in (-1.45, 1.45):
                if level == 1 and x > 0 and z > 0:
                    continue
                m.box(CARDBOARD, x, y + level * 2.52, z, 3.28, 2.48, 2.76)
                m.box(TRIM, x, y + level * 2.52 + 2.48, z, .5, .06, 2.78)
                m.box(WHITE, x, y + level * 2.52 + .85, z + (1.4 if z > 0 else -1.4), 1.1, .7, .06)


def pallet_load(m, kind):
    if kind == "stack":
        for i in range(5 if m.detailed else 1):
            pallet(m, i * 1.05)
        if not m.detailed:
            m.box(WOOD, 0, 1, 0, 7.4, 4.2, 6.2)
        return
    y = pallet(m)
    if kind == "boxes":
        carton_load(m, y)
    elif kind == "wrapped":
        m.box(PALE, 0, y, 0, 6.9, 5.4, 5.8, .97)
        if m.detailed:
            m.box(WHITE, 0, y + 5.4, 0, 6.3, .3, 5.2)
            for x in (-2, 2):
                m.box(BLUE, x, y, 0, .4, 5.45, 5.86)
    elif kind == "barrels":
        sides = 10 if m.detailed else 6
        for x, z in ((-1.8, -1.5), (1.8, -1.5), (-1.8, 1.5), (1.8, 1.5)):
            m.cylinder(BLUE, x, y, z, 2.95, 3.6, sides)
            if m.detailed:
                for band in (.6, 2.8):
                    m.cylinder(METAL, x, y + band, z, 3.08, .18, sides)
                m.cylinder(WHITE, x + .55, y + 3.6, z, .5, .15, 6)


def forklift(m, loaded):
    # +Z is forward: forks, then mast, then cab and counterweight.
    def wheel(x, z, diameter):
        if m.detailed:
            m.beam(VENT, (x - .55, diameter / 2, z), (x + .55, diameter / 2, z), diameter * .8)
            m.beam(VENT, (x - .6, diameter / 2, z), (x + .6, diameter / 2, z), diameter * .55, diameter)
            m.beam(METAL, (x - .65, diameter / 2, z), (x + .65, diameter / 2, z), diameter * .3)
        else:
            m.box(VENT, x, 0, z, 1.1, diameter, diameter)

    for x in (-2.55, 2.55):
        wheel(x, 0, 2.4)
        wheel(x, -5, 1.8)
    m.box(YELLOW, 0, .7, -2.6, 4.4, 2.1, 6.8)
    m.box(YELLOW, 0, 1.6, -6.2, 5.2, 2.6, 1.9, .9)
    for x in (-1.55, 1.55):
        m.box(VENT, x, .3, 1.3, .45, 9.6 if loaded else 9, .55)
    for x in (-1.3, 1.3):
        m.box(VENT, x, .15, 3.6, .7, .3, 4.3)
    for x in (-1.9, 1.9):
        for z in (-.2, -4.7):
            m.box(VENT, x, 2.8, z, .28, 4.4, .28)
    m.box(VENT, 0, 7.2, -2.45, 4.4, .3, 4.9)
    if m.detailed:
        for y in (3.1, 6.2, 9):
            m.box(VENT, 0, y, 1.3, 3.55, .3, .35)
        m.box(VENT, 0, 2.8, -3.7, 1.9, .5, 1.5)
        m.box(VENT, 0, 3.3, -4.4, 1.9, 1.7, .35)
        m.beam(VENT, (0, 2.8, -.7), (0, 4.4, -1.4), .25)
        m.cylinder(RED, 0, 7.5, -2.6, .7, .55, 6)
        for x in (-1.6, 1.6):
            m.box(WHITE, x, 2.1, .85, .7, .45, .15)
    if loaded:
        # A small carton pallet raised just above the forks.
        m.box(WOOD, 0, .45, 3.6, 5.4, .7, 4)
        m.box(CARDBOARD, 0, 1.15, 3.6, 4.9, 3.6, 3.6)
        if m.detailed:
            m.box(TRIM, 0, 4.75, 3.6, .6, .08, 3.62)


def blade(m, color, x, y, z, width, height, lean_x, lean_z):
    base = [(x + math.cos(i * math.tau / 3) * width / 2, y,
             z + math.sin(i * math.tau / 3) * width / 2) for i in range(3)]
    tip = (x + lean_x, y + height, z + lean_z)
    m.mesh("blade", color, base + [tip], [((i + 1) % 3, i, 3) for i in range(3)])


def plant(m, flowers, x, y, z, seed):
    if not flowers:
        for i in range(6):
            angle = seed * 2.4 + i * math.tau / 6
            u, v = math.cos(angle), math.sin(angle)
            blade(m, (GREEN, LEAF, MEADOW)[(seed + i) % 3], x + u * .3, y, z + v * .3,
                  1, 2.4 + (seed * 7 + i * 3) % 5 * .4, u * .75, v * .75)
        return
    for i in range(4):
        angle = seed * 1.7 + i * math.tau / 4
        u, v = math.cos(angle), math.sin(angle)
        blade(m, (LEAF, GREEN)[i % 2], x + u * .25, y, z + v * .25, 1.5, 1.6, u * .8, v * .8)
    color = (RED, WHITE, YELLOW, LAVENDER)[seed % 4]
    for i in range(3):
        angle = seed + i * math.tau / 3
        u, v = x + math.cos(angle) * .55, z + math.sin(angle) * .55
        top = y + 1.7 + (seed + i) % 3 * .45
        blade(m, GREEN, u, y, v, .35, top - y + .1, 0, 0)
        m.cylinder(color, u, top, v, 1.35, .6, 4, .6)


def planter(m, shape, flowers):
    height = 4.2
    fill = RED if flowers else LEAF
    if shape == "round":
        sides = 16 if m.detailed else 8
        m.loft(CONCRETE, 0, 0, [(0, 12.4, 12.4), (height, 13.4, 13.4)], sides)
        if not m.detailed:
            m.cylinder(fill, 0, height, 0, 11.6, 1.1, sides)
            return
        m.loft(TRIM, 0, 0, [(height, 13.8, 13.8), (height + .55, 13.8, 13.8),
                           (height + .55, 12, 12), (height, 12, 12)], sides, caps=False)
        m.cylinder(SOIL, 0, height, 0, 12.1, .3, sides)
        spots = [(0, 0)] + [(math.cos(i * math.tau / count) * radius,
                             math.sin(i * math.tau / count) * radius)
                            for radius, count in ((2.2, 6), (4.4, 12)) for i in range(count)]
    else:
        # Axis-aligned footprint rectangles as (x0, x1, z0, z1) and the rim outline.
        rects, outline = {
            "square": ([(-3.6, 3.6, -3.6, 3.6)],
                       [(-3.6, -3.6), (3.6, -3.6), (3.6, 3.6), (-3.6, 3.6)]),
            "long": ([(-7.6, 7.6, -3.2, 3.2)],
                     [(-7.6, -3.2), (7.6, -3.2), (7.6, 3.2), (-7.6, 3.2)]),
            "corner": ([(-7.5, 7.5, -7.5, -1.5), (-7.5, -1.5, -1.5, 7.5)],
                       [(-7.5, -7.5), (7.5, -7.5), (7.5, -1.5), (-1.5, -1.5),
                        (-1.5, 7.5), (-7.5, 7.5)]),
        }[shape]
        for x0, x1, z0, z1 in rects:
            m.box(CONCRETE, (x0 + x1) / 2, 0, (z0 + z1) / 2, x1 - x0, height, z1 - z0)
        if not m.detailed:
            for x0, x1, z0, z1 in rects:
                m.box(fill, (x0 + x1) / 2, height, (z0 + z1) / 2, x1 - x0 - .9, 1.1, z1 - z0 - .9)
            return
        for (ax, az), (bx, bz) in zip(outline, outline[1:] + outline[:1]):
            # The outline runs counterclockwise, so the interior is to the left of each edge.
            length = math.hypot(bx - ax, bz - az)
            nx, nz = -(bz - az) / length, (bx - ax) / length
            m.box(TRIM, (ax + bx) / 2 + nx * .35, height, (az + bz) / 2 + nz * .35,
                  abs(bx - ax) + .02 if ax != bx else .7, .55,
                  abs(bz - az) + .02 if az != bz else .7)
        spots = []
        for index, (x0, x1, z0, z1) in enumerate(rects):
            # The second arm of the corner planter continues the first one's soil.
            if index:
                z0 -= 1.4
            m.box(SOIL, (x0 + x1) / 2, height, (z0 + z1) / 2, x1 - x0 - 1.3, .3, z1 - z0 - 1.3)
            columns, rows = max(2, round((x1 - x0 - 1.4) / 2)), max(2, round((z1 - z0 - 1.4) / 2))
            for row in range(rows):
                for column in range(columns):
                    spots.append((x0 + 1.6 + column * (x1 - x0 - 3.2) / (columns - 1),
                                  z0 + 1.6 + row * (z1 - z0 - 3.2) / (rows - 1)))
    for seed, (x, z) in enumerate(spots):
        plant(m, flowers, x, height + .3, z, seed)


def export_mesh(collection, step):
    colors = {}
    for obj in collection.objects:
        if obj.type != "MESH":
            continue
        mesh = obj.data
        mesh.calc_loop_triangles()
        color = mesh.materials[0].name
        positions, indices = colors.setdefault(color, ([], []))
        offset = len(positions) // 3
        for v in mesh.vertices:
            positions.extend(round(float(c) / step, 4) + 0.0 for c in (v.co.x, v.co.z, -v.co.y))
        for triangle in mesh.loop_triangles:
            indices.extend(offset + i for i in reversed(triangle.vertices))
    return [{"shape": "mesh", "color": color, "positions": p, "indices": i}
            for color, (p, i) in colors.items()]


def generate_props(options):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    materials = {}
    step = options["step"]
    models = []

    def add(name, category, footprint, build, *args, roof=False):
        definition = {"id": "core:prop/" + name, "group": "yard", "category": category,
                      "footprint": footprint, "lods": []}
        if roof:
            definition["roof"] = True
        for lod in (0, 1):
            if lod == 1 and not definition["lods"][0]:
                definition["lods"].append([])
                continue
            collection = bpy.data.collections.new(f"{name} LOD{lod}")
            scene.collection.children.link(collection)
            effect = build(Model(collection, step, materials, lod == 0), *args)
            if effect:
                definition["effect"] = effect
            definition["lods"].append(export_mesh(collection, step))
            # Lay out both catalog levels in the editable Blender file, not in the export.
            i = len(models)
            origin = Vector(((i % 6) * 30 * step, -(i // 6 * 35 + lod * 16) * step, 0))
            for obj in collection.objects:
                obj.location = origin
            collection.instance_offset = origin
            if lod == 0:
                collection.asset_mark()
                collection.asset_data.description = definition["id"]
                collection.asset_data.tags.new(category)
                if roof:
                    collection.asset_data.tags.new("roof")
        models.append(definition)

    for i, (name, footprint) in enumerate((("compact", (1, 1)), ("twin", (2, 1)), ("tower", (1, 1)))):
        add("roof_ac_" + name, "utility", footprint, ac, i, roof=True)
    for i, (name, footprint) in enumerate((("single", (1, 1)), ("pair", (2, 1)), ("array", (3, 2)))):
        add("roof_solar_" + name, "utility", footprint, solar_panel, i, roof=True)
    for i, name in enumerate(("yagi", "dish", "cellular")):
        add("roof_antenna_" + name, "utility", (1, 1), antenna, i, roof=True)
    add("roof_spire_needle", "utility", (1, 1), spire, False, roof=True)
    add("roof_spire_lattice", "utility", (1, 1), spire, True, roof=True)
    for i, (name, footprint) in enumerate((("rectangular", (3, 2)), ("round", (2, 2)), ("lap", (3, 2)))):
        add("pool_" + name, "pool", footprint, pool, i)
    for name in ("concrete", "mesh", "hedge"):
        add("fence_" + name, "fence", (2, 1), fence, name)
    for kind in ("smoke", "steam"):
        for i, intensity in enumerate(("low", "medium", "high")):
            add(f"industrial_{kind}_{intensity}", "industrial", (1, 1),
                emission_point, kind, i, roof=True)
    add("industrial_chiller_twin", "industrial", (2, 1), chiller, 0, roof=True)
    add("industrial_chiller_quad", "industrial", (3, 2), chiller, 1, roof=True)
    add("industrial_dumpster_lidded", "bin", (1, 1), dumpster, 0)
    add("industrial_dumpster_skip", "bin", (2, 1), dumpster, 1)
    for name, color in (("red", RED), ("blue", BLUE), ("green", GREEN), ("sand", TRIM)):
        add("shipping_container_" + name, "industrial", (3, 1), container, color)
    add("fuel_barrel", "industrial", (1, 1), barrels, False)
    add("fuel_barrel_pallet", "industrial", (1, 1), barrels, True)
    # Appended after the C-55 set so existing Blender asset layout stays stable.
    for i, intensity in ((3, "heavy"), (4, "massive")):
        for kind in ("smoke", "steam"):
            add(f"industrial_{kind}_{intensity}", "industrial", (1, 1),
                emission_point, kind, i, roof=True)
    add("industrial_chiller_hex", "industrial", (4, 2), chiller, 2, roof=True)
    add("industrial_chiller_mega", "industrial", (6, 3), chiller, 3, roof=True)
    for kind in ("empty", "stack", "boxes", "wrapped", "barrels"):
        add("pallet_" + kind, "industrial", (1, 1), pallet_load, kind)
    add("forklift", "industrial", (1, 2), forklift, False)
    add("forklift_loaded", "industrial", (1, 2), forklift, True)
    for shape, footprint in (("square", (1, 1)), ("long", (2, 1)), ("round", (2, 2)), ("corner", (2, 2))):
        for kind in ("grass", "flowers"):
            add(f"planter_{shape}_{kind}", "planter", footprint, planter, shape, kind == "flowers")

    target = Path(options["output"])
    target.mkdir(parents=True, exist_ok=True)
    with (target / "blender-decorations.mts").open("w", encoding="utf-8", newline="\n") as out:
        out.write('// Generated by pnpm blender props; do not edit.\n'
                  'import type { PropDefinition } from "./catalog.mts";\n\n'
                  'export const BLENDER_DECORATIONS: readonly PropDefinition[] = [\n')
        for model in models:
            out.write(f"  {json.dumps(model, separators=(',', ':'), allow_nan=False)},\n")
        out.write("];\n")
    if options["blend"]:
        for screen in bpy.data.screens:
            for area in screen.areas:
                if area.type == "VIEW_3D":
                    view = area.spaces.active
                    view.shading.color_type = "MATERIAL"
                    view.region_3d.view_rotation = Vector((.9, -.75, .9)).to_track_quat("Z", "Y")
                    view.region_3d.view_location = (75 * step, -75 * step, 0)
                    view.region_3d.view_distance = 235 * step
                    view.region_3d.view_perspective = "ORTHO"
        bpy.context.preferences.filepaths.save_version = 0
        bpy.ops.wm.save_as_mainfile(filepath=str(target / "decorations.blend"), compress=True)
    return {"ok": True, "models": len(models), "output": str(target), "issues": []}
