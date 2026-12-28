import json
import sys
from pathlib import Path
from zipfile import ZipFile

import bpy


def polygon_windows(shape):
    step = 0.3125
    size = 16
    mesh = shape.data
    mesh.update()
    wall = mesh.materials[0]
    roof = wall.copy()
    roof.name = "roof"
    mesh.materials.append(roof)
    nodes = wall.node_tree.nodes
    shader = nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = (1, 1, 1, 1)
    image = bpy.data.images.new("rectangular-windows", width=size, height=size)
    image.pixels[:] = [
        channel
        for y in range(size)
        for x in range(size)
        for channel in ((0, 0, 1, 1) if 2 <= x < 6 and 3 <= y < 7 else (1, 0, 0, 1))
    ]
    image.pack()
    texture = nodes.new("ShaderNodeTexImage")
    texture.image = image
    wall.node_tree.links.new(texture.outputs["Color"], shader.inputs["Base Color"])
    uv = mesh.uv_layers.new()
    for face in mesh.polygons:
        if face.normal.z != 0:
            face.material_index = 1
            continue
        start, end = (mesh.vertices[i].co for i in face.vertices[:2])
        horizontal = (end - start).normalized()
        for loop in face.loop_indices:
            p = mesh.vertices[mesh.loops[loop].vertex_index].co
            uv.data[loop].uv = ((p - start).dot(horizontal) / (step * size), p.z / (step * size))


def textured_windows(shape, emissive, light_frame=False):
    material = shape.data.materials[0]
    nodes = material.node_tree.nodes
    shader = nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = (1, 1, 1, 1)

    def texture(name, values, slot):
        node = nodes.new("ShaderNodeTexImage")
        node.image = bpy.data.images.new(name, width=len(values), height=1)
        node.image.pixels[:] = [channel for rgb in values for channel in (*rgb, 1)]
        node.image.pack()
        material.node_tree.links.new(node.outputs["Color"], shader.inputs[slot])
        return node

    # The middle texels straddle the DeltaE 3 threshold (2.93 and 3.06).
    colors = [(0, 0, 1), (0, 0, 232 / 255), (0, 0, 231 / 255), (0, 1, 0), (1, 0, 0)]
    if light_frame:
        wall = (243 / 255, 223 / 255, 188 / 255)
        frame = (1, 246 / 255, 223 / 255)
        colors = [wall, frame, (0, 0, 1), wall, frame]
    texture("fixture-colors", colors, "Base Color")
    base_uv = shape.data.uv_layers.active
    emissive_uv = shape.data.uv_layers.new(name="Window mask UV") if emissive else None
    if emissive:
        shader.inputs["Emission Strength"].default_value = 1
        mask = texture("fixture-mask", [(0, 0, 0)] * 3 + [(1, 1, 1), (0, 0, 0)], "Emission Color")
        uv_node = nodes.new("ShaderNodeUVMap")
        uv_node.uv_map = emissive_uv.name
        material.node_tree.links.new(uv_node.outputs["UV"], mask.inputs["Vector"])
    for loop in shape.data.loops:
        u = shape.data.vertices[loop.vertex_index].co.x / 5
        base_uv.data[loop.index].uv = (u, 0.5)
        if emissive_uv is not None:
            emissive_uv.data[loop.index].uv = (u + 0.2, 0.5)


