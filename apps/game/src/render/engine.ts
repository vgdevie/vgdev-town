/** createRenderer: creates a WebGPU engine with WebGL2 fallback per graphics settings. */
import "@babylonjs/core/Engines/Extensions/engine.dynamicTexture.js";
import { Engine } from "@babylonjs/core/Engines/engine.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import type { WebGPUEngine } from "@babylonjs/core/Engines/webgpuEngine.js";
import type { GraphicsSettings } from "./graphics-settings";

export type RendererBackend = "WebGPU" | "WebGL2";

export interface Renderer {
  engine: AbstractEngine;
  backend: RendererBackend;
  fallbackReason?: string;
}

export type RendererOptions = Pick<
  GraphicsSettings,
  "backend" | "msaa" | "shaderPrecision"
>;

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function createRenderer(
  canvas: HTMLCanvasElement,
  options: RendererOptions,
): Promise<Renderer> {
  let fallbackReason: string | undefined;
  let webGpuSupported = false;

  if (options.backend === "webgl2") {
    fallbackReason = "WebGL2 is selected in graphics settings.";
  } else if ("gpu" in navigator) {
    let webGpuEngine: WebGPUEngine | undefined;
    try {
      const [{ WebGPUEngine }] = await Promise.all([
        import("@babylonjs/core/Engines/webgpuEngine.js"),
        import("@babylonjs/core/Engines/WebGPU/Extensions/engine.dynamicTexture.js"),
        import("@babylonjs/core/Engines/WebGPU/Extensions/engine.query.js"),
      ]);
      webGpuSupported = await WebGPUEngine.IsSupportedAsync;
      if (webGpuSupported) {
        webGpuEngine = new WebGPUEngine(canvas, { antialias: options.msaa });
        await webGpuEngine.initAsync();
        return { engine: webGpuEngine, backend: "WebGPU" };
      }
      fallbackReason = "No WebGPU adapter is available.";
    } catch (error) {
      webGpuEngine?.dispose();
      fallbackReason = getErrorMessage(error);
    }
  } else {
    fallbackReason = "WebGPU is not supported in this browser.";
  }

  if (options.backend === "webgpu") {
    throw new Error(
      `WebGPU is forced in graphics settings but unavailable: ${fallbackReason}`,
    );
  }

  const engine = new Engine(canvas, options.msaa, {
    useHighPrecisionFloats: options.shaderPrecision === "high",
  });
  if (engine.webGLVersion !== 2) {
    engine.dispose();
    throw new Error("WebGL2 is required when WebGPU is unavailable.");
  }
  return { engine, backend: "WebGL2", fallbackReason };
}
