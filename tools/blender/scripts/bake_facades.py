import json
from pathlib import Path

import bpy
from mathutils import Vector

from views import make_unlit, render_scene


def bake_facades(options, load_model):
    source = Path(options["input"])
    if "FINISHED" not in load_model(source):
        raise ValueError("Blender did not import visual.glb.")
    shape = json.loads(Path(options["masses"]).read_text(encoding="utf-8"))
    bounds = shape.get("bounds_px")
    masses = shape.get("masses")
    if (
        not isinstance(bounds, list)
        or len(bounds) != 4
        or not isinstance(masses, list)
        or not masses
    ):
        raise ValueError("masses must be a shape.json with bounds_px and masses.")

    original_scene = bpy.context.scene
    shape_object = original_scene.objects.get("SHAPE")
    if shape_object is None or shape_object.type != "MESH":
        raise ValueError("visual.glb must contain a SHAPE mesh.")
    shape_mesh = shape_object.evaluated_get(
        bpy.context.evaluated_depsgraph_get()
    )
    shape_points = [
        shape_object.matrix_world @ vertex.co for vertex in shape_mesh.data.vertices
    ]
    if not shape_points:
        raise ValueError("visual.glb SHAPE mesh has no vertices.")

    step = options["step"]
    offset_x = min(point.x for point in shape_points) - bounds[0] * step
    offset_y = min(point.y for point in shape_points) - bounds[1] * step
    scene = render_scene(1, options["background"])
    scene.render.film_transparent = True
    scene.render.image_settings.color_mode = "RGBA"

    graph = bpy.context.evaluated_depsgraph_get()
    materials = {
        material
        for obj in original_scene.objects
        if obj.type == "MESH"
        for material in obj.data.materials
        if material
    }
    flat = {}
    for material in materials:
        duplicate = material.copy()
        make_unlit(duplicate)
        flat[material] = duplicate

    for obj in original_scene.objects:
        if obj.type != "MESH" or obj.hide_render:
            continue
        evaluated = obj.evaluated_get(graph)
        mesh = bpy.data.meshes.new_from_object(evaluated)
        copy = bpy.data.objects.new(obj.name, mesh)
        scene.collection.objects.link(copy)
        copy.matrix_world = evaluated.matrix_world.copy()
        for slot in copy.material_slots:
            if slot.material in flat:
                slot.material = flat[slot.material]

    output = Path(options["out"])
    output.mkdir(parents=True, exist_ok=True)
    camera = scene.camera
    sides = {
        "n": (Vector((0, 1, 0)), 1),
        "e": (Vector((1, 0, 0)), 0),
        "s": (Vector((0, -1, 0)), 1),
        "w": (Vector((-1, 0, 0)), 0),
    }
    rendered = []
    for mass in masses:
        mass_id = mass.get("id")
        rect = mass.get("rect_px")
        floors = mass.get("floors")
        floor_height = mass.get("floor_height_px")
        ground_height = mass.get("ground_floor_height_px", floor_height)
        if (
            not isinstance(mass_id, str)
            or not mass_id.isascii()
            or not mass_id.replace("_", "a").isalnum()
            or not isinstance(rect, list)
            or len(rect) != 4
            or any(not isinstance(value, int) for value in rect)
            or not isinstance(floors, int)
            or not isinstance(floor_height, int)
            or not isinstance(ground_height, int)
        ):
            raise ValueError("shape.json contains an invalid mass.")
        x, z, width_px, depth_px = rect
        height_px = ground_height + (floors - 1) * floor_height
        if width_px <= 0 or depth_px <= 0 or height_px <= 0:
            raise ValueError(f"Mass {mass_id} has invalid facade dimensions.")

        width_m = width_px * step
        height_m = height_px * step
        center = Vector(
            (
                offset_x + (x + width_px / 2) * step,
                offset_y + (z + depth_px / 2) * step,
                height_m / 2,
            )
        )
        for side, (direction, horizontal_axis) in sides.items():
            image_width = width_px if horizontal_axis else depth_px
            plane_offset = (
                width_px * step / 2
                if side in ("e", "w")
                else depth_px * step / 2
            )
            target = center.copy()
            if side == "n":
                target.y += plane_offset
            elif side == "s":
                target.y -= plane_offset
            elif side == "e":
                target.x += plane_offset
            else:
                target.x -= plane_offset

            camera.location = target + direction * 2
            camera.rotation_mode = "QUATERNION"
            camera.rotation_quaternion = (-direction).to_track_quat("-Z", "Y")
            camera.data.ortho_scale = image_width * step
            camera.data.clip_start = 0.01
            camera.data.clip_end = 3
            scene.render.resolution_x = image_width
            scene.render.resolution_y = height_px
            scene.render.resolution_percentage = 100
            path = output / f"{mass_id}_{side}.png"
            scene.render.filepath = str(path)
            if "FINISHED" not in bpy.ops.render.render(
                write_still=True, scene=scene.name
            ):
                raise RuntimeError(f"Blender did not render {path.name}.")
            rendered.append(
                {
                    "mass": mass_id,
                    "side": side,
                    "file": str(path),
                    "width_px": image_width,
                    "height_px": height_px,
                }
            )
    return {"ok": True, "facades": rendered, "issues": []}
