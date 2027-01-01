/**
 * InfoDataStore: value textures of information layers, read by the materials of
 * the terrain, the roads and the building batches.
 */
// spec: 38#как-показываются-данные
import { Constants } from "@babylonjs/core/Engines/constants.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import type { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer.js";
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { GAME_CONSTANTS } from "@vgdev/shared";
import { infoWhiteMix } from "../info-white";
import { ZONE_COLORS, ZONE_OCCUPIED_BIT, type InfoPalette } from "./registry";

const side = GAME_CONSTANTS.grid.tilesPerChunkEdge;
/** Side of the building value texture; slot 0 means "no building". */
const BUILDING_SIDE = 256;

interface FieldTexture {
  texture: RawTexture;
  data: Uint8Array;
}

const stores = new WeakMap<Scene, InfoDataStore>();

export class InfoDataStore {
  originX = 0;
  originZ = 0;
  /** Steps of the palette, or one colour per class of a categorical layer. */
  palette: Color3[] | undefined;
  /** Field values are class codes, not steps; see `ZONE_OCCUPIED_BIT`. */
  categorical = false;
  /** Whether the layer paints the buildings themselves. */
  colorBuildings = false;
  private readonly fields = new Map<string, FieldTexture>();
  private readonly buildingValues = new Map<string, number>();
  private readonly slots = new Map<string, number>();
  private readonly freeSlots: number[] = [];
  private nextSlot = 1;
  private readonly buildingData = new Uint8Array(BUILDING_SIDE ** 2);
  private buildingDirty = false;
  private buildingTexture: RawTexture | undefined;
  private emptyTexture: RawTexture | undefined;
  private disposed = false;

  constructor(private readonly scene: Scene) {
    stores.set(scene, this);
    scene.onDisposeObservable?.addOnce(() => this.dispose());
  }

  setLayer(
    layer: { palette: InfoPalette; categories?: readonly string[] } | undefined,
  ): void {
    this.categorical = layer?.categories !== undefined;
    this.palette = (layer?.categories ?? layer?.palette)?.map((color) =>
      Color3.FromHexString(color),
    );
  }

  setOrigin(x: number, z: number): void {
    this.originX = x;
    this.originZ = z;
  }

  /** Values of the tiles of a chunk; updates the texture in place. */
  setField(key: string, values: Uint8Array): void {
    const existing = this.fields.get(key);
    if (existing) {
      existing.data.set(values);
      existing.texture.update(existing.data);
      return;
    }
    const data = values.slice();
    this.fields.set(key, { data, texture: this.createTexture(data, side) });
  }

  removeField(key: string): void {
    this.fields.get(key)?.texture.dispose();
    this.fields.delete(key);
  }

  fieldTexture(key: string): RawTexture | undefined {
    return this.fields.get(key)?.texture;
  }

  get emptyField(): RawTexture {
    this.emptyTexture ??= this.createTexture(new Uint8Array(1), 1);
    return this.emptyTexture;
  }

  /** Slot of a building in the value texture, kept until `releaseBuilding`. */
  claimBuilding(origin: string): number {
    let slot = this.slots.get(origin);
    if (slot !== undefined) return slot;
    slot = this.freeSlots.pop() ?? this.nextSlot++;
    if (slot >= BUILDING_SIDE ** 2) return 0;
    this.slots.set(origin, slot);
    this.writeSlot(slot, this.buildingValues.get(origin) ?? 0);
    return slot;
  }

  releaseBuilding(origin: string): void {
    const slot = this.slots.get(origin);
    if (slot === undefined) return;
    this.slots.delete(origin);
    this.freeSlots.push(slot);
    this.writeSlot(slot, 0);
  }

  /** Changes only a texel: the building batch stays as it is. */
  setBuildingValue(origin: string, value: number): void {
    if (value === 0) this.buildingValues.delete(origin);
    else this.buildingValues.set(origin, value);
    const slot = this.slots.get(origin);
    if (slot !== undefined) this.writeSlot(slot, value);
  }

  buildingValue(origin: string): number {
    return this.buildingValues.get(origin) ?? 0;
  }

  /** Value currently shown in the texel of a building; 0 without a slot. */
  shownBuildingValue(origin: string): number {
    const slot = this.slots.get(origin);
    return slot === undefined ? 0 : this.buildingData[slot]!;
  }

  get buildings(): RawTexture {
    this.buildingTexture ??= this.createTexture(
      this.buildingData,
      BUILDING_SIDE,
    );
    return this.buildingTexture;
  }

  /** Uploads the building values changed since the last frame. */
  flush(): void {
    if (!this.buildingDirty || this.disposed) return;
    this.buildingDirty = false;
    this.buildingTexture?.update(this.buildingData);
  }

