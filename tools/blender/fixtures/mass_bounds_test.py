import sys
from pathlib import Path
from types import SimpleNamespace

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from check import validate_mass_bounds

points = [
    SimpleNamespace(x=x, y=y, z=z)
    for x, y, z in [
        (0, 0, 0), (2, 0, 0), (2, 2, 0), (0, 2, 0),
        (1, 0, 0), (1, 2, 0), (0, 0, 1), (2, 0, 1),
        (2, 2, 1), (0, 2, 1),
    ]
]
mesh = SimpleNamespace(polygons=[
    SimpleNamespace(vertices=face)
    for face in [(0, 4, 5, 3), (4, 1, 2, 5), (0, 1, 7, 6), (1, 2, 8, 7), (2, 3, 9, 8), (3, 0, 6, 9)]
])
rules = {"snapTolerance": 0.15, "epsilon": 1e-6}
masses = [
    {"name": "left", "bbox_m": [0, 0, 1, 2]},
    {"name": "right", "bbox_m": [1, 0, 1, 2]},
]

def issues(value):
    found = []
    validate_mass_bounds(points, mesh, value, rules, lambda code, text: found.append((code, text)))
    return found

assert not issues(masses), issues(masses)
assert any(code == "MODEL_MASS_BOUNDS" for code, _ in issues([
    {"name": "incorrect", "bbox_m": [0, 0, 1.5, 2]},
]))
