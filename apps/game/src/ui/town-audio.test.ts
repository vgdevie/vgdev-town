import { afterEach, expect, it, vi } from "vitest";
import { TOWN_AUDIO } from "@vgdev/shared";
import { setAudioSettings } from "./audio-settings";
import { installTownAudio } from "./town-audio";
import { uiSfx } from "./ui-sfx";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  setAudioSettings({ sfxPercent: 100 });
});

function setup() {
  vi.useFakeTimers();
  vi.stubGlobal("document", new EventTarget());
  vi.stubGlobal("localStorage", { setItem: vi.fn() });
  const fetch = vi.fn(async () => new Response(new ArrayBuffer(1)));
  vi.stubGlobal("fetch", fetch);
  const source = () => ({
    loop: false,
    start: vi.fn(),
    stop: vi.fn(),
    connect: (node: GainNode) => node,
  });
  const target = vi.fn();
  const context = {
    currentTime: 0,
    state: "running",
    createBufferSource: vi.fn(source),
    createGain: () => ({
      context,
      gain: { value: 0, setTargetAtTime: target },
      connect: vi.fn(),
      disconnect: vi.fn(),
    }),
    decodeAudioData: vi.fn(async () => ({ duration: 24 })),
  };
  vi.spyOn(uiSfx, "audioContext", "get").mockReturnValue(
    context as unknown as AudioContext,
  );
  const camera = { zoom: 3, x: 0, z: 0 };
  const audio = installTownAudio(
    { meshes: undefined, buildings: undefined, roads: undefined },
    () => camera,
    () => true,
  );
  return { audio, fetch, camera, context, target };
}

it("shares a loop across ticks, fades on settings changes and releases muted buffers", async () => {
  const { audio, fetch, context, target } = setup();
  await vi.advanceTimersByTimeAsync(600);
  expect(fetch).toHaveBeenCalledTimes(1);
  const wind = context.createBufferSource.mock.results[0].value;
  expect(wind.loop).toBe(true);
  setAudioSettings({ sfxPercent: 25 });
  expect(target).toHaveBeenCalledWith(0.25, 0, TOWN_AUDIO.volumeSeconds);
  setAudioSettings({ sfxPercent: 0 });
  audio.select("core:building/01_quince");
  expect(wind.stop).not.toHaveBeenCalled();
  context.currentTime = 2;
  await vi.advanceTimersByTimeAsync(200);
  expect(wind.stop).toHaveBeenCalledOnce();
  expect(fetch).toHaveBeenCalledTimes(1);
  audio.dispose();
  expect(vi.getTimerCount()).toBe(0);
});

it("drops stale decodes when zoom changes or the scene closes", async () => {
  const { audio, context, camera } = setup();
  let resume!: () => void;
  const hold = new Promise<void>((resolve) => {
    resume = resolve;
  });
  context.decodeAudioData.mockImplementation(async () => {
    await hold;
    return { duration: 24 };
  });
  await vi.advanceTimersByTimeAsync(600);
  expect(context.decodeAudioData).toHaveBeenCalledOnce();
  camera.zoom = 0;
  await vi.advanceTimersByTimeAsync(200);
  resume();
  await vi.advanceTimersByTimeAsync(0);
  expect(context.createBufferSource).not.toHaveBeenCalled();
  audio.select("core:building/01_quince");
  audio.dispose();
  await vi.advanceTimersByTimeAsync(300);
  expect(context.createBufferSource).not.toHaveBeenCalled();
});

it("throttles taps and replaces the previous one-shot without overlapping", async () => {
  const { audio, context, camera } = setup();
  camera.zoom = 0;
  audio.select("core:building/01_quince");
  audio.select("core:building/01_quince");
  await vi.advanceTimersByTimeAsync(200);
  expect(context.createBufferSource).toHaveBeenCalledOnce();
  const first = context.createBufferSource.mock.results[0].value;
  expect(first.loop).toBe(false);
  audio.select("core:building/school_large");
  await vi.advanceTimersByTimeAsync(200);
  expect(first.stop).toHaveBeenCalledOnce();
  expect(context.createBufferSource).toHaveBeenCalledTimes(2);
  audio.dispose();
});
