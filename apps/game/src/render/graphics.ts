/** GraphicsController: applies runtime graphics settings (scaling, FXAA, color) to the scene. */
import { cameraEffect, createCameraPass } from "./camera-effects";
import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { ColorCurves } from "@babylonjs/core/Materials/colorCurves.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import { FxaaPostProcess } from "@babylonjs/core/PostProcesses/fxaaPostProcess.js";
import { GAME_CONSTANTS } from "@vgdev/shared";
import {
  getRenderPixelRatio,
  type GraphicsSettings,
} from "./graphics-settings";

const NO_CAMERA_EFFECT = { haze: 0, blur: 0 };

export interface GraphicsTargets {
  engine: AbstractEngine;
  camera: Camera;
  textures: Texture[];
  cameraEffects?: boolean;
  setChunkBordersVisible?(visible: boolean): void;
  setShadows?(enabled: boolean, mapSize: number, normalBias: number): void;
  setChunkTextureFilter?(
    filter: GraphicsSettings["textureFilter"],
    anisotropy: number,
  ): void;
}

/** Applies runtime-changeable graphics settings to the live scene. */
export class GraphicsController {
  private fxaa: FxaaPostProcess | undefined;
  private readonly cameraPass: ReturnType<typeof createCameraPass> | undefined;
  private ssao: { dispose(): void } | undefined;
  private ssaoLoading = false;
  private rotating = false;
  private readonly defaultAnisotropy: number[];
  private readonly naturalColorCurves = new ColorCurves();
  private colorCorrectionActive = false;
  private previousColorCurves: ColorCurves | null = null;
  private previousColorCurvesEnabled = false;

  constructor(
    private readonly targets: GraphicsTargets,
    private settings: GraphicsSettings,
    /** MSAA is fixed at engine creation, so it comes from the active settings. */
    private readonly msaa: boolean,
  ) {
    this.defaultAnisotropy = targets.textures.map(
      (texture) => texture.anisotropicFilteringLevel,
    );
    const curves = GAME_CONSTANTS.graphics.naturalColorCurves;
    this.naturalColorCurves.globalSaturation = -curves.saturationReduction;
    this.naturalColorCurves.highlightsHue = curves.highlightsHue;
    this.naturalColorCurves.highlightsDensity = curves.highlightsDensity;
    this.naturalColorCurves.shadowsHue = curves.shadowsHue;
    this.naturalColorCurves.shadowsDensity = curves.shadowsDensity;
    this.apply(settings);
    // Keep the render target stable across zoom thresholds. The camera owns
    // the pass and disposes it with the scene.
    if (targets.cameraEffects) {
      this.cameraPass = createCameraPass(targets.camera, msaa);
    }
  }

  apply(settings: GraphicsSettings): void {
    this.settings = settings;
    this.updateScaling();
    this.updateFxaa();
    this.updateSsao();
    this.updateColorCorrection();
    this.targets.textures.forEach((texture, index) => {
      if (settings.textureFilter === "smooth") {
        texture.updateSamplingMode(Texture.TRILINEAR_SAMPLINGMODE);
        texture.anisotropicFilteringLevel = settings.anisotropy;
      } else {
        texture.updateSamplingMode(Texture.NEAREST_LINEAR_MIPLINEAR);
        texture.anisotropicFilteringLevel = this.defaultAnisotropy[index];
      }
    });
    this.targets.setChunkTextureFilter?.(
      settings.textureFilter,
      settings.anisotropy,
    );
    this.targets.setChunkBordersVisible?.(settings.chunkBorders);
    this.targets.setShadows?.(
      settings.shadows,
      settings.shadowMapSize,
      settings.shadowNormalBias,
    );
  }

  setViewHeight(height: number): void {
    if (!this.cameraPass) return;
    this.cameraPass.amount =
      cameraEffect(height, this.settings.hazeStartMeters) ?? NO_CAMERA_EFFECT;
  }

  setRotating(rotating: boolean): void {
    if (this.rotating === rotating) {
      return;
    }
    this.rotating = rotating;
    this.updateScaling();
  }

  /** Call when the device pixel ratio may have changed. */
  refreshScaling(): void {
    this.updateScaling();
  }

  getRenderPixelRatio(): number {
    return getRenderPixelRatio(
      this.settings,
      window.devicePixelRatio,
      this.rotating,
    );
  }

  private updateScaling(): void {
    const level = 1 / this.getRenderPixelRatio();
    if (this.targets.engine.getHardwareScalingLevel() !== level) {
      this.targets.engine.setHardwareScalingLevel(level);
    }
  }

  private updateFxaa(): void {
    if (this.settings.fxaa && !this.fxaa) {
      this.fxaa = new FxaaPostProcess("fxaa", 1, this.targets.camera);
      this.fxaa.samples = this.msaa ? GAME_CONSTANTS.graphics.msaaSamples : 1;
    } else if (!this.settings.fxaa && this.fxaa) {
      this.fxaa.dispose(this.targets.camera);
      this.fxaa = undefined;
    }
  }

  private updateSsao(): void {
    if (!this.settings.ssao) {
      this.ssao?.dispose();
      this.ssao = undefined;
      return;
    }
    if (this.ssao || this.ssaoLoading) return;
    this.ssaoLoading = true;
    void import("./ssao")
      .then(({ createSsao }) => {
        const { camera } = this.targets;
        // The option may have been switched off while the chunk was loading.
        if (this.settings.ssao && !camera.getScene().isDisposed) {
          this.ssao = createSsao(camera, this.msaa);
        }
      })
      .catch((error: unknown) => console.error("SSAO failed to start.", error))
      .finally(() => {
        this.ssaoLoading = false;
      });
  }

  private updateColorCorrection(): void {
    const enabled = this.settings.naturalColorCorrection;
    if (enabled === this.colorCorrectionActive) return;
    const processing =
      this.targets.camera.getScene().imageProcessingConfiguration;
    if (enabled) {
      this.previousColorCurves = processing.colorCurves;
      this.previousColorCurvesEnabled = processing.colorCurvesEnabled;
      processing.colorCurves = this.naturalColorCurves;
      processing.colorCurvesEnabled = true;
    } else {
      processing.colorCurves = this.previousColorCurves;
      processing.colorCurvesEnabled = this.previousColorCurvesEnabled;
    }
    this.colorCorrectionActive = enabled;
  }
}
