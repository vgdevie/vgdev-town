from math import acos, ceil, degrees, hypot, isclose, isfinite
from pathlib import Path

import bmesh
import bpy
from mathutils.bvhtree import BVHTree

from material_roles import material_role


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


def mass_polygon(mass):
    if mass.get("polygon_m") is not None:
        return [tuple(point) for point in mass["polygon_m"]]
    x, y, width, depth = mass["bbox_m"]
    return [(x, y), (x + width, y), (x + width, y + depth), (x, y + depth)]


def polygon_bounds(polygon):
    return (
        (min(point[0] for point in polygon), min(point[1] for point in polygon)),
        (max(point[0] for point in polygon), max(point[1] for point in polygon)),
    )


def point_segment_distance(point, start, end):
    dx, dy = end[0] - start[0], end[1] - start[1]
    length_squared = dx * dx + dy * dy
    if length_squared == 0:
        return hypot(point[0] - start[0], point[1] - start[1])
    amount = max(
        0,
        min(
            1,
            ((point[0] - start[0]) * dx + (point[1] - start[1]) * dy)
            / length_squared,
        ),
    )
    closest = (start[0] + amount * dx, start[1] + amount * dy)
    return hypot(point[0] - closest[0], point[1] - closest[1])


def point_on_polygon_boundary(point, polygon, tolerance):
    return any(
        point_segment_distance(point, start, end) <= tolerance
        for start, end in zip(polygon, polygon[1:] + polygon[:1])
    )


def point_in_polygon(point, polygon, tolerance):
    if point_on_polygon_boundary(point, polygon, tolerance):
        return True
    inside = False
    previous = polygon[-1]
    for current in polygon:
        if (current[1] > point[1]) != (previous[1] > point[1]):
            crossing_x = (
                (previous[0] - current[0])
                * (point[1] - current[1])
                / (previous[1] - current[1])
                + current[0]
            )
            if point[0] < crossing_x:
                inside = not inside
        previous = current
    return inside


def signed_polygon_area(polygon):
    return sum(
        start[0] * end[1] - end[0] * start[1]
        for start, end in zip(polygon, polygon[1:] + polygon[:1])
    ) / 2


def segment_intersection(a, b, c, d, epsilon):
    def cross(first, second, third):
        return (second[0] - first[0]) * (third[1] - first[1]) - (
            second[1] - first[1]
        ) * (third[0] - first[0])

    def on_segment(point, start, end):
        return (
            min(start[0], end[0]) - epsilon
            <= point[0]
            <= max(start[0], end[0]) + epsilon
            and min(start[1], end[1]) - epsilon
            <= point[1]
            <= max(start[1], end[1]) + epsilon
        )

    values = (cross(a, b, c), cross(a, b, d), cross(c, d, a), cross(c, d, b))
    if values[0] * values[1] < 0 and values[2] * values[3] < 0:
        return True
    return any(
        abs(value) <= epsilon and on_segment(point, start, end)
        for value, point, start, end in (
            (values[0], c, a, b),
            (values[1], d, a, b),
            (values[2], a, c, d),
            (values[3], b, c, d),
        )
    )


def axis_aligned_rectangle(polygon, epsilon):
    if len(polygon) != 4:
        return False
    xs = sorted({point[0] for point in polygon})
    ys = sorted({point[1] for point in polygon})
    return (
        len(xs) == 2
        and len(ys) == 2
        and all(
            abs(start[0] - end[0]) <= epsilon
            or abs(start[1] - end[1]) <= epsilon
            for start, end in zip(polygon, polygon[1:] + polygon[:1])
        )
    )


def mass_is_polygonal(mass, rules):
    return mass.get("polygon_m") is not None and not axis_aligned_rectangle(
        mass_polygon(mass), rules["epsilon"]
    )


