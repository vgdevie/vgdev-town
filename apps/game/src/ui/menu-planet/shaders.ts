/** GLSL shaders for the menu planet: starfield, surface, clouds and atmosphere. */
import { MENU_PLANET } from "@vgdev/shared";
import { fbmShader, hashShader } from "./terrain";

export const sphereVertex = `
precision highp float;
attribute vec3 position;
uniform mat4 worldViewProjection;
varying vec3 vDirection;
void main() {
  vDirection = position;
  gl_Position = worldViewProjection * vec4(position, 1.0);
}`;

export const spaceVertex = `
precision highp float;
attribute vec3 position;
void main() {
  gl_Position = vec4(position.xy, 0.999, 1.0);
}`;

const palette = Object.entries(MENU_PLANET.colors)
  .map(
    ([name, rgb]) =>
      `const vec3 ${name} = vec3(${rgb.map((c) => c.toFixed(3)).join(",")});`,
  )
  .join("\n");

const header = `
precision highp float;
${palette}
uniform float uSeed;
uniform float uTime;

${hashShader}
`;

export const spaceFragment = `${header}
void main() {
  vec2 grid = gl_FragCoord.xy / 7.0;
  vec2 cell = floor(grid);
  float h = hash(vec3(cell, 11.0));
  vec2 point = vec2(hash(vec3(cell, 15.0)), hash(vec3(cell, 17.0)));
  float twinkle = 0.94 + 0.06 * sin(uTime * 0.7 + h * 34.0);
  float star = step(0.91, h) * (1.0 - smoothstep(0.04, 0.19, distance(fract(grid), point)));
  gl_FragColor = vec4(space + star * twinkle * mix(atmosphere, ice, h) * (h - 0.58), 1.0);
}`;

const sphereHeader = `${header}
varying vec3 vDirection;
uniform mat3 uOrientation;
uniform vec3 uLight;

float noise3(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  vec2 z0 = mix(vec2(hash(i), hash(i + vec3(0, 1, 0))),
               vec2(hash(i + vec3(1, 0, 0)), hash(i + vec3(1, 1, 0))), f.x);
  vec2 z1 = mix(vec2(hash(i + vec3(0, 0, 1)), hash(i + vec3(0, 1, 1))),
               vec2(hash(i + vec3(1, 0, 1)), hash(i + vec3(1, 1, 1))), f.x);
  return mix(mix(z0.x, z0.y, f.y), mix(z1.x, z1.y, f.y), f.z);
}

${fbmShader}

float clouds(vec3 p) {
  float phase = uTime * ${((2 * Math.PI) / MENU_PLANET.cloudOrbitSeconds).toFixed(8)};
  float c = cos(phase), s = sin(phase);
  p.xz = mat2(c, -s, s, c) * p.xz;
  p = p * vec3(5.0, 7.0, 5.0) + vec3(31.2, 14.7, -53.6);
  p += sin(p.yzx * 0.58 + uTime * 0.025) * 0.52;
  return smoothstep(0.48, 0.72, fbm(p));
}

float daylight(vec3 n) {
  return smoothstep(-0.18, 0.68, dot(n, uLight));
}
`;

export const surfaceFragment = `${sphereHeader}
uniform vec3 uCities[${MENU_PLANET.cityCount}];
const float shore = ${MENU_PLANET.landThreshold};
const float coast = ${MENU_PLANET.coastWidth};
const float coastBlend = ${MENU_PLANET.coastBlendWidth};
void main() {
  vec3 n = normalize(vDirection);
  vec3 p = uOrientation * n;
  float height = elevation(p);
  float latitude = abs(p.y);
  float land = smoothstep(shore - coastBlend, shore + coastBlend, height);
  float detail = noise3(p * 58.0);
  vec3 water = mix(ocean, shallows, smoothstep(shore - 0.09, shore + coast, height));
  vec3 ground = mix(sand, plains, smoothstep(shore, shore + 0.12, height + latitude * 0.022));
  ground = mix(ground, mountains, smoothstep(shore + 0.10, shore + 0.24, height));
  vec3 albedo = mix(water, ground, land);
  albedo = mix(albedo, ice, smoothstep(0.83, 0.95, latitude + (height - 0.49) * 0.32));
  albedo *= 0.88 + detail * 0.24;

  float day = daylight(n);
  float shadow = clouds(uOrientation * normalize(n + uLight * 0.045));
  vec3 color = albedo * (0.095 + day * (0.97 - 0.31 * shadow));
  if (day < 0.32 && land > 0.18) {
    float lights = 0.0;
    for (int i = 0; i < ${MENU_PLANET.cityCount}; i++) {
      lights = max(lights, smoothstep(0.9998, 0.99999, dot(p, uCities[i])));
    }
    color += city * lights * land * (1.0 - day * 2.8);
  }
  gl_FragColor = vec4(color, 1.0);
}`;

export const cloudFragment = `${sphereHeader}
void main() {
  vec3 n = normalize(vDirection);
  float cover = clouds(uOrientation * n);
  float day = daylight(n);
  vec3 color = mix(space * 2.0, cloud, day);
  gl_FragColor = vec4(color, cover * 0.85 * smoothstep(0.04, 0.25, abs(n.z)));
}`;

export const atmosphereFragment = `${sphereHeader}
void main() {
  vec3 n = normalize(vDirection);
  // Use projected radius so the same falloff covers the surface limb and space.
  float radius = length(vDirection.xy);
  float sun = dot(n, uLight);
  float day = smoothstep(-0.27, 0.51, sun);
  float edge = smoothstep(${MENU_PLANET.atmosphereInnerRadius}, 1.0, radius)
             * (1.0 - smoothstep(1.0, ${MENU_PLANET.atmosphereRadius}, radius));
  float terminator = (1.0 - smoothstep(0.02, 0.29, abs(sun + 0.04))) * 0.8;
  vec3 color = mix(mix(space, atmosphere, 0.06 + 0.58 * day), sunset, terminator * 0.55);
  gl_FragColor = vec4(color, edge * (0.78 + 0.19 * day + 0.03 * terminator));
}`;