def facade_fixture(shape):
    def paint(name, color):
        material = bpy.data.materials.new(name)
        material.use_nodes = True
        material.node_tree.nodes.get("Principled BSDF").inputs["Base Color"].default_value = (*color, 1)
        return material

    material = shape.data.materials[0]
    nodes = material.node_tree.nodes
    texture = nodes.new("ShaderNodeTexImage")
    texture.image = bpy.data.images.new("fixture-wall", width=2, height=1)
    texture.image.pixels[:] = [1, 0, 0, 1, 1, 1, 0, 1]
    texture.image.pack()
    material.node_tree.links.new(texture.outputs["Color"], nodes.get("Principled BSDF").inputs["Base Color"])
    for polygon in shape.data.polygons:
        for loop in polygon.loop_indices:
            vertex = shape.data.vertices[shape.data.loops[loop].vertex_index].co
            shape.data.uv_layers.active.data[loop].uv = (vertex.x / 5, 0.5)

    vertices, faces, roles = [], [], []

    def quad(points, role):
        faces.append(tuple(range(len(vertices), len(vertices) + 4)))
        vertices.extend(tuple(value * 0.3125 for value in point) for point in points)
        roles.append(role)

    def south(x0, x1, y, z0, z1, role):
        quad([(x0, y, z0), (x1, y, z0), (x1, y, z1), (x0, y, z1)], role)

    south(4, 9, 2, 4, 9, 0)
    south(11, 16, 2, 4, 9, 0)
    south(3, 17, 2, 0, 3, 1)
    # Faces behind the south wall, including one facing out from inside.
    south(2, 7, 4, 4, 9, 0)
    quad([(9, 4, 4), (9, 4, 9), (14, 4, 9), (14, 4, 4)], 0)
    # A real projection: the east canopy must stay in LOD0 and appear in LOD1.
    quad([(20, 8, 4), (20, 16, 4), (20, 16, 9), (20, 8, 9)], 1)
    quad([(18, 8, 9), (20, 8, 9), (20, 16, 9), (18, 16, 9)], 1)

    mesh = bpy.data.meshes.new("DETAILS")
    mesh.from_pydata(vertices, [], faces)
    mesh.materials.append(paint("glass", (0, 0, 0.7)))
    mesh.materials.append(paint("wall_accent", (0, 1, 0)))
    for polygon, role in zip(mesh.polygons, roles):
        polygon.material_index = role
    bpy.context.collection.objects.link(bpy.data.objects.new("DETAILS", mesh))


def polygon_mass(polygon, apex=None, top_shift=(0, 0)):
    eaves = 3.125
    vertices = (
        [(x, y, 0) for x, y in polygon]
        + [(x + top_shift[0], y + top_shift[1], eaves) for x, y in polygon]
    )
    count = len(polygon)
    faces = [tuple(reversed(range(count)))]
    faces.extend(
        (index, (index + 1) % count, count + (index + 1) % count, count + index)
        for index in range(count)
    )
    if apex is None:
        faces.append(tuple(range(count, 2 * count)))
    else:
        apex_index = len(vertices)
        vertices.append((*apex, eaves + 5))
        faces.extend(
            (count + index, count + (index + 1) % count, apex_index)
            for index in range(count)
        )
    mesh = bpy.data.meshes.new("SHAPE")
    mesh.from_pydata(vertices, [], faces)
    material = bpy.data.materials.new("wall_main")
    material.use_nodes = True
    material.node_tree.nodes.get("Principled BSDF").inputs["Base Color"].default_value = (1, 0, 0, 1)
    mesh.materials.append(material)
    shape = bpy.data.objects.new("SHAPE", mesh)
    bpy.context.collection.objects.link(shape)
    bpy.context.view_layer.objects.active = shape
    shape.select_set(True)
    return shape


def roof_sections():
    sections = []
    for x, floors, color in [(0, 1, (0, 1, 0)), (7.5, 2, (0, 0, 1))]:
        shape = polygon_mass([(x, 0), (x + 5, 0), (x + 5, 7.5), (x, 7.5)])
        for vertex in shape.data.vertices:
            vertex.co.z *= floors
        roof = bpy.data.materials.new("roof")
        roof.use_nodes = True
        roof.node_tree.nodes.get("Principled BSDF").inputs["Base Color"].default_value = (*color, 1)
        shape.data.materials.append(roof)
        shape.data.polygons[-1].material_index = 1
        sections.append(shape)
    shape = sections[0]
    bpy.context.view_layer.objects.active = shape
    bpy.ops.object.join()
    return shape


