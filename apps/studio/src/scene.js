import { GAME_CONSTANTS } from "../../../packages/shared/constants.ts";

const TILE_METERS = GAME_CONSTANTS.grid.metersPerTile;
const mounted = new Set();

export function disposeStudioScenes() {
  for (const view of mounted) view.dispose();
  mounted.clear();
}

/**
 * Renders a building through the game's own preview pipeline so the studio shows
 * the same geometry, pixel materials and lot props as the build toolbar.
 */
export async function mountStudioScene(canvas, building, hooks = {}) {
  // Deep imports match the game's module ids, so Vite serves a single Babylon instance.
  const [
    { Engine }, { Scene }, { ArcRotateCamera }, { Vector3 }, { Color3, Color4 },
    { StandardMaterial }, { PointerEventTypes }, { Plane }, { CreateLineSystem },
    { CreateDisc }, { CreateTorus }, { createBuildingPreview },
  ] = await Promise.all([
    import("@babylonjs/core/Engines/engine.js"),
    import("@babylonjs/core/scene.js"),
    import("@babylonjs/core/Cameras/arcRotateCamera.js"),
    import("@babylonjs/core/Maths/math.vector.js"),
    import("@babylonjs/core/Maths/math.color.js"),
    import("@babylonjs/core/Materials/standardMaterial.js"),
    import("@babylonjs/core/Events/pointerEvents.js"),
    import("@babylonjs/core/Maths/math.plane.js"),
    import("@babylonjs/core/Meshes/Builders/linesBuilder.js"),
    import("@babylonjs/core/Meshes/Builders/discBuilder.js"),
    import("@babylonjs/core/Meshes/Builders/torusBuilder.js"),
    import("../../game/src/render/building-preview.ts"),
    import("@babylonjs/core/Culling/ray.js"),
    import("@babylonjs/core/Cameras/arcRotateCameraInputsManager.js"),
  ]);
  const MeshBuilder = { CreateLineSystem, CreateDisc, CreateTorus };

  const engine = new Engine(canvas, true, { preserveDrawingBuffer: true, antialias: true });
  let scene = null;
  let camera = null;
  let layout = null;
  let rings = [];
  let loadToken = 0;
  let disposed = false;
  let savedView = null;
  const radiusOverrides = new Map();

  engine.runRenderLoop(() => {
    if (scene?.activeCamera) scene.render();
  });
  const resizeObserver = new ResizeObserver(() => engine.resize());
  resizeObserver.observe(canvas);

  const influence = () => building.resolved?.influence ?? building.gameplay?.influence ?? [];

  function frame(fit) {
    const size = Math.max(layout.width, layout.depth, layout.height, TILE_METERS);
    camera.setTarget(savedView && !fit ? savedView.target : layout.center.clone());
    camera.radius = savedView && !fit ? savedView.radius : size * 1.9;
    camera.alpha = savedView && !fit ? savedView.alpha : -Math.PI * 0.75;
    camera.beta = savedView && !fit ? savedView.beta : Math.PI / 3;
    camera.lowerRadiusLimit = size * 0.3;
    camera.upperRadiusLimit = size * 12;
    camera.minZ = 0.1;
    camera.maxZ = size * 40;
  }

  function groundY() {
    return layout.center.y - layout.height / 2;
  }

  function addTileGrid(maxRadiusTiles) {
    const footprint = Math.max(layout.width, layout.depth) / 2;
    const half = Math.ceil((footprint + maxRadiusTiles * TILE_METERS) / TILE_METERS + 2) * TILE_METERS;
    const y = groundY() + 0.03;
    const originX = Math.round(layout.center.x / TILE_METERS) * TILE_METERS;
    const originZ = Math.round(layout.center.z / TILE_METERS) * TILE_METERS;
    const lines = [];
    for (let offset = -half; offset <= half; offset += TILE_METERS) {
      lines.push([new Vector3(originX + offset, y, originZ - half), new Vector3(originX + offset, y, originZ + half)]);
      lines.push([new Vector3(originX - half, y, originZ + offset), new Vector3(originX + half, y, originZ + offset)]);
    }
    const grid = MeshBuilder.CreateLineSystem("studio-tile-grid", { lines }, scene);
    grid.color = new Color3(0.34, 0.42, 0.5);
    grid.alpha = 0.25;
    grid.isPickable = false;
  }

  function addRings() {
    rings = [];
    for (const [index, item] of influence().entries()) {
      if (!Object.hasOwn(item, "radius_tiles")) continue;
      const color = item.kind === "noise" ? new Color3(0.95, 0.55, 0.25) : new Color3(0.3, 0.62, 1);
      const disc = MeshBuilder.CreateDisc(`influence-disc-${index}`, { radius: 1, tessellation: 96 }, scene);
      disc.rotation.x = Math.PI / 2;
      const discMaterial = new StandardMaterial(`influence-disc-material-${index}`, scene);
      discMaterial.diffuseColor = color;
      discMaterial.emissiveColor = color.scale(0.5);
      discMaterial.alpha = 0.12;
      discMaterial.backFaceCulling = false;
      discMaterial.disableLighting = true;
      disc.material = discMaterial;
      disc.isPickable = false;
      const edge = MeshBuilder.CreateTorus(`influence-edge-${index}`, { diameter: 2, thickness: 0.05, tessellation: 96 }, scene);
      const edgeMaterial = new StandardMaterial(`influence-edge-material-${index}`, scene);
      edgeMaterial.emissiveColor = color;
      edgeMaterial.disableLighting = true;
      edge.material = edgeMaterial;
      edge.metadata = { radiusIndex: index };
      const ring = { index, disc, edge };
      setRing(ring, radiusOverrides.get(index) ?? Number(item.radius_tiles ?? 1));
      rings.push(ring);
    }
  }

  function setRing(ring, radiusTiles) {
    const meters = Math.max(radiusTiles, 0.01) * TILE_METERS;
    const y = groundY() + 0.08;
    ring.radiusTiles = radiusTiles;
    for (const mesh of [ring.disc, ring.edge]) {
      mesh.position.set(layout.center.x, y, layout.center.z);
    }
    ring.disc.scaling.set(meters, meters, 1);
    ring.edge.scaling.set(meters, 1, meters);
  }

  function attachRadiusDrag() {
    if (!hooks.onRadiusChange) return;
    let dragging = null;
    scene.onPointerObservable.add((info) => {
      if (info.type === PointerEventTypes.POINTERDOWN) {
        const pick = scene.pick(scene.pointerX, scene.pointerY, (mesh) => mesh.metadata?.radiusIndex !== undefined);
        const ring = pick?.hit ? rings.find((item) => item.edge === pick.pickedMesh) : null;
        if (ring) {
          dragging = ring;
          camera.detachControl();
        }
      } else if (info.type === PointerEventTypes.POINTERUP && dragging) {
        dragging = null;
        camera.attachControl(canvas, true);
      } else if (info.type === PointerEventTypes.POINTERMOVE && dragging) {
        const ray = scene.createPickingRay(scene.pointerX, scene.pointerY, null, camera);
        const distance = ray.intersectsPlane(Plane.FromPositionAndNormal(new Vector3(0, groundY(), 0), Vector3.Up()));
        if (distance === null) return;
        const point = ray.origin.add(ray.direction.scale(distance));
        const radius = Math.max(1, Math.round(Math.hypot(point.x - layout.center.x, point.z - layout.center.z) / TILE_METERS));
        if (radius !== dragging.radiusTiles) {
          setRing(dragging, radius);
          radiusOverrides.set(dragging.index, radius);
          hooks.onRadiusChange(dragging.index, radius);
        }
      }
    });
    scene.onPointerObservable.add((info) => {
      if (info.type !== PointerEventTypes.POINTERMOVE || dragging) return;
      const pick = scene.pick(scene.pointerX, scene.pointerY, (mesh) => mesh.metadata?.radiusIndex !== undefined);
      canvas.style.cursor = pick?.hit ? "ew-resize" : "";
    });
  }

  async function load(level) {
    const token = ++loadToken;
    hooks.onStatus?.({ loading: true, level });
    if (camera && layout) {
      savedView = { alpha: camera.alpha, beta: camera.beta, radius: camera.radius, target: camera.target.clone() };
    }
    const next = new Scene(engine);
    next.clearColor = new Color4(0.06, 0.08, 0.1, 1);
    const nextCamera = new ArcRotateCamera("studio-camera", -Math.PI * 0.75, Math.PI / 3, 60, Vector3.Zero(), next);
    nextCamera.wheelDeltaPercentage = 0.01;
    nextCamera.panningSensibility = 40;
    nextCamera.upperBetaLimit = Math.PI / 2 - 0.04;
    try {
      const nextLayout = await createBuildingPreview(next, `/api/model/${encodeURIComponent(building.slug)}`, level);
      if (token !== loadToken || disposed) {
        next.dispose();
        return;
      }
      scene?.dispose();
      scene = next;
      camera = nextCamera;
      layout = nextLayout;
      frame(false);
      camera.attachControl(canvas, true);
      const maxRadius = Math.max(0, ...influence().map((item, index) => radiusOverrides.get(index) ?? Number(item.radius_tiles ?? 0)));
      addTileGrid(maxRadius);
      addRings();
      attachRadiusDrag();
      hooks.onStatus?.({ loading: false, level });
    } catch (error) {
      next.dispose();
      if (token === loadToken) hooks.onStatus?.({ loading: false, level, error });
      throw error;
    }
  }

  const view = {
    setLod: (level) => load(level),
    resetView: () => { if (layout) frame(true); },
    setRadius: (index, radius) => {
      radiusOverrides.set(index, radius);
      const ring = rings.find((item) => item.index === index);
      if (ring) setRing(ring, radius);
    },
    dispose: () => {
      disposed = true;
      resizeObserver.disconnect();
      scene?.dispose();
      engine.dispose();
      mounted.delete(view);
    },
  };
  mounted.add(view);
  await load(0);
  return view;
}