  clearData(): void {
    for (const { texture } of this.fields.values()) texture.dispose();
    this.fields.clear();
    for (const slot of this.slots.values()) this.writeSlot(slot, 0);
    this.buildingValues.clear();
    this.flush();
  }

  dispose(): void {
    if (this.disposed) return;
    this.clearData();
    this.disposed = true;
    this.buildingTexture?.dispose();
    this.emptyTexture?.dispose();
    stores.delete(this.scene);
  }

  private writeSlot(slot: number, value: number): void {
    if (this.buildingData[slot] === value) return;
    this.buildingData[slot] = value;
    this.buildingDirty = true;
  }

  private createTexture(data: Uint8Array, size: number): RawTexture {
    return new RawTexture(
      data,
      size,
      size,
      Constants.TEXTUREFORMAT_R,
      this.scene,
      false,
      false,
      Texture.NEAREST_SAMPLINGMODE,
      Constants.TEXTURETYPE_UNSIGNED_BYTE,
    );
  }
}

export function infoDataStore(scene: Scene): InfoDataStore | undefined {
  return stores.get(scene);
}

/** What the plugin of a material reads. */
export type InfoDataTarget =
  { kind: "field"; cx: number; cz: number } | { kind: "buildings" };

const paletteNames = Array.from(
  { length: ZONE_COLORS.length },
  (_, index) => `infoStep${index}`,
);

function fragmentCode(language: ShaderLanguage, buildings: boolean): string {
  const wgsl = language === ShaderLanguage.WGSL;
  const float = wgsl ? "let" : "float";
  const floatVar = wgsl ? "var" : "float";
  const vec2 = wgsl ? "let" : "vec2";
  const vec3Var = wgsl ? "var" : "vec3";
  const vec3Type = wgsl ? "vec3f" : "vec3";
  const vec2Type = wgsl ? "vec2f" : "vec2";
  const u = wgsl ? "uniforms." : "";
  const position = wgsl ? "fragmentInputs.vPositionW" : "vPositionW";
  // Raw vertex alpha, declared and written by the white world plugin.
  const slotAlpha = wgsl ? "fragmentInputs.infoAlpha" : "infoAlpha";
  const steps = GAME_CONSTANTS.infoLayers.paletteSteps;
  const sample = (uv: string) =>
    wgsl
      ? `textureSampleLevel(infoData, infoDataSampler, ${uv}, 0.).r`
      : `texture2D(infoData, ${uv}).r`;
  let lookup: string;
  if (buildings) {
    lookup = `#ifdef VERTEXCOLOR
${float} infoSlot = floor(${slotAlpha} + 0.25);
${vec2} infoUv = (${vec2Type}(infoSlot - floor(infoSlot / ${BUILDING_SIDE}.) * ${BUILDING_SIDE}., floor(infoSlot / ${BUILDING_SIDE}.)) + 0.5) / ${BUILDING_SIDE}.;
infoValue = floor(${sample("infoUv")} * 255. + 0.5);
#endif`;
  } else {
    lookup = `${vec2} infoLocal = (${position}.xz - ${u}infoDataParams.zw) / ${GAME_CONSTANTS.grid.metersPerChunkEdge}.;
if (infoLocal.x >= 0. && infoLocal.x <= 1. && infoLocal.y >= 0. && infoLocal.y <= 1.) {
infoValue = floor(${sample(`clamp(infoLocal, ${vec2Type}(0.001), ${vec2Type}(0.999))`)} * 255. + 0.5);
}`;
  }
  const picks = (index: string, count: number) =>
    paletteNames
      .slice(1, count)
      .map((name, at) => `if (${index} > ${at}.5) { infoPaint = ${u}${name}; }`)
      .join("\n");
  // Chunk-local coordinates keep the grid aligned across floating-origin changes.
  const zones = GAME_CONSTANTS.infoLayers;
  const vacant = buildings
    ? ""
    : `
${vec2} zoneTile = fract(infoLocal * ${side}.);
${vec2} zoneEdge = min(zoneTile, ${vec2Type}(1.) - zoneTile);
${float} zoneInterior = smoothstep(0., ${zones.vacantZoneGridHalfWidth * 2}, min(zoneEdge.x, zoneEdge.y));
${float} zoneLuma = dot(infoPaint, ${vec3Type}(0.299, 0.587, 0.114));
infoPaint = mix(${vec3Type}(zoneLuma), infoPaint, ${zones.vacantZoneSaturation}) * mix(${zones.vacantZoneGridShade}, 1., zoneInterior);
infoAmount = infoAmount * ${zones.vacantZoneOpacity};`;
  const categories = `if (${u}infoDataParams.y > 0.5) {
${float} infoOccupied = step(${ZONE_OCCUPIED_BIT - 0.5}, infoValue);
${float} infoClass = infoValue - infoOccupied * ${ZONE_OCCUPIED_BIT}. - 1.;
infoPaint = ${u}${paletteNames[0]};
${picks("infoClass", paletteNames.length)}
infoAmount = ${u}infoDataParams.x;
${vacant}
if (infoOccupied > 0.5) { infoAmount = 0.; }
}\n`;
  return `if (${u}infoDataParams.x > 0.) {
${floatVar} infoValue = 0.;
${lookup}
if (infoValue > 0.5) {
${float} infoStepIndex = min(${steps - 1}., floor((infoValue - 1.) * ${steps}. / 255.));
${vec3Var} infoPaint = ${u}${paletteNames[0]};
${picks("infoStepIndex", steps)}
${floatVar} infoAmount = ${u}infoDataParams.x;
${categories}// The white world colour carries the light: it shades the data.
${float} infoLight = clamp(dot(color.rgb, ${vec3Type}(0.299, 0.587, 0.114)), 0., 1.);
color = ${wgsl ? "vec4f" : "vec4"}(mix(color.rgb, infoPaint * mix(0.55, 1.05, infoLight), infoAmount), color.a);
}
}\n`;
}