def validate_polygon_notes(mass, rules, report):
    polygon = mass.get("polygon_m")
    if polygon is None:
        return
    epsilon = rules["epsilon"]
    if (
        not 3 <= len(polygon) <= rules["maxPolygonVertices"]
        or any(
            len(point) != 2 or not all(isfinite(value) for value in point)
            for point in polygon
        )
    ):
        report(
            "MODEL_POLYGON",
            f"Mass {mass['name']!r} must have 3–{rules['maxPolygonVertices']} finite plan vertices.",
        )
        return
    points = [tuple(point) for point in polygon]
    if len(set(points)) != len(points) or signed_polygon_area(points) <= epsilon:
        report(
            "MODEL_POLYGON",
            f"Mass {mass['name']!r} polygon must be simple, non-degenerate and counterclockwise.",
        )
        return
    edges = list(zip(points, points[1:] + points[:1]))
    if any(
        segment_intersection(*edges[first], *edges[second], epsilon)
        for first in range(len(edges))
        for second in range(first + 1, len(edges))
        if second != first + 1
        and not (first == 0 and second == len(edges) - 1)
    ):
        report(
            "MODEL_POLYGON",
            f"Mass {mass['name']!r} polygon self-intersects.",
        )
        return
    if any(
        not on_grid(value, rules["step"], epsilon)
        for point in points
        for value in point
    ):
        report(
            "MODEL_OFF_GRID",
            f"Mass {mass['name']!r} polygon vertices are not on the {rules['step']} m grid.",
        )
    if any(
        hypot(end[0] - start[0], end[1] - start[1]) < rules["minWall"] - epsilon
        for start, end in edges
    ):
        report(
            "MODEL_WALL_SHORT",
            f"Mass {mass['name']!r} has a wall shorter than {rules['minWall']:g} m.",
        )
    for index, current in enumerate(points):
        previous = points[index - 1]
        following = points[(index + 1) % len(points)]
        first = (previous[0] - current[0], previous[1] - current[1])
        second = (following[0] - current[0], following[1] - current[1])
        denominator = hypot(*first) * hypot(*second)
        if denominator == 0:
            continue
        angle = degrees(
            acos(max(-1, min(1, (first[0] * second[0] + first[1] * second[1]) / denominator)))
        )
        if angle < rules["minWallAngleDeg"] - epsilon:
            report(
                "MODEL_SLIVER",
                f"Mass {mass['name']!r} has an interior angle below {rules['minWallAngleDeg']:g}°.",
            )
            break


def validate_mass_bounds(points, mesh, masses, rules, report):
    tolerance = rules["snapTolerance"]
    epsilon = rules["epsilon"]
    base_points = set()
    wall_base_points = set()
    for face in mesh.polygons:
        face_points = [points[index] for index in face.vertices]
        base_points.update(
            (point.x, point.y) for point in face_points if abs(point.z) <= epsilon
        )
        if min(point.z for point in face_points) <= epsilon and max(
            point.z for point in face_points
        ) > epsilon:
            wall_base_points.update(
                (point.x, point.y)
                for point in face_points
                if abs(point.z) <= epsilon
            )

    polygons = []
    for mass in masses:
        polygon = mass_polygon(mass)
        polygons.append((mass, polygon))
        for vertex in polygon:
            if not any(
                hypot(vertex[0] - point[0], vertex[1] - point[1]) <= tolerance
                for point in base_points
            ):
                hint = (
                    " Add polygon_m for non-rectangular or rotated masses."
                    if mass.get("polygon_m") is None
                    else ""
                )
                report(
                    "MODEL_MASS_BOUNDS",
                    f"Mass {mass['name']!r} plan vertex {list(vertex)} does not match SHAPE within {tolerance:g} m.{hint}",
                )
                break

    unmatched = next(
        (
            point
            for point in wall_base_points
            if not any(
                point_on_polygon_boundary(point, polygon, tolerance)
                for _, polygon in polygons
            )
        ),
        None,
    )
    if unmatched is not None:
        missing_polygon = any(
            mass.get("polygon_m") is None
            and not point_on_polygon_boundary(
                unmatched, polygon, rules["epsilon"]
            )
            for mass, polygon in polygons
        )
        hint = (
            " Add polygon_m for non-rectangular or rotated masses."
            if missing_polygon
            else ""
        )
        report(
            "MODEL_MASS_BOUNDS",
            f"SHAPE plan vertex {list(unmatched)} does not match a declared mass polygon within {tolerance:g} m.{hint}",
        )


