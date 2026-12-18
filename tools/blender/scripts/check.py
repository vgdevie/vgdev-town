from math import ceil, isclose, isfinite
from pathlib import Path

import bmesh
import bpy
from mathutils.bvhtree import BVHTree


def on_grid(value, step, epsilon):
    return isfinite(value) and abs(value - round(value / step) * step) <= epsilon


def bounds(points):
    axes = list(zip(*points))
    return [min(axis) for axis in axes], [max(axis) for axis in axes]


def roof_height(mass, x, y, floor, pitches):
    left, bottom, width, depth = mass["bbox_m"]
    roof = mass["roof"]
    kind = roof["type"]
    eaves = floor * mass["floors"]
    if kind == "flat":
        return eaves
    d = {"w": x - left, "s": y - bottom, "e": left + width - x, "n": bottom + depth - y}
    pitch = dict(zip(("1:4", "1:2", "1:1"), pitches)).get(roof.get("pitch"))
    if pitch is None:
        return None
    if kind == "gable":
        ridge = roof.get("ridge")
        if ridge not in ("x", "y"):
            return None
        rise = min(d["s"], d["n"]) if ridge == "x" else min(d["w"], d["e"])
    elif kind == "shed":
        rise = d.get(roof.get("slope_down"))
        if rise is None:
            return None
    else:
        rise = min(d.values())
    return eaves + rise * pitch


def validate_topology(mesh, report):
    topology = bmesh.new()
    try:
        topology.from_mesh(mesh)
        if any(not edge.is_manifold or not edge.is_contiguous for edge in topology.edges) or any(
            not vertex.link_faces for vertex in topology.verts
        ):
            report("MODEL_SHAPE_TOPOLOGY", "SHAPE is not a closed, consistently wound mesh.")
            return
        topology.faces.ensure_lookup_table()
        tree = BVHTree.FromBMesh(topology)
        if tree and any(
            a < b and not set(topology.faces[a].verts).intersection(topology.faces[b].verts)
            for a, b in tree.overlap(tree)
        ):
            report("MODEL_SHAPE_INTERSECTION", "Nonadjacent SHAPE faces intersect.")
        if topology.calc_volume(signed=True) <= 0:
            report("MODEL_SHAPE_NORMALS", "SHAPE normals must point outwards.")
    finally:
        topology.free()


def mass_plan(mass):
    x, y, width, depth = mass["bbox_m"]
    return (x, y), (x + width, y + depth)


def exceeds_footprint(low, high, footprint, rules):
    eps = rules["epsilon"]
    return any(
        low[axis] < -eps or high[axis] > footprint[axis] * rules["tile"] + eps
        for axis in (0, 1)
    )


def validate_masses(masses, footprint, rules, report):
    eps = rules["epsilon"]
    for mass in masses:
        x, y, width, depth = mass["bbox_m"]
        if not all(on_grid(value, rules["step"], eps) for value in (x, y, width, depth)):
            report("MODEL_OFF_GRID", "A declared mass bounding box is off the pixel grid.")
        if min(width, depth) < rules["minSide"] - eps:
            report("MODEL_MASS_SIZE", "A mass is narrower than the minimum side.")
        low, high = mass_plan(mass)
        if footprint and exceeds_footprint(low, high, footprint, rules):
            report(
                "MODEL_FOOTPRINT",
                f"Declared bbox_m {mass['bbox_m']} exceeds the {footprint[0]}×{footprint[1]} tile footprint.",
            )
        if roof_height(mass, x, y, rules["floor"], rules["pitches"]) is None or (
            mass["roof"]["type"] == "pyramid" and abs(width - depth) > eps
        ):
            report("MODEL_ROOF", "The declared roof is missing a supported pitch, ridge or direction, or has no single apex.")


