export const CAMERA_PRESETS = Object.freeze(
  [
    ["NE 30°", 45, 30],
    ["NE 45°", 45, 45],
    ["SE 30°", -45, 30],
    ["SE 45°", -45, 45],
    ["SW 30°", -135, 30],
    ["SW 45°", -135, 45],
    ["NW 30°", 135, 30],
    ["NW 45°", 135, 45],
  ].map(([name, alphaDegrees, tiltDegrees], index) =>
    Object.freeze({
      number: index + 1,
      name,
      alphaDegrees,
      tiltDegrees,
    }),
  ),
);

export function getCameraPreset(number) {
  return CAMERA_PRESETS.find((preset) => preset.number === number);
}

export function serializeCameraPreset(preset) {
  return {
    schema: "building-camera/1",
    preset: preset.number,
    name: preset.name,
    alpha_degrees: preset.alphaDegrees,
    tilt_degrees: preset.tiltDegrees,
  };
}

export function parseCameraSelection(value) {
  const preset = getCameraPreset(value?.preset);
  if (
    value?.schema !== "building-camera/1" ||
    !preset ||
    value.name !== preset.name ||
    value.alpha_degrees !== preset.alphaDegrees ||
    value.tilt_degrees !== preset.tiltDegrees
  ) {
    throw new Error("Invalid camera selection.");
  }
  return preset;
}