def mass_roof_supported(mass, rules):
    roof = mass["roof"]
    if mass_is_polygonal(mass, rules):
        if roof["type"] not in ("flat", "pyramid", "free"):
            return False
        if roof["type"] == "flat":
            return True
        return roof.get("pitch") in ("1:4", "1:2", "1:1")
    if roof["type"] == "free":
        return False
    x, y, width, depth = mass["bbox_m"]
    return roof_height(
        mass, x, y, rules["floor"], rules["pitches"]
    ) is not None and not (
        roof["type"] == "pyramid" and abs(width - depth) > rules["epsilon"]
    )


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
        validate_polygon_notes(mass, rules, report)
        polygon = mass_polygon(mass)
        low, high = polygon_bounds(polygon)
        if not all(on_grid(value, rules["step"], eps) for value in (x, y, width, depth)):
            report("MODEL_OFF_GRID", "A declared mass bounding box is off the pixel grid.")
        if min(width, depth) < rules["minSide"] - eps:
            report("MODEL_MASS_SIZE", "A mass is narrower than the minimum side.")
        expected_bbox = [low[0], low[1], high[0] - low[0], high[1] - low[1]]
        if mass.get("polygon_m") is not None and any(
            abs(actual - declared) > rules["snapTolerance"]
            for actual, declared in zip(mass["bbox_m"], expected_bbox)
        ):
            report(
                "MODEL_MASS_BOUNDS",
                f"Mass {mass['name']!r} bbox_m {mass['bbox_m']} does not match polygon_m bounds {expected_bbox}.",
            )
        if footprint and exceeds_footprint(low, high, footprint, rules):
            report(
                "MODEL_FOOTPRINT",
                f"Declared bbox_m {mass['bbox_m']} exceeds the {footprint[0]}×{footprint[1]} tile footprint.",
            )
        if not mass_roof_supported(mass, rules):
            report("MODEL_ROOF", "The declared roof is missing a supported pitch, ridge or direction, or has no single apex.")


