import json
from math import cos, dist, sin
from pathlib import Path
from struct import unpack_from

import bpy

from material_roles import material_role


def texture_source(info, model, source, json_end, out):
    texture = model["textures"][info["index"]]
    i = texture["source"]
    image = model["images"][i]
    extension = {"image/png": "png", "image/jpeg": "jpeg"}[image["mimeType"]]
    filename = f"texture-{i}.{extension}"
    view = model["bufferViews"][image["bufferView"]]
    start = json_end + 8 + view.get("byteOffset", 0)
    (out / filename).write_bytes(source[start:start + view["byteLength"]])
    sampler = model["samplers"][texture["sampler"]] if "sampler" in texture else {}
    transform = info.get("extensions", {}).get("KHR_texture_transform", {})
    return {
        "image": filename,
        "wrap": [sampler.get("wrapS", 10497), sampler.get("wrapT", 10497)],
        "texCoord": transform.get("texCoord", info.get("texCoord", 0)),
        "transform": transform,
    }


def read_materials(path, out):
    source = path.read_bytes()
    json_end = 20 + unpack_from("<I", source, 12)[0]
    model = json.loads(source[20:json_end])
    materials = {}
    for material in model["materials"]:
        name = material["name"]
        pbr = material.get("pbrMetallicRoughness", {})
        result = {"role": material_role(name), "linear": pbr.get("baseColorFactor", [1, 1, 1, 1])[:3]}
        if info := pbr.get("baseColorTexture"):
            result.update(texture_source(info, model, source, json_end, out))
        if info := material.get("emissiveTexture"):
            result["emissive"] = {
                **texture_source(info, model, source, json_end, out),
                "linear": material.get("emissiveFactor", [0, 0, 0]),
            }
        materials[name] = result
    return materials


def source_uv(mesh, loops, material):
    if "image" not in material:
        return None
    layer = mesh.uv_layers[material["texCoord"]]
    transform = material["transform"]
    sx, sy = transform.get("scale", [1, 1])
    dx, dy = transform.get("offset", [0, 0])
    angle = transform.get("rotation", 0)
    result = []
    for i in loops:
        u, v = layer.data[i].uv
        x, y = u * sx, (1 - v) * sy
        result.append([dx + cos(angle) * x - sin(angle) * y, dy + sin(angle) * x + cos(angle) * y])
    return result


def extract_model(options, load_model):
    source = Path(options["input"])
    if "FINISHED" not in load_model(source):
        raise ValueError("Blender did not import visual.glb.")
    out = Path(options["out"])
    source_materials = read_materials(source, out)
    step = options["step"]
    material_ids = {}
    materials = []
    faces = []
    for name in ("SHAPE", "DETAILS"):
        obj = bpy.context.scene.objects.get(name)
        if obj is None:
            continue
        mesh = obj.data
        points = [obj.matrix_world @ vertex.co for vertex in mesh.vertices]
        snapped = [tuple(round(c / step) for c in point) for point in points]
        if any(dist(p, tuple(c * step for c in q)) > options["snapTolerance"] for p, q in zip(points, snapped)):
            return {"ok": False, "issues": [{
                "code": "MODEL_OFF_GRID", "message": f"{name} exceeds the grid snap tolerance."
            }]}
        mesh.calc_loop_triangles()
        for triangle in mesh.loop_triangles:
            polygon = mesh.polygons[triangle.polygon_index]
            material = obj.material_slots[polygon.material_index].material
            source_material = source_materials[material.name]
            if material.name not in material_ids:
                index = len(materials)
                materials.append(source_material)
                material_ids[material.name] = index
            points_px = [snapped[i] for i in triangle.vertices]
            faces.append({
                "shape": name == "SHAPE",
                "points": points_px,
                "material": material_ids[material.name],
                "uv": source_uv(mesh, triangle.loops, source_material),
                "emissiveUv": source_uv(mesh, triangle.loops, source_material["emissive"])
                if "emissive" in source_material else None,
            })
    (out / "faces.json").write_text(json.dumps({"faces": faces, "materials": materials}), encoding="utf-8")
    return {"ok": True, "issues": []}