root = Path(sys.argv[sys.argv.index("--") + 1])
for name in (
    "valid", "off grid", "missing role", "over budget", "facade",
    "color windows", "emissive windows", "light frame", "offset parcel", "triangle",
    "octagonal pyramid", "free roof", "rotated 30", "L wing", "acute angle",
    "short wall", "tilted wall", "roof sections",
):
    folder = root / name
    folder.mkdir()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.scene.unit_settings.system = "METRIC"
    polygon_fixtures = {
        "triangle": ([(0, 0), (10, 0), (5, 7.5)], None),
        "octagonal pyramid": (
            [
                (2.8125, 0), (7.1875, 0), (10, 2.8125), (10, 7.1875),
                (7.1875, 10), (2.8125, 10), (0, 7.1875), (0, 2.8125),
            ],
            (5, 5),
        ),
        "free roof": (
            [
                (2.8125, 0), (7.1875, 0), (10, 2.8125), (10, 7.1875),
                (7.1875, 10), (2.8125, 10), (0, 7.1875), (0, 2.8125),
            ],
            (5, 5),
        ),
        "tilted wall": (
            [(1.25, 1.25), (6.25, 1.25), (6.25, 6.25), (1.25, 6.25)],
            None,
            (0.625, 0),
        ),
        "rotated 30": (
            [(2.5, 1.25), (6.875, 3.75), (5.625, 5.9375), (1.25, 3.4375)],
            None,
        ),
        "L wing": (
            [(0, 0), (5, 0), (5, 2.5), (7.5, 5), (5.625, 6.875), (3.125, 4.375), (0, 4.375)],
            None,
        ),
        "acute angle": ([(5, 0), (6.25, 10), (3.75, 10)], None),
        "short wall": ([(0, 0), (0.9, 0), (0.9, 5), (0, 5)], None),
    }
    if name == "roof sections":
        shape = roof_sections()
    elif name in polygon_fixtures:
        shape = polygon_mass(*polygon_fixtures[name])
        if name in ("octagonal pyramid", "rotated 30"):
            polygon_windows(shape)
    else:
        bpy.ops.mesh.primitive_cube_add()
        shape = bpy.context.object
        shape.name = "SHAPE"
        for vertex in shape.data.vertices:
            for axis, extent in enumerate((5, 7.5, 3.125)):
                vertex.co[axis] = (vertex.co[axis] + 1) * extent / 2
                if name == "facade" and axis < 2:
                    vertex.co[axis] += 0.625
                if name == "offset parcel" and axis < 2:
                    vertex.co[axis] += (6.25, 8.75)[axis]
            if name == "off grid" and vertex.co.x > 0:
                vertex.co.x += 0.125
    if name == "missing role":
        shape.data.materials.append(bpy.data.materials.new("Material"))
    elif name != "roof sections":
        material = bpy.data.materials.new("wall_main")
        material.use_nodes = True
        material.node_tree.nodes.get("Principled BSDF").inputs["Base Color"].default_value = (1, 0, 0, 1)
        shape.data.materials.append(material)
    bpy.ops.wm.obj_export(
        filepath=str(folder / "shape.obj"), forward_axis="NEGATIVE_Z", up_axis="Y",
        export_uv=False, export_normals=False, export_materials=False,
    )
    if name == "facade":
        facade_fixture(shape)
    if name in ("color windows", "emissive windows", "light frame"):
        textured_windows(shape, name == "emissive windows", name == "light frame")
    if name == "over budget":
        vertices = []
        faces = []
        for _ in range(1244):
            start = len(vertices)
            vertices.extend(
                [(0, 0, 0), (0.3125, 0, 0), (0.3125, 0.3125, 0), (0, 0.3125, 0)]
            )
            faces.append(tuple(range(start, start + 4)))
        mesh = bpy.data.meshes.new("DETAILS")
        mesh.from_pydata(vertices, [], faces)
        details = bpy.data.objects.new("DETAILS", mesh)
        bpy.context.collection.objects.link(details)
        details.data.materials.append(material)
    bpy.ops.export_scene.gltf(filepath=str(folder / "visual.glb"))

    text = bpy.data.texts.new("autoexec_marker.py")
    text.write(f"with open({str(root / 'autoexec-ran')!r}, 'w') as marker:\n    marker.write('ran')\n")
    text.use_module = True
    bpy.ops.wm.save_as_mainfile(filepath=str(folder / "building_ref.blend"))

    if name == "offset parcel":
        notes = {
            "schema": "building-ref-notes/1",
            "footprint_tiles": [3, 2],
            "masses": [{"name": "main", "bbox_m": [6.25, 8.75, 5, 7.5], "floors": 1, "roof": {"type": "flat"}}],
            "materials": [{"role": "wall_main", "hex": "#ff0000"}],
        }
        (folder / "notes.json").write_text(json.dumps(notes), encoding="utf-8")
        with ZipFile(root / "parcel.zip", "w") as archive:
            for file in ("shape.obj", "visual.glb", "notes.json"):
                archive.write(folder / file, file)