def validate_polygon_roofs(points, masses, rules, report):
    epsilon = rules["epsilon"]
    tolerance = rules["snapTolerance"]
    pitch_values = dict(zip(("1:4", "1:2", "1:1"), rules["pitches"]))
    for mass in masses:
        if not mass_is_polygonal(mass, rules):
            continue
        polygon = mass_polygon(mass)
        eaves = rules["floor"] * mass["floors"]
        for start, end in zip(polygon, polygon[1:] + polygon[:1]):
            at_eaves = any(
                abs(point.z - eaves) <= tolerance
                and point_segment_distance((point.x, point.y), start, end) <= tolerance
                for point in points
            )
            if not at_eaves:
                report(
                    "MODEL_EAVES",
                    f"Mass {mass['name']!r} has no SHAPE wall edge at the declared eave height {eaves:g} m.",
                )
                break
        if mass["roof"]["type"] == "pyramid":
            candidates = [
                (point.x, point.y, point.z)
                for point in points
                if point.z > eaves + epsilon
                and point_in_polygon((point.x, point.y), polygon, tolerance)
            ]
            highest = max((point[2] for point in candidates), default=None)
            apexes = {
                (round(point[0] / epsilon), round(point[1] / epsilon), round(point[2] / epsilon))
                for point in candidates
                if highest is not None and abs(point[2] - highest) <= epsilon
            }
            if len(apexes) != 1:
                report(
                    "MODEL_ROOF",
                    f"Mass {mass['name']!r} pyramid roof must converge at one apex.",
                )
        if mass["roof"]["type"] == "free":
            pitch = pitch_values.get(mass["roof"].get("pitch"))
            if pitch is None:
                report(
                    "MODEL_ROOF",
                    f"Mass {mass['name']!r} free roof must declare its steepest pitch.",
                )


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
    wall_tilt = False
    axes_mismatch = False
    roof_mismatch = False
    free_roof_slopes = {}
    polygonal_masses = [
        mass for mass in masses if mass_is_polygonal(mass, rules)
    ]
    for face, normal in zip(mesh.polygons, normals):
        face_points = [points[index] for index in face.vertices]
        centroid = (
            sum(point.x for point in face_points) / len(face_points),
            sum(point.y for point in face_points) / len(face_points),
            sum(point.z for point in face_points) / len(face_points),
        )
        if min(point.z for point in face_points) <= eps and max(
            point.z for point in face_points
        ) > eps:
            if abs(normal.z) > eps:
                wall_tilt = True
            else:
                boundary_masses = [
                    mass
                    for mass in masses
                    if point_on_polygon_boundary(
                        centroid[:2],
                        mass_polygon(mass),
                        rules["snapTolerance"],
                    )
                ]
                if any(not mass_is_polygonal(mass, rules) for mass in boundary_masses):
                    axes_mismatch |= min(abs(normal.x), abs(normal.y)) > eps
        if eps < abs(normal.z) < 1 - eps:
            horizontal = hypot(normal.x, normal.y)
            matching_masses = [
                mass
                for mass in polygonal_masses
                if point_in_polygon(
                    centroid[:2],
                    mass_polygon(mass),
                    rules["snapTolerance"],
                )
            ]
            if matching_masses:
                slope = horizontal / abs(normal.z)
                if not any(
                    isclose(slope, pitch, abs_tol=rules["snapTolerance"])
                    for pitch in rules["pitches"]
                ):
                    roof_mismatch = True
                for mass in matching_masses:
                    if mass["roof"]["type"] == "free":
                        free_roof_slopes.setdefault(id(mass), []).append(slope)
            elif min(abs(normal.x), abs(normal.y)) > eps or not any(
                isclose(
                    max(abs(normal.x), abs(normal.y)) / abs(normal.z),
                    pitch,
                    abs_tol=eps,
                )
                for pitch in rules["pitches"]
            ):
                roof_mismatch = True
    if wall_tilt:
        report("MODEL_WALL_TILT", "SHAPE contains a wall that is not vertical.")
    if axes_mismatch:
        report("MODEL_AXES", "Rectangular SHAPE walls must align with X or Y.")
    if roof_mismatch:
        report("MODEL_ROOF", "SHAPE has a roof face with an unsupported slope or orientation.")
    validate_polygon_roofs(points, masses, rules, report)
    for mass in polygonal_masses:
        if mass["roof"]["type"] == "free":
            expected = dict(zip(("1:4", "1:2", "1:1"), rules["pitches"])).get(
                mass["roof"].get("pitch")
            )
            if expected is not None and not any(
                isclose(slope, expected, abs_tol=rules["snapTolerance"])
                for slope in free_roof_slopes.get(id(mass), [])
            ):
                report(
                    "MODEL_ROOF",
                    f"Mass {mass['name']!r} free roof does not contain its declared steepest pitch.",
                )
    if not masses:
        if any(
            normal.z >= 1 - eps and not on_grid(points[face.vertices[0]].z, rules["floor"], eps)
            for face, normal in zip(mesh.polygons, normals)
        ):
            report("MODEL_EAVES", "A flat roof is not at a whole floor height.")
        return

    validate_mass_bounds(points, mesh, masses, rules, report)
    declared_low, declared_high = bounds(
            [point for mass in masses for point in mass_polygon(mass)]
    )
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

    def containing_masses(point):
        x, y = point.x, point.y
        return [
            mass
            for mass in masses
            if point_in_polygon(
                (x, y), mass_polygon(mass), rules["snapTolerance"]
            )
        ]

    # Sample inside triangles, not at shared edges where two roof heights may meet.
    mesh.calc_loop_triangles()
    roof_points = [
        sum((points[index] for index in triangle.vertices), points[0] * 0) / 3
        for triangle in mesh.loop_triangles if normals[triangle.polygon_index].z > eps
    ]
    point_masses = [(point, containing_masses(point)) for point in points]
    roof_masses = [(point, containing_masses(point)) for point in roof_points]
    outside = next(
        (point for point, covered in point_masses + roof_masses if not covered),
        None,
    )
    if outside is not None:
        report(
            "MODEL_FOOTPRINT",
            f"SHAPE point ({outside.x:g}, {outside.y:g}) m is outside the declared mass footprints.",
        )
    for point, covered in point_masses:
        if any(
            mass_is_polygonal(mass, rules)
            and mass["roof"]["type"] in ("pyramid", "free")
            for mass in covered
        ):
            continue
        heights = [
            roof_height(mass, point.x, point.y, rules["floor"], rules["pitches"])
            for mass in covered
        ]
        heights = [height for height in heights if height is not None]
        if not heights:
            continue
        height = max(heights)
        if point.z > height + eps:
            report("MODEL_MASS_BOUNDS", "SHAPE extends above the declared mass roofs.")
    for point, covered in roof_masses:
        if any(
            mass_is_polygonal(mass, rules)
            and mass["roof"]["type"] in ("pyramid", "free")
            for mass in covered
        ):
            continue
        heights = [
            roof_height(mass, point.x, point.y, rules["floor"], rules["pitches"])
            for mass in covered
        ]
        heights = [height for height in heights if height is not None]
        if heights and abs(point.z - max(heights)) > eps:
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
            slots[face.material_index].material.name
            if face.material_index < len(slots) and slots[face.material_index].material else ""
            for face in obj.data.polygons
        }
        roles_by_name = {name: material_role(name) for name in names}
        object_roles = set(roles_by_name.values())
        roles.update(object_roles)
        unrecognized = [name for name, role in roles_by_name.items() if role not in rules["materialRoles"]]
        if unrecognized:
            report("MODEL_MATERIAL_ROLE", f"{obj.name} has missing or unrecognized material roles: {sorted(unrecognized)}.")
        if obj == shape and object_roles.intersection({"parapet", "canopy", "roof_unit"}):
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