class InfoDataPlugin extends MaterialPluginBase {
  constructor(
    material: StandardMaterial,
    private readonly store: InfoDataStore,
    private readonly target: InfoDataTarget,
  ) {
    // After the white world, whose colour carries the light.
    super(
      material,
      "info-data",
      GAME_CONSTANTS.graphics.shadowPluginPriority + 4,
      // Field, buildings and materials without the plugin compile different code
      // and uniform buffers: the defines keep their effects apart.
      { INFO_DATA: false, INFO_DATA_BUILDINGS: false },
      true,
      true,
    );
  }

  override prepareDefines(defines: Record<string, unknown>): void {
    defines.INFO_DATA = true;
    defines.INFO_DATA_BUILDINGS = this.target.kind === "buildings";
  }

  override isCompatible(language: ShaderLanguage): boolean {
    return language === ShaderLanguage.GLSL || language === ShaderLanguage.WGSL;
  }

  override getSamplers(samplers: string[]): void {
    samplers.push("infoData");
  }

  override getUniforms() {
    return {
      ubo: [
        { name: "infoDataParams", size: 4, type: "vec4" },
        ...paletteNames.map((name) => ({ name, size: 3, type: "vec3" })),
      ],
      fragment: `uniform vec4 infoDataParams;
${paletteNames.map((name) => `uniform vec3 ${name};`).join("\n")}`,
    };
  }

  override bindForSubMesh(buffer: UniformBuffer): void {
    const { store, target } = this;
    const palette = store.palette;
    const texture =
      target.kind === "field"
        ? store.fieldTexture(`${target.cx},${target.cz}`)
        : store.colorBuildings
          ? store.buildings
          : undefined;
    const mix =
      palette && texture
        ? store.categorical && target.kind === "field"
          ? 1
          : infoWhiteMix(this._material.getScene())
        : 0;
    const size = GAME_CONSTANTS.grid.metersPerChunkEdge;
    const [cx, cz] = target.kind === "field" ? [target.cx, target.cz] : [0, 0];
    buffer.updateFloat4(
      "infoDataParams",
      mix,
      store.categorical ? 1 : 0,
      cx * size - store.originX,
      cz * size - store.originZ,
    );
    paletteNames.forEach((name, index) => {
      const color = palette?.[index];
      if (color) buffer.updateColor3(name, color);
    });
    buffer.setTexture("infoData", texture ?? store.emptyField);
  }

  override getCustomCode(type: string, language: ShaderLanguage) {
    if (type !== "fragment") return null;
    return {
      CUSTOM_FRAGMENT_DEFINITIONS:
        language === ShaderLanguage.WGSL
          ? "var infoDataSampler: sampler;\nvar infoData: texture_2d<f32>;\n"
          : "uniform sampler2D infoData;\n",
      CUSTOM_FRAGMENT_BEFORE_FRAGCOLOR: fragmentCode(
        language,
        // The base constructor asks for the code points before `target` is set.
        this.target?.kind === "buildings",
      ),
    };
  }
}

/**
 * Lets a material show layer data. Call before its first compilation; without
 * a store of the scene this does nothing.
 */
export function attachInfoData(
  material: StandardMaterial,
  target: InfoDataTarget,
): void {
  const store = stores.get(material.getScene());
  if (store) new InfoDataPlugin(material, store, target);
}
