import json
import sys
from pathlib import Path

import bpy


def load_model(path):
    if path.suffix.lower() == ".blend":
        return bpy.ops.wm.open_mainfile(filepath=str(path), load_ui=False, use_scripts=False)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    if path.suffix.lower() == ".glb":
        return bpy.ops.import_scene.gltf(filepath=str(path))
    # Do not let the OBJ importer resolve external material libraries.
    with path.open(encoding="utf-8-sig") as source:
        for line in source:
            fields = line.split("#", 1)[0].split()
            if fields and fields[0].lower() in {"mtllib", "call", "csh"}:
                raise ValueError("shape.obj must not reference external files or commands.")
            if fields and fields[0] in {"vt", "vn"}:
                raise ValueError("shape.obj must be exported without UVs or normals.")
    return bpy.ops.wm.obj_import(filepath=str(path), forward_axis="NEGATIVE_Z", up_axis="Y")


def main(command, options):
    if bpy.app.version[0] not in (4, 5):
        return {
            "ok": False,
            "issues": [{
                "code": "BLENDER_VERSION",
                "message": f"Blender {bpy.app.version_string} is unsupported; install Blender 4.x or 5.x.",
            }],
        }
    if command == "check":
        from check import check_bundle
        return check_bundle(options, load_model)
    if command == "adapt":
        from adapt import extract_model
        return extract_model(options, load_model)
    if command == "bake_facades":
        from bake_facades import bake_facades
        return bake_facades(options, load_model)
    if command == "props":
        from decorative_props import generate_props
        return generate_props(options)
    from views import doctor, render_views
    if command == "doctor":
        return doctor(options)
    return render_views(options, load_model)


if __name__ == "__main__":
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(Path(__file__).parent))
    command, parameters = sys.argv[sys.argv.index("--") + 1:]
    response = main(command, json.loads(parameters))
    print("VGDEV_BLENDER_RESULT " + json.dumps(response, allow_nan=False))
