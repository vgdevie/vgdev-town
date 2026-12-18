import sys
from pathlib import Path

import bpy


root = Path(sys.argv[sys.argv.index("--") + 1])
for name in ("valid", "off grid", "missing role", "over budget"):
    folder = root / name
    folder.mkdir()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.scene.unit_settings.system = "METRIC"
    bpy.ops.mesh.primitive_cube_add()
    shape = bpy.context.object
    shape.name = "SHAPE"
    for vertex in shape.data.vertices:
        for axis, extent in enumerate((5, 7.5, 3.125)):
            vertex.co[axis] = (vertex.co[axis] + 1) * extent / 2
        if name == "off grid" and vertex.co.x > 0:
            vertex.co.x += 0.125
    if name != "missing role":
        material = bpy.data.materials.new("wall_main")
        material.use_nodes = True
        material.node_tree.nodes.get("Principled BSDF").inputs["Base Color"].default_value = (1, 0, 0, 1)
        shape.data.materials.append(material)
    else:
        shape.data.materials.append(bpy.data.materials.new("Material"))
    bpy.ops.wm.obj_export(
        filepath=str(folder / "shape.obj"), forward_axis="NEGATIVE_Z", up_axis="Y",
        export_uv=False, export_normals=False, export_materials=False,
    )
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