def validate_shape(shape, points, masses, rules, topology, report):
    eps = rules["epsilon"]
    mesh = shape.data
    if topology:
        validate_topology(mesh, report)
    low, high = bounds(points)
    if abs(low[2]) > eps:
        report("MODEL_GROUND", "The lowest point of SHAPE must be Z = 0 (Blender coordinates).")
    if not masses and min(high[axis] - low[axis] for axis in (0, 1)) < rules["minSide"] - eps:
        report("MODEL_MASS_SIZE", "SHAPE is narrower than the minimum mass side.")
    normal_matrix = shape.matrix_world.to_3x3().inverted_safe().transposed()
    normals = [(normal_matrix @ face.normal).normalized() for face in mesh.polygons]
    if any(abs(n.z) <= eps and min(abs(n.x), abs(n.y)) > eps for n in normals):
        report("MODEL_AXES", "SHAPE contains a wall not aligned with X or Y.")
    if any(
        eps < abs(normal.z) < 1 - eps and not (
            min(abs(normal.x), abs(normal.y)) <= eps and
            any(isclose(max(abs(normal.x), abs(normal.y)) / abs(normal.z), pitch, abs_tol=eps)
                for pitch in rules["pitches"])
        )
        for normal in normals
    ):
        report("MODEL_ROOF", "SHAPE has a roof face with an unsupported slope or orientation.")
    if not masses:
        if any(
            normal.z >= 1 - eps and not on_grid(points[face.vertices[0]].z, rules["floor"], eps)
            for face, normal in zip(mesh.polygons, normals)
        ):
            report("MODEL_EAVES", "A flat roof is not at a whole floor height.")
        return

    declared_low, declared_high = bounds([p for mass in masses for p in mass_plan(mass)])
    if any(
        abs(actual - declared) > eps
        for actual_bound, declared_bound in ((low, declared_low), (high, declared_high))
        for actual, declared in zip(actual_bound, declared_bound)
    ):
        report(
            "MODEL_FOOTPRINT",
            f"SHAPE plan bounds {low[:2]} to {high[:2]} m do not match "
            f"declared bbox_m bounds {declared_low} to {declared_high} m from the southwest corner.",
        )
        return

    def outer_roof(point):
        x, y = point.x, point.y
        heights = []
        for mass in masses:
            mx, my, width, depth = mass["bbox_m"]
            if mx - eps <= x <= mx + width + eps and my - eps <= y <= my + depth + eps:
                height = roof_height(mass, x, y, rules["floor"], rules["pitches"])
                if height is not None:
                    heights.append(height)
        return max(heights, default=None)

    # Sample inside triangles, not at shared edges where two roof heights may meet.
    mesh.calc_loop_triangles()
    roof_points = [
        sum((points[index] for index in triangle.vertices), points[0] * 0) / 3
        for triangle in mesh.loop_triangles if normals[triangle.polygon_index].z > eps
    ]
    point_heights = [(p, outer_roof(p)) for p in points]
    roof_heights = [(p, outer_roof(p)) for p in roof_points]
    outside = next((p for p, height in point_heights + roof_heights if height is None), None)
    if outside is not None:
        report(
            "MODEL_FOOTPRINT",
            f"SHAPE point ({outside.x:g}, {outside.y:g}) m is outside the declared mass footprints.",
        )
    if any(p.z > height + eps for p, height in point_heights if height is not None):
        report("MODEL_MASS_BOUNDS", "SHAPE extends above the declared mass roofs.")
    if any(abs(p.z - height) > eps for p, height in roof_heights if height is not None):
        report("MODEL_EAVES", "A roof does not match the declared eave height (floors × floor step) or profile.")


