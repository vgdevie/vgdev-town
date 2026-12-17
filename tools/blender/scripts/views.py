from math import cos, radians, sin
from pathlib import Path
from struct import unpack
from tempfile import TemporaryDirectory

import bpy
from mathutils import Quaternion, Vector


def albedo_socket(shader):
    if shader.type == "BSDF_PRINCIPLED":
        return shader.inputs["Base Color"]
    if shader.type in {"EMISSION", "BACKGROUND"}:
        return shader.inputs["Color"]
    if shader.type == "MIX_SHADER":
        # Blender's glTF importer uses a mix with transparency for unlit materials.
        candidates = [
            link.from_node for socket in list(shader.inputs)[1:] for link in socket.links
            if link.from_node.type != "BSDF_TRANSPARENT"
        ]
        if len(candidates) == 1:
            return albedo_socket(candidates[0])
    raise ValueError(f"Cannot extract albedo from shader {shader.type}.")


def make_unlit(material):
    if material.use_nodes:
        tree = material.node_tree
        output = next((node for node in tree.nodes if node.type == "OUTPUT_MATERIAL" and node.is_active_output), None)
        if not output or not output.inputs["Surface"].links:
            raise ValueError(f"Material {material.name!r} has no surface output.")
        source = albedo_socket(output.inputs["Surface"].links[0].from_node)
    else:
        material.use_nodes = True
        tree = material.node_tree
        output = next(node for node in tree.nodes if node.type == "OUTPUT_MATERIAL")
        source = None
    emission = tree.nodes.new("ShaderNodeEmission")
    if source and source.is_linked:
        tree.links.new(source.links[0].from_socket, emission.inputs["Color"])
    else:
        emission.inputs["Color"].default_value = source.default_value if source else material.diffuse_color
    tree.links.new(emission.outputs[0], output.inputs["Surface"])
    for socket in (output.inputs["Volume"], output.inputs["Displacement"]):
        for link in list(socket.links):
            tree.links.remove(link)


def render_scene(pixels, background):
    scene = bpy.data.scenes.new("VGDEV Views")
    scene.world = bpy.data.worlds.new("VGDEV Background")
    scene.world.use_nodes = True
    scene.world.node_tree.nodes.get("Background").inputs["Color"].default_value = (*([background] * 3), 1)
    scene.render.engine = (
        "BLENDER_EEVEE_NEXT" if (4, 2) <= bpy.app.version[:2] < (5, 0) else "BLENDER_EEVEE"
    )
    scene.render.resolution_x = pixels
    scene.render.resolution_y = pixels
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGB"
    scene.render.use_stamp_date = False
    scene.render.use_stamp_render_time = False
    scene.render.use_stamp_memory = False
    scene.render.use_stamp_filename = False
    scene.view_settings.view_transform = "Standard"
    camera = bpy.data.objects.new("VGDEV Camera", bpy.data.cameras.new("VGDEV Camera"))
    camera.data.type = "ORTHO"
    scene.collection.objects.link(camera)
    scene.camera = camera
    return scene


def render(scene, points, direction, path, padding):
    axes = list(zip(*points))
    center = Vector([(min(axis) + max(axis)) / 2 for axis in axes])
    radius = max((point - center).length for point in points)
    if radius <= 0:
        raise ValueError("Cannot frame a model of zero size.")
    rotation = Quaternion() if direction.z == 1 else (-direction).to_track_quat("-Z", "Y")
    projected = [rotation.inverted() @ (point - center) for point in points]
    xs, ys, _ = zip(*projected)
    offset = rotation @ Vector(((min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2, 0))
    camera = scene.camera
    camera.location = center + offset + direction * radius * 2
    camera.rotation_mode = "QUATERNION"
    camera.rotation_quaternion = rotation
    camera.data.clip_start = radius / 100
    camera.data.clip_end = radius * 4
    camera.data.ortho_scale = max(max(xs) - min(xs), max(ys) - min(ys)) * padding
    scene.render.filepath = str(path)
    if "FINISHED" not in bpy.ops.render.render(write_still=True, scene=scene.name):
        raise RuntimeError(f"Blender did not render {path.name}.")
    with path.open("rb") as image:
        header = image.read(24)
    if len(header) != 24 or header[:8] != b"\x89PNG\r\n\x1a\n" or header[12:16] != b"IHDR":
        raise RuntimeError(f"Blender did not write a PNG for {path.name}.")
    return unpack(">II", header[16:24])


def doctor(options):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = render_scene(options["pixels"], options["background"])
    bpy.ops.mesh.primitive_cube_add()
    cube = bpy.context.object
    scene.collection.objects.link(cube)
    with TemporaryDirectory(prefix="vgdev-blender-doctor-") as directory:
        width, height = render(scene, [v.co for v in cube.data.vertices], Vector((0, -1, 0)), Path(directory) / "doctor.png", options["padding"])
    return {
        "ok": True,
        "version": bpy.app.version_string,
        "path": bpy.app.binary_path,
        "render": {"format": "PNG", "width": width, "height": height},
        "issues": [],
    }


def render_views(options, load_model):
    source = Path(options["input"])
    if "FINISHED" not in load_model(source):
        raise RuntimeError("Blender did not finish loading the model.")
    graph = bpy.context.evaluated_depsgraph_get()
    scene = render_scene(options["pixels"], options["background"])
    materials = set()
    points = []
    for obj in bpy.context.scene.objects:
        if obj.type != "MESH" or obj.hide_render:
            continue
        evaluated = obj.evaluated_get(graph)
        mesh = bpy.data.meshes.new_from_object(evaluated)
        copy = bpy.data.objects.new(obj.name, mesh)
        scene.collection.objects.link(copy)
        copy.matrix_world = evaluated.matrix_world.copy()
        materials.update(material for material in mesh.materials if material)
        points.extend(copy.matrix_world @ vertex.co for vertex in mesh.vertices)
    if not points:
        raise ValueError("The model contains no visible mesh vertices.")
    # Do not mutate material data belonging to the source scene.
    flat = {material: material.copy() for material in materials}
    for material in flat.values():
        make_unlit(material)
    for obj in scene.objects:
        if obj.type == "MESH":
            for slot in obj.material_slots:
                if slot.material in flat:
                    slot.material = flat[slot.material]

    alpha = radians(options["preset"]["alphaDegrees"])
    tilt = radians(options["preset"]["tiltDegrees"])
    directions = {
        "n": (0, 1, 0), "e": (1, 0, 0), "s": (0, -1, 0), "w": (-1, 0, 0),
        "top": (0, 0, 1), "ref": (cos(tilt) * cos(alpha), cos(tilt) * sin(alpha), sin(tilt)),
    }
    out = Path(options["out"])
    out.mkdir(parents=True, exist_ok=True)
    files = {}
    for name, direction in directions.items():
        path = out / (name + ".png")
        render(scene, points, Vector(direction), path, options["padding"])
        files[name] = str(path)
    return {"ok": True, "preset": options["preset"]["number"], "files": files, "issues": []}
