import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from check import check_bundle
from main import load_model

RULES = json.loads(__VGDEV_RULES__)
SCHEMA = json.loads(__VGDEV_NOTES_SCHEMA__)


def schema_errors(value, schema, path="$"):
    if "$ref" in schema:
        target = SCHEMA
        for key in schema["$ref"].removeprefix("#/").split("/"):
            target = target[key]
        yield from schema_errors(value, target, path)
        return
    expected = schema.get("type")
    valid_type = {
        "object": lambda v: isinstance(v, dict),
        "array": lambda v: isinstance(v, list),
        "string": lambda v: isinstance(v, str),
        "boolean": lambda v: isinstance(v, bool),
        "integer": lambda v: isinstance(v, int) and not isinstance(v, bool),
        "number": lambda v: isinstance(v, (int, float)) and not isinstance(v, bool),
    }
    if expected and not valid_type[expected](value):
        yield f"{path}: expected {expected}"
        return
    if "const" in schema and value != schema["const"]:
        yield f"{path}: expected {schema['const']!r}"
    if "enum" in schema and value not in schema["enum"]:
        yield f"{path}: expected one of {schema['enum']!r}"
    if isinstance(value, dict):
        for key in schema.get("required", []):
            if key not in value:
                yield f"{path}/{key}: required"
        for key, child in schema.get("properties", {}).items():
            if key in value:
                yield from schema_errors(value[key], child, f"{path}/{key}")
    elif isinstance(value, list):
        if len(value) < schema.get("minItems", 0) or len(value) > schema.get("maxItems", float("inf")):
            yield f"{path}: invalid array length"
        prefix = schema.get("prefixItems", [])
        for index, item in enumerate(value):
            child = prefix[index] if index < len(prefix) else schema.get("items")
            if isinstance(child, dict):
                yield from schema_errors(item, child, f"{path}/{index}")
    elif isinstance(value, str):
        import re
        if len(value) < schema.get("minLength", 0):
            yield f"{path}: string is too short"
        if "pattern" in schema and not re.search(schema["pattern"], value):
            yield f"{path}: invalid format"
    elif isinstance(value, (int, float)) and not isinstance(value, bool):
        import math
        if not math.isfinite(value) or value < schema.get("minimum", float("-inf")) or value > schema.get("maximum", float("inf")) or value <= schema.get("exclusiveMinimum", float("-inf")):
            yield f"{path}: number is out of range"


def run(folder):
    issues = []
    def issue(code, message):
        issues.append({"code": code, "message": message})

    required = ("shape.obj", "visual.glb", "building_ref.blend", "iso.png", "notes.json")
    for name in required:
        if not (folder / name).is_file():
            issue("MODEL_INPUT", f"Missing {name}")
    if issues:
        return {"ok": False, "issues": issues}
    try:
        notes = json.loads((folder / "notes.json").read_text(encoding="utf-8-sig"))
    except (OSError, ValueError) as error:
        return {"ok": False, "issues": [{"code": "MODEL_NOTES", "message": str(error)}]}
    for message in schema_errors(notes, SCHEMA):
        issue("MODEL_NOTES", message)
    if not isinstance(notes, dict):
        return {"ok": False, "issues": issues}
    if issues:
        return {"ok": False, "issues": issues}
    if not notes.get("footprint_tiles") or not notes.get("masses"):
        issue("MODEL_NOTES", "footprint_tiles and at least one mass are required")
    elif len(notes["masses"]) > RULES["maxMasses"]:
        issue("MODEL_MASS_COUNT", f"At most {RULES['maxMasses']} masses are allowed")
    roles = [entry["role"] for entry in notes.get("materials", []) if isinstance(entry, dict) and "role" in entry]
    if any(role not in RULES["materialRoles"] for role in roles):
        issue("MODEL_MATERIAL_ROLE", "Unknown role in notes.json")
    if issues:
        return {"ok": False, "issues": issues}
    options = {
        "obj": str(folder / "shape.obj"),
        "glb": str(folder / "visual.glb"),
        "blend": str(folder / "building_ref.blend"),
        "footprint": notes["footprint_tiles"],
        "masses": notes["masses"],
        "roles": roles,
        "detailsExpected": bool(notes.get("details")),
        "rules": RULES,
    }
    return check_bundle(options, load_model)


if __name__ == "__main__":
    import bpy
    if bpy.app.version[0] not in (4, 5):
        result = {"ok": False, "issues": [{"code": "BLENDER_VERSION", "message": "Use Blender 4.x or 5.x"}]}
    else:
        args = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
        if len(args) != 1 or not Path(args[0]).is_dir():
            result = {"ok": False, "issues": [{"code": "MODEL_INPUT", "message": "Pass one bundle directory after --"}]}
        else:
            result = run(Path(args[0]).resolve())
    print("VGDEV_EXTERNAL_CHECK " + json.dumps(result, ensure_ascii=False, allow_nan=False))
    if not result["ok"]:
        sys.exit(1)