def inspect_model(path, kind, options, report, load_model):
    rules = options["rules"]
    eps = rules["epsilon"]
    try:
        if "FINISHED" not in load_model(Path(path)):
            raise ValueError("Blender did not finish loading the file.")
    except (OSError, RuntimeError, ValueError) as error:
        report("MODEL_READ", str(error))
        return None

    scene = bpy.context.scene
    objects = {obj.name: obj for obj in scene.objects if obj.type == "MESH"}
    for obj in objects.values():
        obj.data.calc_loop_triangles()
    triangles = sum(len(obj.data.loop_triangles) for obj in objects.values())
    triangles_by_object = {
        obj.name: len(obj.data.loop_triangles)
        for obj in objects.values()
    }
    triangles_by_material = {}
    for obj in objects.values():
        slots = obj.material_slots
        for triangle in obj.data.loop_triangles:
            polygon = obj.data.polygons[triangle.polygon_index]
            material = (
                slots[polygon.material_index].material
                if polygon.material_index < len(slots)
                else None
            )
            name = material.name if material else "<unassigned>"
            triangles_by_material[name] = triangles_by_material.get(name, 0) + 1
    triangle_stats = {
        "trianglesByObject": dict(sorted(triangles_by_object.items())),
        "trianglesByMaterial": dict(sorted(triangles_by_material.items())),
    }
    if not triangles or triangles > rules["maxTriangles"]:
        by_object = ", ".join(
            f"{name}={count}" for name, count in triangle_stats["trianglesByObject"].items()
        ) or "none"
        by_material = ", ".join(
            f"{name}={count}" for name, count in triangle_stats["trianglesByMaterial"].items()
        ) or "none"
        report(
            "MODEL_TRIANGLES",
            f"{triangles} triangles; expected 1–{rules['maxTriangles']}. "
            f"By object: {by_object}. By material: {by_material}.",
        )
    if not triangles:
        return {"triangles": triangles, **triangle_stats}

    shape = objects.get("SHAPE")
    details = objects.get("DETAILS")
    if not shape or not shape.data.polygons:
        report("MODEL_SHAPE_MISSING", "Expected one mesh named SHAPE.")
    if set(objects) - ({"SHAPE"} if kind == "obj" else {"SHAPE", "DETAILS"}):
        report("MODEL_SEPARATION", "Use only SHAPE and separate DETAILS meshes (SHAPE only in OBJ).")
    if kind != "obj" and options.get("detailsExpected") and (not details or not details.data.polygons):
        report("MODEL_SEPARATION", "notes.json declares details, but no DETAILS mesh was found.")
    if kind == "blend":
        units = scene.unit_settings
        if units.system != "METRIC" or abs(units.scale_length - 1) > eps:
            report("MODEL_UNITS", "Use metric units with scale length 1.")
        if any(
            obj.modifiers or not obj.matrix_world.is_identity
            for obj in objects.values()
        ):
            report("MODEL_TRANSFORMS", "Apply all transforms and modifiers before exporting.")

    roles = set()
    for obj in objects.values():
        if kind == "obj":
            break
        slots = obj.material_slots
        names = {
            slots[face.material_index].name
            if face.material_index < len(slots) and slots[face.material_index].material else ""
            for face in obj.data.polygons
        }
        roles.update(names)
        if names - set(rules["materialRoles"]):
            report("MODEL_MATERIAL_ROLE", f"{obj.name} has missing or unrecognized material roles: {sorted(names - set(rules['materialRoles']))}.")
        if obj == shape and names.intersection({"parapet", "canopy", "roof_unit"}):
            report("MODEL_SEPARATION", "Parapets, canopies and roof equipment belong in DETAILS.")
    declared_roles = set(options["roles"])
    if kind != "obj" and declared_roles and (undeclared := (roles - {""}) - declared_roles):
        report("MODEL_MATERIAL_NOTES", f"Material roles missing from notes.json: {sorted(undeclared)}.")

    by_object = {
        obj.name: [obj.matrix_world @ vertex.co for vertex in obj.data.vertices]
        for obj in objects.values()
    }
    points = [p for vertices in by_object.values() for p in vertices]
    if any(not isfinite(value) for p in points for value in p):
        report("MODEL_COORDINATES", "The mesh contains nonfinite coordinates.")
        return {"triangles": triangles}
    off_grid = sum(not all(on_grid(value, rules["step"], eps) for value in p) for p in points)
    if off_grid:
        report("MODEL_OFF_GRID", f"{off_grid} vertices are not on the {rules['step']} m grid.")
    low, high = bounds(points)
    footprint = options.get("footprint")
    extent_tiles = [ceil((high[axis] - low[axis] - eps) / rules["tile"]) for axis in (0, 1)]
    if footprint and exceeds_footprint(low, high, footprint, rules):
        report(
            "MODEL_FOOTPRINT",
            f"Geometry plan bounds {low[:2]} to {high[:2]} m exceed the "
            f"{footprint[0]}×{footprint[1]} tile footprint from the southwest corner.",
        )
    elif not footprint and max(extent_tiles) > rules["maxTiles"]:
        report("MODEL_FOOTPRINT", f"Mesh spans {extent_tiles[0]}×{extent_tiles[1]} tiles; maximum is {rules['maxTiles']} per side.")

    stats = {
        "triangles": triangles,
        **triangle_stats,
        "footprintTiles": footprint or extent_tiles,
    }
    if shape and shape.data.polygons:
        shape_points = by_object["SHAPE"]
        validate_shape(
            shape, shape_points, options.get("masses", []), rules,
            kind != "glb", report,
        )
        stats["shapeBoundsMeters"] = bounds(shape_points)
    if roles:
        stats["materialRoles"] = sorted(roles - {""})
    if kind == "glb":
        stats["textureRoles"] = sorted(declared_roles - roles)
    return stats


def check_bundle(options, load_model):
    issues = []
    files = {}

    def report_notes(code, message):
        entry = {"code": code, "file": "notes.json", "message": message}
        if entry not in issues:
            issues.append(entry)

    validate_masses(options.get("masses", []), options.get("footprint"), options["rules"], report_notes)
    for kind, file in (("obj", "shape.obj"), ("glb", "visual.glb"), ("blend", "building_ref.blend")):
        if not options[kind]:
            continue

        def report(code, message):
            issues.append({"code": code, "file": file, "message": message})

        stats = inspect_model(options[kind], kind, options, report, load_model)
        if stats is not None:
            files[file] = stats
    reference = files.get("shape.obj", {}).get("shapeBoundsMeters")
    for file in ("visual.glb", "building_ref.blend"):
        candidate = files.get(file, {}).get("shapeBoundsMeters")
        if reference and candidate and any(
            abs(a - b) > options["rules"]["epsilon"]
            for ref, actual in zip(reference, candidate) for a, b in zip(ref, actual)
        ):
            issues.append({"code": "MODEL_AXES", "file": file, "message": "SHAPE bounds do not match shape.obj after axis conversion."})
    return {
        "ok": not issues,
        "version": bpy.app.version_string,
        "sourceScene": "checked" if options["blend"] else "not-checked",
        "files": files,
        "issues": issues,
    }
