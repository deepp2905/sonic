import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import type { AudioEngine, MotionFrame } from '../audio/AudioEngine';
import {
  DampedSpring,
  FixedTimestepStepper,
  MomentumScalar,
} from '../motion/SpringPrimitives';
import {
  getPaletteTokens,
  type ColorMode,
  type PaletteId,
  type PaletteModeTokens,
} from '../theme/palettes';
import type { CorridorShape } from './studies';

export interface Study05CorridorProps {
  engine: AudioEngine;
  paletteId: PaletteId;
  mode: ColorMode;
  reducedMotion: boolean;
  corridorShape: CorridorShape;
}

/* ==========================================================================
   Shared Architectural Constants
   ========================================================================== */
const TUNNEL_DEPTH = 48;
const BAY_COUNT = 10;
const BAY_SPACING = TUNNEL_DEPTH / BAY_COUNT; // 4.8
const RAIL_SEGMENTS = 36;
const FOG_DENSITY = 0.032;
const CAMERA_FOV = 54;
const CAMERA_Z = 0.4;

// Mode A: Rectangular tunnel
const CUBE_W = 10.6;
const CUBE_H = 6.2;
const CUBE_HW = CUBE_W / 2;
const CUBE_HH = CUBE_H / 2;

// Mode B: Elliptical cylindrical bore
const CYL_RX = 5.4;
const CYL_RY = 4.2;
const CYL_RING_SEGMENTS = 64;
const CYL_GEN_COUNT = 16;

const SHUTTER_SLIT_COUNT = 18;
const DEG2RAD = Math.PI / 180;

/**
 * Smooth rightward curved spine matching SONIC Paper (curveOffset = 0.18).
 * z <= 0 along the tunnel receding away from camera.
 */
function curveX(z: number, sway: number): number {
  const t = Math.max(0, -z / TUNNEL_DEPTH);
  return (3.2 + sway) * Math.pow(t, 1.65);
}

/**
 * Convert CSS hex color into exact sRGB [0..1] triple (no double gamma).
 */
const _tmpColor = new THREE.Color();
const _tmpRgb = { r: 0, g: 0, b: 0 };

function hexToSrgbVec3(hex: string, target: THREE.Vector3): THREE.Vector3 {
  _tmpColor.set(hex);
  _tmpColor.getRGB(_tmpRgb, THREE.SRGBColorSpace);
  return target.set(_tmpRgb.r, _tmpRgb.g, _tmpRgb.b);
}

/* ==========================================================================
   GLSL Shared Chunk: Perceptual Oklab Mixing + Exponential Fog
   ========================================================================== */
const GLSL_OKLAB = /* glsl */ `
vec3 srgbToLinear(vec3 c) {
  return mix(
    c / 12.92,
    pow(max((c + 0.055) / 1.055, vec3(0.0)), vec3(2.4)),
    step(vec3(0.04045), c)
  );
}

vec3 linearToSrgb(vec3 c) {
  c = max(c, vec3(0.0));
  return mix(
    c * 12.92,
    1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055,
    step(vec3(0.0031308), c)
  );
}

vec3 linearToOklab(vec3 c) {
  float l = 0.4122214708 * c.r + 0.5363325363 * c.g + 0.0514459929 * c.b;
  float m = 0.2119034982 * c.r + 0.6806995451 * c.g + 0.1073969566 * c.b;
  float s = 0.0883024619 * c.r + 0.2817188376 * c.g + 0.6299787005 * c.b;

  float l_ = pow(max(l, 0.0), 1.0 / 3.0);
  float m_ = pow(max(m, 0.0), 1.0 / 3.0);
  float s_ = pow(max(s, 0.0), 1.0 / 3.0);

  return vec3(
    0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_,
    1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_,
    0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_
  );
}

vec3 oklabToLinear(vec3 c) {
  float l_ = c.x + 0.3963377774 * c.y + 0.2158037573 * c.z;
  float m_ = c.x - 0.1055613458 * c.y - 0.0638541728 * c.z;
  float s_ = c.x - 0.0894841775 * c.y - 1.2914855480 * c.z;

  float l = l_ * l_ * l_;
  float m = m_ * m_ * m_;
  float s = s_ * s_ * s_;

  return vec3(
    +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
  );
}

vec3 samplePalette(float t, vec3 s0, vec3 s1, vec3 s2, vec3 s3) {
  float x = clamp(t, 0.0, 1.0) * 3.0;
  vec3 a = linearToOklab(srgbToLinear(s0));
  vec3 b = linearToOklab(srgbToLinear(s1));
  vec3 c = linearToOklab(srgbToLinear(s2));
  vec3 d = linearToOklab(srgbToLinear(s3));

  vec3 lab;
  if (x < 1.0) {
    lab = mix(a, b, smoothstep(0.0, 1.0, x));
  } else if (x < 2.0) {
    lab = mix(b, c, smoothstep(0.0, 1.0, x - 1.0));
  } else {
    lab = mix(c, d, smoothstep(0.0, 1.0, x - 2.0));
  }
  return clamp(linearToSrgb(oklabToLinear(lab)), 0.0, 1.0);
}

vec3 applyExp2Fog(vec3 color, vec3 fogColor, float density, float viewZ) {
  float f = density * viewZ;
  float fogFactor = 1.0 - clamp(exp(-(f * f)), 0.0, 1.0);
  return mix(color, fogColor, fogFactor);
}
`;

/* ==========================================================================
   Shader: Glowing Wall Slabs & Curved Arc Panels
   ========================================================================== */
const PANEL_VERT = /* glsl */ `
varying vec2 vUv;
varying float vViewZ;
void main() {
  vUv = uv;
  vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
  vViewZ = -mvPos.z;
  gl_Position = projectionMatrix * mvPos;
}
`;

const PANEL_FRAG = /* glsl */ `
uniform vec3 u_s0;
uniform vec3 u_s1;
uniform vec3 u_s2;
uniform vec3 u_s3;
uniform vec3 u_fogColor;
uniform float u_fogDensity;
uniform float u_time;
uniform float u_mid;
uniform float u_kick;
uniform float u_onset;
uniform float u_energy;
uniform float u_air;
uniform float u_breakMix;
uniform float u_buildMix;
uniform float u_dropMix;
uniform float u_lumBoost;
uniform float u_tension;
uniform float u_phase;
uniform float u_wallSide;
uniform float u_isLight;

varying vec2 vUv;
varying float vViewZ;

${GLSL_OKLAB}

void main() {
  // Warm left wall (s0 -> s1 -> s2) vs cool right wall (s2 -> s3 -> s1) matching Paper
  float flow = u_time * (0.12 + u_tension * 0.04) + u_phase * 1.4 + u_mid * 0.22;
  float diag = vUv.x * 0.62 + (1.0 - vUv.y) * 0.48;
  float wave = sin(diag * 3.4 + flow * 1.4) * 0.07;
  float gradT = clamp(diag + wave + u_buildMix * 0.04 - u_breakMix * 0.03, 0.0, 1.0);

  vec3 warmCol = samplePalette(gradT * 0.56, u_s0, u_s1, u_s2, u_s3);
  vec3 coolCol = samplePalette(0.46 + gradT * 0.54, u_s0, u_s1, u_s2, u_s3);
  vec3 col = mix(warmCol, coolCol, step(0.0, u_wallSide));

  // Subtle internal architectural light stratification
  float band = 0.5 + 0.5 * sin(vUv.y * 10.0 + flow * (0.9 + u_tension * 0.35));
  float shimmer = band * (0.025 + u_air * 0.045 + u_buildMix * 0.02);

  // Governed luminous lift (strictly calm and Paper-matched, never clipping)
  float dropLift = u_dropMix * 0.06 + u_lumBoost * 0.08;
  float breakCalm = 1.0 - u_breakMix * 0.08;
  float gain = mix(
    (0.88 + u_energy * 0.16 + u_kick * 0.26 + u_onset * 0.16 + shimmer + dropLift) * breakCalm,
    (0.94 + u_energy * 0.05 + u_kick * 0.09 + u_onset * 0.05 + shimmer * 0.3 + dropLift * 0.38) * mix(1.0, 0.96, u_breakMix),
    u_isLight
  );
  col = col * gain;
  if (u_isLight < 0.5) {
    col += (1.0 - col) * (u_onset * 0.08 + u_kick * 0.045 + u_lumBoost * 0.04);
  }

  // Crisp frameless anti-aliased light-box edges (matching Paper sharp wall slabs)
  float edgeX = smoothstep(0.0, 0.008, vUv.x) * smoothstep(1.0, 0.992, vUv.x);
  float edgeY = smoothstep(0.0, 0.010, vUv.y) * smoothstep(1.0, 0.990, vUv.y);
  float mask = edgeX * edgeY;

  // Subtle sheen
  float core = sin(vUv.x * 3.14159) * sin(vUv.y * 3.14159);
  col += (u_isLight > 0.5 ? -0.015 : 0.05) * core * (0.35 + u_kick * 0.45 + u_dropMix * 0.18);

  vec3 fogged = applyExp2Fog(clamp(col, 0.0, 1.0), u_fogColor, u_fogDensity, vViewZ);
  float alpha = mask * mix(
    0.88 + u_kick * 0.07 + u_energy * 0.04 + u_lumBoost * 0.03 - u_breakMix * 0.04,
    0.92 + u_kick * 0.05 + u_lumBoost * 0.02 - u_breakMix * 0.02,
    u_isLight
  );

  gl_FragColor = vec4(fogged, clamp(alpha, 0.0, 1.0));
}
`;

/* ==========================================================================
   Shader: Floor Light-Spill Reflections & Lower Barrel Bounce Ribbons
   ========================================================================== */
const SPILL_FRAG = /* glsl */ `
uniform vec3 u_s0;
uniform vec3 u_s1;
uniform vec3 u_s2;
uniform vec3 u_s3;
uniform vec3 u_fogColor;
uniform float u_fogDensity;
uniform float u_time;
uniform float u_mid;
uniform float u_kick;
uniform float u_onset;
uniform float u_energy;
uniform float u_breakMix;
uniform float u_buildMix;
uniform float u_dropMix;
uniform float u_lumBoost;
uniform float u_tension;
uniform float u_phase;
uniform float u_invertX;
uniform float u_isLight;

varying vec2 vUv;
varying float vViewZ;

${GLSL_OKLAB}

void main() {
  // u_invertX = 0 => bright at x=0 (left wall), fades toward x=1 (center)
  // u_invertX = 1 => bright at x=1 (right wall), fades toward x=0 (center)
  float across = mix(vUv.x, 1.0 - vUv.x, u_invertX);
  float lateralFade = pow(clamp(1.0 - across, 0.0, 1.0), 2.1);

  // Soft longitudinal ends matching the adjacent wall panel
  float longFade = smoothstep(0.0, 0.18, vUv.y) * smoothstep(1.0, 0.82, vUv.y);

  float flow = u_time * (0.14 + u_tension * 0.04) + u_phase * 1.7 + u_mid * 0.28;
  float t = clamp(vUv.y * 0.72 + across * 0.35 + sin(flow + vUv.y * 3.0) * 0.08, 0.0, 1.0);
  vec3 col = samplePalette(t, u_s0, u_s1, u_s2, u_s3);

  float structureLift = u_dropMix * 0.05 + u_lumBoost * 0.07 + u_buildMix * 0.025 - u_breakMix * 0.04;
  float strength = mix(
    0.26 + u_energy * 0.12 + u_kick * 0.20 + u_onset * 0.12 + structureLift,
    0.22 + u_energy * 0.07 + u_kick * 0.11 + u_onset * 0.06 + structureLift * 0.5,
    u_isLight
  );

  vec3 fogged = applyExp2Fog(col, u_fogColor, u_fogDensity, vViewZ);
  float alpha = lateralFade * longFade * max(0.08, strength);
  gl_FragColor = vec4(fogged, clamp(alpha, 0.0, 0.65));
}
`;

/* ==========================================================================
   Shader: Vanishing Point Portal (ColorPanels-inspired stratified GLSL)
   ========================================================================== */
const PORTAL_FRAG = /* glsl */ `
uniform vec3 u_s0;
uniform vec3 u_s1;
uniform vec3 u_s2;
uniform vec3 u_s3;
uniform float u_time;
uniform float u_mid;
uniform float u_kick;
uniform float u_onset;
uniform float u_energy;
uniform float u_air;
uniform float u_breakMix;
uniform float u_buildMix;
uniform float u_dropMix;
uniform float u_lumBoost;
uniform float u_tension;
uniform float u_isLight;

varying vec2 vUv;

${GLSL_OKLAB}

void main() {
  // Crisp stratified horizontal ColorPanels bands across vUv.y (gold -> amber -> coral -> crimson -> magenta -> indigo)
  float tClock = u_time * (0.18 + u_tension * 0.12 + u_buildMix * 0.06);
  float drift = sin(tClock * 0.9 + vUv.y * 6.0) * (0.015 + u_mid * 0.025 + u_tension * 0.01)
              + sin(vUv.x * 4.5 - tClock * 1.1) * (0.008 + u_kick * 0.012);

  // Sharp layered architectural color bands (top warm gold -> bottom deep violet)
  float yCoord = clamp(1.0 - vUv.y + drift, 0.0, 1.0);
  float bandIdx = yCoord * 9.0;
  float quantized = floor(bandIdx) / 8.0;
  float bandEdge = smoothstep(0.0, 0.16, fract(bandIdx));
  float nextQuant = min(1.0, (floor(bandIdx) + 1.0) / 8.0);
  float gradCoord = mix(quantized, nextQuant, bandEdge * mix(0.35, 0.55, u_breakMix));

  vec3 col = samplePalette(gradCoord, u_s0, u_s1, u_s2, u_s3);

  // Subtle alternating luminous horizontal strata bars (faster gentle shimmer during build/tension)
  float stripe = 0.5 + 0.5 * sin(vUv.y * 28.0 + tClock * (1.4 + u_tension * 0.95));
  float stripeAmt = 0.22 + u_buildMix * 0.06 + u_tension * 0.05 - u_breakMix * 0.06;
  col = mix(col, col * (1.10 + u_air * 0.09 + u_lumBoost * 0.05), stripe * stripeAmt);

  vec2 p = vUv - 0.5;
  float dist = length(p * vec2(1.0, 1.15));
  float heart = exp(-dist * dist * 3.8);
  float lift = u_dropMix * 0.06 + u_lumBoost * 0.08 - u_breakMix * 0.04;
  float pulse = 0.92 + u_energy * 0.14 + u_kick * 0.20 + u_onset * 0.12 + lift;

  if (u_isLight > 0.5) {
    col = clamp(col * (0.95 + u_kick * 0.07 + u_energy * 0.04 + lift * 0.42), 0.0, 1.0);
    col = mix(col, col * 1.05 + vec3(0.03), heart * (0.22 + u_lumBoost * 0.08));
  } else {
    col = col * pulse + heart * (0.05 + u_kick * 0.09 + u_onset * 0.07 + u_lumBoost * 0.05 + u_dropMix * 0.04) * mix(vec3(1.0), col, 0.55);
  }

  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

/* ==========================================================================
   Shader: Far Portal Ambient Wall-Spill Halo (z = -38.15)
   ========================================================================== */
const HALO_FRAG = /* glsl */ `
uniform vec3 u_s0;
uniform vec3 u_s1;
uniform vec3 u_s2;
uniform vec3 u_s3;
uniform float u_time;
uniform float u_kick;
uniform float u_onset;
uniform float u_energy;
uniform float u_breakMix;
uniform float u_buildMix;
uniform float u_dropMix;
uniform float u_lumBoost;
uniform float u_tension;
uniform float u_isLight;

varying vec2 vUv;

${GLSL_OKLAB}

void main() {
  // Soft rectangular/elliptical glow strictly contained behind the portal (never clips through floor)
  vec2 p = (vUv - 0.5) * 2.0;
  float r = length(p * vec2(0.95, 1.18));
  float spread = 3.8 - u_dropMix * 0.28 - u_lumBoost * 0.22 + u_breakMix * 0.2;
  float falloff = exp(-r * r * spread) * smoothstep(0.96, 0.22, r);
  float vClip = smoothstep(0.0, 0.14, vUv.y) * smoothstep(1.0, 0.86, vUv.y);

  float t = clamp(0.15 + (1.0 - vUv.y) * 0.7 + sin(u_time * (0.08 + u_tension * 0.03)) * 0.05, 0.0, 1.0);
  vec3 col = samplePalette(t, u_s0, u_s1, u_s2, u_s3);

  float lift = u_dropMix * 0.05 + u_lumBoost * 0.07 + u_buildMix * 0.025 - u_breakMix * 0.04;
  float alpha = falloff * vClip * mix(
    0.26 + u_energy * 0.10 + u_kick * 0.13 + u_onset * 0.07 + lift,
    0.10 + u_energy * 0.04 + u_kick * 0.045 + lift * 0.35,
    u_isLight
  );

  gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.55));
}
`;

/* ==========================================================================
   Shader: Translucent 3D Curved Cylindrical Interior Barrel Mesh
   ========================================================================== */
const BARREL_VERT = /* glsl */ `
varying vec2 vUv;
varying vec3 vNormalWorld;
varying vec3 vViewDir;
varying float vViewZ;

void main() {
  vUv = uv;
  vec4 worldPos = modelMatrix * vec4(position, 1.0);
  vNormalWorld = normalize(mat3(modelMatrix) * normal);
  vViewDir = normalize(cameraPosition - worldPos.xyz);
  vec4 mvPos = viewMatrix * worldPos;
  vViewZ = -mvPos.z;
  gl_Position = projectionMatrix * mvPos;
}
`;

const BARREL_FRAG = /* glsl */ `
uniform vec3 u_s1;
uniform vec3 u_s2;
uniform vec3 u_ink;
uniform vec3 u_fogColor;
uniform float u_fogDensity;
uniform float u_time;
uniform float u_energy;
uniform float u_kick;
uniform float u_breakMix;
uniform float u_buildMix;
uniform float u_dropMix;
uniform float u_lumBoost;
uniform float u_tension;
uniform float u_isLight;

varying vec2 vUv;
varying vec3 vNormalWorld;
varying vec3 vViewDir;
varying float vViewZ;

${GLSL_OKLAB}

void main() {
  // Grazing Fresnel rim along the inner curved cylindrical wall
  float ndv = abs(dot(normalize(vNormalWorld), normalize(vViewDir)));
  float fresnel = pow(clamp(1.0 - ndv, 0.0, 1.0), 2.2);

  // Longitudinal bounce gradient toward the glowing portal at vUv.y = 1.0
  float depthGrad = pow(clamp(vUv.y, 0.0, 1.0), 1.45);
  float sideGlow = pow(abs(cos(vUv.x * 6.2831853)), 1.6);

  vec3 bounceCol = mix(u_s1, u_s2, clamp(0.5 + 0.5 * sin(vUv.x * 6.2831853 + u_time * (0.25 + u_tension * 0.12)), 0.0, 1.0));
  vec3 tint = mix(u_ink * 0.45, bounceCol, 0.65 + depthGrad * 0.35);

  float lift = u_dropMix * 0.025 + u_lumBoost * 0.035 + u_buildMix * 0.015 - u_breakMix * 0.015;
  float baseAlpha = mix(0.055, 0.032, u_isLight);
  float rimAlpha = fresnel * mix(0.11 + u_tension * 0.02, 0.065 + u_tension * 0.01, u_isLight);
  float bounceAlpha = (depthGrad * 0.14 + sideGlow * 0.045) * (0.65 + u_energy * 0.35 + u_kick * 0.22 + lift * 2.0);
  float alpha = (baseAlpha + rimAlpha + bounceAlpha * mix(1.0, 0.52, u_isLight)) * smoothstep(0.0, 0.08, vUv.y);

  vec3 fogged = applyExp2Fog(tint, u_fogColor, u_fogDensity * 0.72, vViewZ);
  gl_FragColor = vec4(fogged, clamp(alpha, 0.0, 0.28));
}
`;

/* ==========================================================================
   Procedural Geometry & Dynamic Spine Updaters
   ========================================================================== */
interface SlabSpec {
  geometry: THREE.BufferGeometry;
  tStart: number;
  tEnd: number;
  /** Cube: side (-1 left, +1 right), padFrac */
  side?: -1 | 1;
  padFrac?: number;
  /** Cylinder: angleStart/angleEnd in radians, scale radius multiplier */
  angleStart?: number;
  angleEnd?: number;
  radiusScale?: number;
  segZ: number;
  segV: number;
  isFloorSpill?: boolean;
  spillWidth?: number;
}

interface DashedRailEntry {
  line: THREE.Line;
  geo: THREE.BufferGeometry;
  posAttr: THREE.BufferAttribute;
  distAttr: THREE.BufferAttribute;
  idx: number;
}

interface CorridorRig {
  shape: CorridorShape;
  group: THREE.Group;
  disposables: {
    geometries: THREE.BufferGeometry[];
    materials: THREE.Material[];
  };
  primaryLineMat: THREE.LineBasicMaterial;
  dashedLineMat: THREE.LineDashedMaterial;
  shaderMaterials: THREE.ShaderMaterial[];
  portalMesh: THREE.Mesh;
  haloMesh: THREE.Mesh;
  baysGeo: THREE.BufferGeometry;
  solidRailsGeo: THREE.BufferGeometry;
  dashedRails: DashedRailEntry[];
  slabs: SlabSpec[];
  barrelGeo?: THREE.BufferGeometry;
  updateGeometry: (scrollOffset: number, sway: number) => void;
}

function createColorUniforms(tokens: PaletteModeTokens) {
  return {
    u_s0: { value: hexToSrgbVec3(tokens.stops[0], new THREE.Vector3()) },
    u_s1: { value: hexToSrgbVec3(tokens.stops[1], new THREE.Vector3()) },
    u_s2: { value: hexToSrgbVec3(tokens.stops[2], new THREE.Vector3()) },
    u_s3: { value: hexToSrgbVec3(tokens.stops[3], new THREE.Vector3()) },
    u_ink: { value: hexToSrgbVec3(tokens.ink, new THREE.Vector3()) },
    u_fogColor: { value: hexToSrgbVec3(tokens.bg, new THREE.Vector3()) },
    u_fogDensity: { value: FOG_DENSITY },
    u_time: { value: 0 },
    u_mid: { value: 0.25 },
    u_kick: { value: 0 },
    u_onset: { value: 0 },
    u_energy: { value: 0.3 },
    u_air: { value: 0.1 },
    u_breakMix: { value: 0 },
    u_buildMix: { value: 0 },
    u_dropMix: { value: 0 },
    u_lumBoost: { value: 0 },
    u_tension: { value: 0 },
    u_isLight: { value: 0 },
  };
}

function buildIndexedGrid(segZ: number, segV: number): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  const vertCount = (segZ + 1) * (segV + 1);
  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);

  let uvPtr = 0;
  for (let iz = 0; iz <= segZ; iz++) {
    const u = iz / segZ;
    for (let iv = 0; iv <= segV; iv++) {
      const v = iv / segV;
      uvs[uvPtr++] = u;
      uvs[uvPtr++] = v;
    }
  }

  const indices: number[] = [];
  const stride = segV + 1;
  for (let iz = 0; iz < segZ; iz++) {
    for (let iv = 0; iv < segV; iv++) {
      const a = iz * stride + iv;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

function buildFloorGrid(segZ: number, segX: number): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  const vertCount = (segZ + 1) * (segX + 1);
  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);

  let uvPtr = 0;
  for (let iz = 0; iz <= segZ; iz++) {
    const v = iz / segZ;
    for (let ix = 0; ix <= segX; ix++) {
      const u = ix / segX;
      uvs[uvPtr++] = u;
      uvs[uvPtr++] = v;
    }
  }

  const indices: number[] = [];
  const stride = segX + 1;
  for (let iz = 0; iz < segZ; iz++) {
    for (let ix = 0; ix < segX; ix++) {
      const a = iz * stride + ix;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      indices.push(a, b, c, b, d, c);
    }
  }

  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

function createCorridorRig(
  shape: CorridorShape,
  tokens: PaletteModeTokens,
  isLight: boolean
): CorridorRig {
  const group = new THREE.Group();
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
  const shaderMaterials: THREE.ShaderMaterial[] = [];

  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    geometries.push(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    materials.push(m);
    return m;
  };
  const trackShader = (m: THREE.ShaderMaterial): THREE.ShaderMaterial => {
    materials.push(m);
    shaderMaterials.push(m);
    return m;
  };

  const primaryLineMat = trackMat(
    new THREE.LineBasicMaterial({
      color: new THREE.Color(tokens.ink),
      transparent: true,
      opacity: 0.24,
      depthWrite: false,
    })
  );

  const dashedLineMat = trackMat(
    new THREE.LineDashedMaterial({
      color: new THREE.Color(tokens.ink),
      transparent: true,
      opacity: 0.11,
      dashSize: 0.65,
      gapSize: 0.55,
      depthWrite: false,
    })
  );

  const makePanelMat = (phase: number, wallSide: -1 | 1) => {
    const u = createColorUniforms(tokens);
    u.u_isLight.value = isLight ? 1 : 0;
    return trackShader(
      new THREE.ShaderMaterial({
        vertexShader: PANEL_VERT,
        fragmentShader: PANEL_FRAG,
        uniforms: {
          ...u,
          u_phase: { value: phase },
          u_wallSide: { value: wallSide },
        },
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        fog: false,
      })
    );
  };

  const makeSpillMat = (phase: number, invertX: number) => {
    const u = createColorUniforms(tokens);
    u.u_isLight.value = isLight ? 1 : 0;
    return trackShader(
      new THREE.ShaderMaterial({
        vertexShader: PANEL_VERT,
        fragmentShader: SPILL_FRAG,
        uniforms: {
          ...u,
          u_phase: { value: phase },
          u_invertX: { value: invertX },
        },
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        fog: false,
      })
    );
  };

  const portalUniforms = createColorUniforms(tokens);
  portalUniforms.u_isLight.value = isLight ? 1 : 0;
  const portalMat = trackShader(
    new THREE.ShaderMaterial({
      vertexShader: PANEL_VERT,
      fragmentShader: PORTAL_FRAG,
      uniforms: portalUniforms,
      transparent: false,
      depthWrite: true,
      fog: false,
    })
  );

  const haloUniforms = createColorUniforms(tokens);
  haloUniforms.u_isLight.value = isLight ? 1 : 0;
  const haloMat = trackShader(
    new THREE.ShaderMaterial({
      vertexShader: PANEL_VERT,
      fragmentShader: HALO_FRAG,
      uniforms: haloUniforms,
      transparent: true,
      depthTest: true,
      depthWrite: false,
      fog: false,
    })
  );

  const slabs: SlabSpec[] = [];
  const dashedRails: DashedRailEntry[] = [];

  if (shape === 'cube') {
    /* ------------------------------------------------------------------------
       Mode A: Rectangular Tunnel (12 × 7.4 × 38)
       ------------------------------------------------------------------------ */
    // 10 receding rectangular bay frames (4 edges * 2 verts * 10 = 80 verts)
    const baysGeo = trackGeo(new THREE.BufferGeometry());
    baysGeo.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array(BAY_COUNT * 8 * 3), 3)
    );
    const baysLines = new THREE.LineSegments(baysGeo, primaryLineMat);
    baysLines.frustumCulled = false;
    baysLines.renderOrder = 5;
    group.add(baysLines);

    // 4 continuous curved corner rails (TL, TR, BR, BL)
    const solidRailsGeo = trackGeo(new THREE.BufferGeometry());
    solidRailsGeo.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array(4 * RAIL_SEGMENTS * 2 * 3), 3)
    );
    const solidRailsLines = new THREE.LineSegments(solidRailsGeo, primaryLineMat);
    solidRailsLines.frustumCulled = false;
    solidRailsLines.renderOrder = 5;
    group.add(solidRailsLines);

    // 4 dimmer dashed mid-axis rails (Top, Bottom, Left, Right midpoints)
    for (let i = 0; i < 4; i++) {
      const geo = trackGeo(new THREE.BufferGeometry());
      const posAttr = new THREE.BufferAttribute(new Float32Array((RAIL_SEGMENTS + 1) * 3), 3);
      const distAttr = new THREE.BufferAttribute(new Float32Array(RAIL_SEGMENTS + 1), 1);
      geo.setAttribute('position', posAttr);
      geo.setAttribute('lineDistance', distAttr);
      const line = new THREE.Line(geo, dashedLineMat);
      line.frustumCulled = false;
      line.renderOrder = 5;
      dashedRails.push({ line, geo, posAttr, distAttr, idx: i });
      group.add(line);
    }

    // 4 frameless perspective-mounted glowing wall slabs
    const slabDefs: {
      side: -1 | 1;
      tStart: number;
      tEnd: number;
      padFrac: number;
      phase: number;
    }[] = [
      { side: -1, tStart: 0.14, tEnd: 0.44, padFrac: 0.16, phase: 0.0 },
      { side: -1, tStart: 0.56, tEnd: 0.80, padFrac: 0.19, phase: 1.3 },
      { side: 1, tStart: 0.22, tEnd: 0.54, padFrac: 0.16, phase: 2.6 },
      { side: 1, tStart: 0.64, tEnd: 0.86, padFrac: 0.19, phase: 3.9 },
    ];

    for (const def of slabDefs) {
      const geo = trackGeo(buildIndexedGrid(16, 1));
      const mesh = new THREE.Mesh(geo, makePanelMat(def.phase, def.side));
      mesh.frustumCulled = false;
      mesh.renderOrder = 4;
      group.add(mesh);
      slabs.push({
        geometry: geo,
        tStart: def.tStart,
        tEnd: def.tEnd,
        side: def.side,
        padFrac: def.padFrac,
        segZ: 16,
        segV: 1,
      });
    }

    // 2 floor light-spill reflection quads hugging y = -hh + 0.015 extending 28% inward
    const spillWidth = CUBE_W * 0.28;
    const spillDefs: {
      side: -1 | 1;
      tStart: number;
      tEnd: number;
      phase: number;
      invertX: number;
    }[] = [
      { side: -1, tStart: 0.14, tEnd: 0.44, phase: 0.0, invertX: 0.0 },
      { side: 1, tStart: 0.22, tEnd: 0.54, phase: 2.6, invertX: 1.0 },
    ];

    for (const def of spillDefs) {
      const geo = trackGeo(buildFloorGrid(16, 4));
      const mesh = new THREE.Mesh(geo, makeSpillMat(def.phase, def.invertX));
      mesh.frustumCulled = false;
      mesh.renderOrder = 3;
      group.add(mesh);
      slabs.push({
        geometry: geo,
        tStart: def.tStart,
        tEnd: def.tEnd,
        side: def.side,
        segZ: 16,
        segV: 4,
        isFloorSpill: true,
        spillWidth,
      });
    }

    // Vanishing point portal & ambient wall-spill halo
    const portalGeo = trackGeo(new THREE.PlaneGeometry(CUBE_W, CUBE_H));
    const portalMesh = new THREE.Mesh(portalGeo, portalMat);
    portalMesh.position.set(curveX(-TUNNEL_DEPTH, 0), 0, -TUNNEL_DEPTH);
    group.add(portalMesh);

    const haloGeo = trackGeo(new THREE.PlaneGeometry(CUBE_W * 1.48, CUBE_H * 1.15));
    const haloMesh = new THREE.Mesh(haloGeo, haloMat);
    haloMesh.position.set(curveX(-TUNNEL_DEPTH, 0), 0, -TUNNEL_DEPTH - 0.15);
    group.add(haloMesh);

    const corners: [number, number][] = [
      [-CUBE_HW, CUBE_HH],
      [CUBE_HW, CUBE_HH],
      [CUBE_HW, -CUBE_HH],
      [-CUBE_HW, -CUBE_HH],
    ];
    const midAxes: [number, number][] = [
      [0, CUBE_HH],
      [0, -CUBE_HH],
      [-CUBE_HW, 0],
      [CUBE_HW, 0],
    ];

    const updateGeometry = (scrollOffset: number, sway: number) => {
      // Bays
      const bayAttr = baysGeo.getAttribute('position') as THREE.BufferAttribute;
      const bp = bayAttr.array as Float32Array;
      let ptr = 0;
      for (let i = 0; i < BAY_COUNT; i++) {
        const z = -(i * BAY_SPACING) + scrollOffset - BAY_SPACING;
        const cx = curveX(z, sway);
        const x0 = cx - CUBE_HW;
        const x1 = cx + CUBE_HW;
        const y0 = -CUBE_HH;
        const y1 = CUBE_HH;
        // Top
        bp[ptr++] = x0; bp[ptr++] = y1; bp[ptr++] = z;
        bp[ptr++] = x1; bp[ptr++] = y1; bp[ptr++] = z;
        // Right
        bp[ptr++] = x1; bp[ptr++] = y1; bp[ptr++] = z;
        bp[ptr++] = x1; bp[ptr++] = y0; bp[ptr++] = z;
        // Bottom
        bp[ptr++] = x1; bp[ptr++] = y0; bp[ptr++] = z;
        bp[ptr++] = x0; bp[ptr++] = y0; bp[ptr++] = z;
        // Left
        bp[ptr++] = x0; bp[ptr++] = y0; bp[ptr++] = z;
        bp[ptr++] = x0; bp[ptr++] = y1; bp[ptr++] = z;
      }
      bayAttr.needsUpdate = true;

      // Solid corner rails
      const solidAttr = solidRailsGeo.getAttribute('position') as THREE.BufferAttribute;
      const sp = solidAttr.array as Float32Array;
      ptr = 0;
      for (let c = 0; c < 4; c++) {
        const ox = corners[c][0];
        const oy = corners[c][1];
        for (let s = 0; s < RAIL_SEGMENTS; s++) {
          const z0 = -(s / RAIL_SEGMENTS) * TUNNEL_DEPTH;
          const z1 = -((s + 1) / RAIL_SEGMENTS) * TUNNEL_DEPTH;
          sp[ptr++] = curveX(z0, sway) + ox; sp[ptr++] = oy; sp[ptr++] = z0;
          sp[ptr++] = curveX(z1, sway) + ox; sp[ptr++] = oy; sp[ptr++] = z1;
        }
      }
      solidAttr.needsUpdate = true;

      // Dashed mid-axis rails (inline cumulative Euclidean lineDistance — zero allocs)
      for (let i = 0; i < dashedRails.length; i++) {
        const dr = dashedRails[i];
        const ox = midAxes[dr.idx][0];
        const oy = midAxes[dr.idx][1];
        const p = dr.posAttr.array as Float32Array;
        const dist = dr.distAttr.array as Float32Array;
        let dp = 0;
        let cumDist = 0;
        let prevX = 0;
        let prevY = 0;
        let prevZ = 0;
        for (let s = 0; s <= RAIL_SEGMENTS; s++) {
          const z = -(s / RAIL_SEGMENTS) * TUNNEL_DEPTH;
          const x = curveX(z, sway) + ox;
          const y = oy;
          p[dp++] = x;
          p[dp++] = y;
          p[dp++] = z;
          if (s > 0) {
            const dx = x - prevX;
            const dy = y - prevY;
            const dz = z - prevZ;
            cumDist += Math.sqrt(dx * dx + dy * dy + dz * dz);
          }
          dist[s] = cumDist;
          prevX = x;
          prevY = y;
          prevZ = z;
        }
        dr.posAttr.needsUpdate = true;
        dr.distAttr.needsUpdate = true;
      }

      // Wall slabs & floor light-spill quads
      for (let i = 0; i < slabs.length; i++) {
        const slab = slabs[i];
        const attr = slab.geometry.getAttribute('position') as THREE.BufferAttribute;
        const p = attr.array as Float32Array;
        let qp = 0;
        const side = slab.side ?? -1;

        if (slab.isFloorSpill) {
          const w = slab.spillWidth ?? CUBE_W * 0.28;
          const wallInset = 0.04;
          const yFloor = -CUBE_HH + 0.015;
          for (let iz = 0; iz <= slab.segZ; iz++) {
            const z = -(slab.tStart + (slab.tEnd - slab.tStart) * (iz / slab.segZ)) * TUNNEL_DEPTH;
            const cx = curveX(z, sway);
            const xLeft = side === -1 ? cx - CUBE_HW + wallInset : cx + CUBE_HW - wallInset - w;
            for (let ix = 0; ix <= slab.segV; ix++) {
              p[qp++] = xLeft + w * (ix / slab.segV);
              p[qp++] = yFloor;
              p[qp++] = z;
            }
          }
        } else {
          const pad = CUBE_H * (slab.padFrac ?? 0.16);
          const yBot = -CUBE_HH + pad;
          const yTop = CUBE_HH - pad;
          const ox = side * (CUBE_HW - 0.045);
          for (let iz = 0; iz <= slab.segZ; iz++) {
            const z = -(slab.tStart + (slab.tEnd - slab.tStart) * (iz / slab.segZ)) * TUNNEL_DEPTH;
            const x = curveX(z, sway) + ox;
            p[qp++] = x; p[qp++] = yBot; p[qp++] = z;
            p[qp++] = x; p[qp++] = yTop; p[qp++] = z;
          }
        }
        attr.needsUpdate = true;
      }

      // Portal + halo aligned to vanishing end
      const endX = curveX(-TUNNEL_DEPTH, sway);
      portalMesh.position.set(endX, 0, -TUNNEL_DEPTH);
      haloMesh.position.set(endX, 0, -TUNNEL_DEPTH - 0.15);
    };

    updateGeometry(BAY_SPACING * 0.5, 0);

    return {
      shape,
      group,
      disposables: { geometries, materials },
      primaryLineMat,
      dashedLineMat,
      shaderMaterials,
      portalMesh,
      haloMesh,
      baysGeo,
      solidRailsGeo,
      dashedRails,
      slabs,
      updateGeometry,
    };
  }

  /* --------------------------------------------------------------------------
     Mode B: Elliptical 3D Cylindrical Bore (rx = 6.2, ry = 5.2, depth = 38)
     -------------------------------------------------------------------------- */
  // 10 receding 3D circular/elliptical rib rings (64 segments each)
  const baysGeo = trackGeo(new THREE.BufferGeometry());
  baysGeo.setAttribute(
    'position',
    new THREE.BufferAttribute(new Float32Array(BAY_COUNT * CYL_RING_SEGMENTS * 2 * 3), 3)
  );
  const baysLines = new THREE.LineSegments(baysGeo, primaryLineMat);
  baysLines.frustumCulled = false;
  baysLines.renderOrder = 5;
  group.add(baysLines);

  // 8 primary solid longitudinal curved generator rails
  const solidRailsGeo = trackGeo(new THREE.BufferGeometry());
  solidRailsGeo.setAttribute(
    'position',
    new THREE.BufferAttribute(new Float32Array(8 * RAIL_SEGMENTS * 2 * 3), 3)
  );
  const solidRailsLines = new THREE.LineSegments(solidRailsGeo, primaryLineMat);
  solidRailsLines.frustumCulled = false;
  solidRailsLines.renderOrder = 5;
  group.add(solidRailsLines);

  // 8 secondary dashed longitudinal curved generator rails
  for (let i = 0; i < 8; i++) {
    const geo = trackGeo(new THREE.BufferGeometry());
    const posAttr = new THREE.BufferAttribute(new Float32Array((RAIL_SEGMENTS + 1) * 3), 3);
    const distAttr = new THREE.BufferAttribute(new Float32Array(RAIL_SEGMENTS + 1), 1);
    geo.setAttribute('position', posAttr);
    geo.setAttribute('lineDistance', distAttr);
    const line = new THREE.Line(geo, dashedLineMat);
    line.frustumCulled = false;
    line.renderOrder = 5;
    dashedRails.push({ line, geo, posAttr, distAttr, idx: i * 2 + 1 });
    group.add(line);
  }

  // Translucent 3D curved interior barrel mesh (48 radial × 28 longitudinal)
  const BARREL_RAD_SEGS = 48;
  const BARREL_Z_SEGS = 28;
  const barrelGeo = trackGeo(buildIndexedGrid(BARREL_RAD_SEGS, BARREL_Z_SEGS));
  // Pre-allocate and populate analytical inward elliptical unit normals ONCE (zero per-frame cost)
  const barrelNormals = new Float32Array((BARREL_RAD_SEGS + 1) * (BARREL_Z_SEGS + 1) * 3);
  let nPtr = 0;
  for (let ir = 0; ir <= BARREL_RAD_SEGS; ir++) {
    const angle = (ir / BARREL_RAD_SEGS) * Math.PI * 2;
    const rnx = -Math.cos(angle) / CYL_RX;
    const rny = Math.sin(angle) / CYL_RY;
    const invLen = 1 / Math.sqrt(rnx * rnx + rny * rny);
    const nx = rnx * invLen;
    const ny = rny * invLen;
    for (let iz = 0; iz <= BARREL_Z_SEGS; iz++) {
      barrelNormals[nPtr++] = nx;
      barrelNormals[nPtr++] = ny;
      barrelNormals[nPtr++] = 0;
    }
  }
  barrelGeo.setAttribute('normal', new THREE.BufferAttribute(barrelNormals, 3));
  const barrelUniforms = createColorUniforms(tokens);
  barrelUniforms.u_isLight.value = isLight ? 1 : 0;
  const barrelMat = trackShader(
    new THREE.ShaderMaterial({
      vertexShader: BARREL_VERT,
      fragmentShader: BARREL_FRAG,
      uniforms: barrelUniforms,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: false,
    })
  );
  const barrelMesh = new THREE.Mesh(barrelGeo, barrelMat);
  barrelMesh.frustumCulled = false;
  barrelMesh.renderOrder = 2;
  group.add(barrelMesh);

  // 4 curved 3D cylindrical-arc glowing OKLCH wall panels (16 × 8 tessellated)
  const arcDefs: {
    angleStart: number;
    angleEnd: number;
    tStart: number;
    tEnd: number;
    phase: number;
    wallSide: -1 | 1;
  }[] = [
    { angleStart: 152 * DEG2RAD, angleEnd: 208 * DEG2RAD, tStart: 0.14, tEnd: 0.44, phase: 0.0, wallSide: -1 },
    { angleStart: 158 * DEG2RAD, angleEnd: 202 * DEG2RAD, tStart: 0.56, tEnd: 0.80, phase: 1.3, wallSide: -1 },
    { angleStart: -28 * DEG2RAD, angleEnd: 28 * DEG2RAD, tStart: 0.22, tEnd: 0.54, phase: 2.6, wallSide: 1 },
    { angleStart: -22 * DEG2RAD, angleEnd: 22 * DEG2RAD, tStart: 0.64, tEnd: 0.86, phase: 3.9, wallSide: 1 },
  ];

  for (const def of arcDefs) {
    const geo = trackGeo(buildIndexedGrid(16, 8));
    const mesh = new THREE.Mesh(geo, makePanelMat(def.phase, def.wallSide));
    mesh.frustumCulled = false;
    mesh.renderOrder = 4;
    group.add(mesh);
    slabs.push({
      geometry: geo,
      tStart: def.tStart,
      tEnd: def.tEnd,
      angleStart: def.angleStart,
      angleEnd: def.angleEnd,
      radiusScale: 0.985,
      segZ: 16,
      segV: 8,
    });
  }

  // 2 curved lower-barrel floor bounce-light spill ribbons hugging bottom arc (62°..118°)
  const bounceDefs: {
    tStart: number;
    tEnd: number;
    phase: number;
    invertX: number;
  }[] = [
    { tStart: 0.14, tEnd: 0.44, phase: 0.0, invertX: 0.0 }, // leftNear bounce (fades left -> right)
    { tStart: 0.22, tEnd: 0.54, phase: 2.6, invertX: 1.0 }, // rightNear bounce (fades right -> left)
  ];

  for (const def of bounceDefs) {
    const geo = trackGeo(buildFloorGrid(16, 8));
    const mesh = new THREE.Mesh(geo, makeSpillMat(def.phase, def.invertX));
    mesh.frustumCulled = false;
    mesh.renderOrder = 3;
    group.add(mesh);
    slabs.push({
      geometry: geo,
      tStart: def.tStart,
      tEnd: def.tEnd,
      // 118° (left-bottom) -> 62° (right-bottom) so u=0 is left, u=1 is right
      angleStart: 118 * DEG2RAD,
      angleEnd: 62 * DEG2RAD,
      radiusScale: 0.988,
      segZ: 16,
      segV: 8,
      isFloorSpill: true,
    });
  }

  // Circular/elliptical Vanishing Point Portal scaled to (rx, ry)
  const portalGeo = trackGeo(new THREE.CircleGeometry(1, CYL_RING_SEGMENTS));
  const portalMesh = new THREE.Mesh(portalGeo, portalMat);
  portalMesh.scale.set(CYL_RX, CYL_RY, 1);
  portalMesh.position.set(curveX(-TUNNEL_DEPTH, 0), 0, -TUNNEL_DEPTH);
  group.add(portalMesh);

  const haloGeo = trackGeo(new THREE.PlaneGeometry(1, 1));
  const haloMesh = new THREE.Mesh(haloGeo, haloMat);
  haloMesh.scale.set(CYL_RX * 2.25, CYL_RY * 2.0, 1);
  haloMesh.position.set(curveX(-TUNNEL_DEPTH, 0), 0, -TUNNEL_DEPTH - 0.15);
  group.add(haloMesh);

  const updateGeometry = (scrollOffset: number, sway: number) => {
    // Elliptical rib rings
    const bayAttr = baysGeo.getAttribute('position') as THREE.BufferAttribute;
    const bp = bayAttr.array as Float32Array;
    let ptr = 0;
    for (let i = 0; i < BAY_COUNT; i++) {
      const z = -(i * BAY_SPACING) + scrollOffset - BAY_SPACING;
      const cx = curveX(z, sway);
      for (let s = 0; s < CYL_RING_SEGMENTS; s++) {
        const a0 = (s / CYL_RING_SEGMENTS) * Math.PI * 2;
        const a1 = ((s + 1) / CYL_RING_SEGMENTS) * Math.PI * 2;
        bp[ptr++] = cx + Math.cos(a0) * CYL_RX;
        bp[ptr++] = -Math.sin(a0) * CYL_RY;
        bp[ptr++] = z;
        bp[ptr++] = cx + Math.cos(a1) * CYL_RX;
        bp[ptr++] = -Math.sin(a1) * CYL_RY;
        bp[ptr++] = z;
      }
    }
    bayAttr.needsUpdate = true;

    // 8 primary solid generator rails (even indices)
    const solidAttr = solidRailsGeo.getAttribute('position') as THREE.BufferAttribute;
    const sp = solidAttr.array as Float32Array;
    ptr = 0;
    for (let g = 0; g < 8; g++) {
      const angle = ((g * 2) / CYL_GEN_COUNT) * Math.PI * 2;
      const ox = Math.cos(angle) * CYL_RX;
      const oy = -Math.sin(angle) * CYL_RY;
      for (let s = 0; s < RAIL_SEGMENTS; s++) {
        const z0 = -(s / RAIL_SEGMENTS) * TUNNEL_DEPTH;
        const z1 = -((s + 1) / RAIL_SEGMENTS) * TUNNEL_DEPTH;
        sp[ptr++] = curveX(z0, sway) + ox; sp[ptr++] = oy; sp[ptr++] = z0;
        sp[ptr++] = curveX(z1, sway) + ox; sp[ptr++] = oy; sp[ptr++] = z1;
      }
    }
    solidAttr.needsUpdate = true;

    // 8 secondary dashed generator rails (inline cumulative Euclidean lineDistance — zero allocs)
    for (let i = 0; i < dashedRails.length; i++) {
      const dr = dashedRails[i];
      const angle = (dr.idx / CYL_GEN_COUNT) * Math.PI * 2;
      const ox = Math.cos(angle) * CYL_RX;
      const oy = -Math.sin(angle) * CYL_RY;
      const p = dr.posAttr.array as Float32Array;
      const dist = dr.distAttr.array as Float32Array;
      let dp = 0;
      let cumDist = 0;
      let prevX = 0;
      let prevY = 0;
      let prevZ = 0;
      for (let s = 0; s <= RAIL_SEGMENTS; s++) {
        const z = -(s / RAIL_SEGMENTS) * TUNNEL_DEPTH;
        const x = curveX(z, sway) + ox;
        const y = oy;
        p[dp++] = x;
        p[dp++] = y;
        p[dp++] = z;
        if (s > 0) {
          const dx = x - prevX;
          const dy = y - prevY;
          const dz = z - prevZ;
          cumDist += Math.sqrt(dx * dx + dy * dy + dz * dz);
        }
        dist[s] = cumDist;
        prevX = x;
        prevY = y;
        prevZ = z;
      }
      dr.posAttr.needsUpdate = true;
      dr.distAttr.needsUpdate = true;
    }

    // Translucent curved interior barrel mesh (analytical normals pre-populated once)
    const barrelAttr = barrelGeo.getAttribute('position') as THREE.BufferAttribute;
    const brp = barrelAttr.array as Float32Array;
    let bPtr = 0;
    for (let ir = 0; ir <= BARREL_RAD_SEGS; ir++) {
      const angle = (ir / BARREL_RAD_SEGS) * Math.PI * 2;
      const ox = Math.cos(angle) * CYL_RX;
      const oy = -Math.sin(angle) * CYL_RY;
      for (let iz = 0; iz <= BARREL_Z_SEGS; iz++) {
        const z = -(iz / BARREL_Z_SEGS) * TUNNEL_DEPTH;
        brp[bPtr++] = curveX(z, sway) + ox;
        brp[bPtr++] = oy;
        brp[bPtr++] = z;
      }
    }
    barrelAttr.needsUpdate = true;

    // Curved arc wall panels & floor bounce ribbons
    for (let i = 0; i < slabs.length; i++) {
      const slab = slabs[i];
      const attr = slab.geometry.getAttribute('position') as THREE.BufferAttribute;
      const p = attr.array as Float32Array;
      let qp = 0;
      const a0 = slab.angleStart ?? 0;
      const a1 = slab.angleEnd ?? 0;
      const rScale = slab.radiusScale ?? 0.985;
      const rx = CYL_RX * rScale;
      const ry = CYL_RY * rScale;

      for (let iz = 0; iz <= slab.segZ; iz++) {
        const z = -(slab.tStart + (slab.tEnd - slab.tStart) * (iz / slab.segZ)) * TUNNEL_DEPTH;
        const cx = curveX(z, sway);
        for (let iv = 0; iv <= slab.segV; iv++) {
          const a = a0 + (a1 - a0) * (iv / slab.segV);
          p[qp++] = cx + Math.cos(a) * rx;
          p[qp++] = -Math.sin(a) * ry;
          p[qp++] = z;
        }
      }
      attr.needsUpdate = true;
    }

    const endX = curveX(-TUNNEL_DEPTH, sway);
    portalMesh.position.set(endX, 0, -TUNNEL_DEPTH);
    haloMesh.position.set(endX, 0, -TUNNEL_DEPTH - 0.15);
  };

  updateGeometry(BAY_SPACING * 0.5, 0);

  return {
    shape,
    group,
    disposables: { geometries, materials },
    primaryLineMat,
    dashedLineMat,
    shaderMaterials,
    portalMesh,
    haloMesh,
    baysGeo,
    solidRailsGeo,
    dashedRails,
    slabs,
    barrelGeo,
    updateGeometry,
  };
}

function disposeRig(rig: CorridorRig, scene: THREE.Scene): void {
  scene.remove(rig.group);
  for (let i = 0; i < rig.disposables.geometries.length; i++) {
    rig.disposables.geometries[i].dispose();
  }
  for (let i = 0; i < rig.disposables.materials.length; i++) {
    rig.disposables.materials[i].dispose();
  }
}

function applyPaletteToRig(
  rig: CorridorRig,
  tokens: PaletteModeTokens,
  isLight: boolean
): void {
  const inkColor = new THREE.Color(tokens.ink);
  rig.primaryLineMat.color.copy(inkColor);
  rig.dashedLineMat.color.copy(inkColor);

  const s0 = hexToSrgbVec3(tokens.stops[0], new THREE.Vector3());
  const s1 = hexToSrgbVec3(tokens.stops[1], new THREE.Vector3());
  const s2 = hexToSrgbVec3(tokens.stops[2], new THREE.Vector3());
  const s3 = hexToSrgbVec3(tokens.stops[3], new THREE.Vector3());
  const ink = hexToSrgbVec3(tokens.ink, new THREE.Vector3());
  const bg = hexToSrgbVec3(tokens.bg, new THREE.Vector3());
  const lightFlag = isLight ? 1 : 0;

  for (let i = 0; i < rig.shaderMaterials.length; i++) {
    const u = rig.shaderMaterials[i].uniforms;
    if (u.u_s0) (u.u_s0.value as THREE.Vector3).copy(s0);
    if (u.u_s1) (u.u_s1.value as THREE.Vector3).copy(s1);
    if (u.u_s2) (u.u_s2.value as THREE.Vector3).copy(s2);
    if (u.u_s3) (u.u_s3.value as THREE.Vector3).copy(s3);
    if (u.u_ink) (u.u_ink.value as THREE.Vector3).copy(ink);
    if (u.u_fogColor) (u.u_fogColor.value as THREE.Vector3).copy(bg);
    if (u.u_isLight) u.u_isLight.value = lightFlag;
  }
}

/* ==========================================================================
   React Component
   ========================================================================== */
export function Study05Corridor({
  engine,
  paletteId,
  mode,
  reducedMotion,
  corridorShape,
}: Study05CorridorProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const reticleGroupRef = useRef<SVGGElement | null>(null);
  const reticleCircleRef = useRef<SVGCircleElement | null>(null);
  const reticleTopRef = useRef<SVGLineElement | null>(null);
  const reticleBottomRef = useRef<SVGLineElement | null>(null);
  const reticleLeftRef = useRef<SVGLineElement | null>(null);
  const reticleRightRef = useRef<SVGLineElement | null>(null);

  const sceneRef = useRef<THREE.Scene | null>(null);
  const rigRef = useRef<CorridorRig | null>(null);

  const paletteRef = useRef<PaletteId>(paletteId);
  const modeRef = useRef<ColorMode>(mode);
  const reducedMotionRef = useRef<boolean>(reducedMotion);

  paletteRef.current = paletteId;
  modeRef.current = mode;
  reducedMotionRef.current = reducedMotion;

  const initialTokens = getPaletteTokens(paletteId, mode);

  // 1. Initialize WebGLRenderer, Scene, Camera, ResizeObserver & Audio rAF Loop
  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const tokens = getPaletteTokens(paletteRef.current, modeRef.current);
    const isLight = modeRef.current === 'light';

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.setAttribute('aria-hidden', 'true');
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(tokens.bg);
    scene.fog = new THREE.FogExp2(tokens.bg, FOG_DENSITY);
    sceneRef.current = scene;

    const camera = new THREE.PerspectiveCamera(CAMERA_FOV, 1, 0.1, 120);
    camera.position.set(0, 0, CAMERA_Z);
    camera.lookAt(0, 0, -TUNNEL_DEPTH);

    let width = Math.max(1, container.clientWidth);
    let height = Math.max(1, container.clientHeight);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();

    // Build initial rig (synced cleanly by shape effect as well)
    const initialRig = createCorridorRig(corridorShape, tokens, isLight);
    scene.add(initialRig.group);
    rigRef.current = initialRig;

    // ResizeObserver
    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      width = Math.max(1, Math.round(entry.contentRect.width));
      height = Math.max(1, Math.round(entry.contentRect.height));
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    });
    ro.observe(container);

    // Fixed-timestep (1/60s, maxSubSteps 4) interpolated springs & momentum (zero per-frame allocs)
    const stepper = new FixedTimestepStepper(1 / 60, 4);
    const scrollMomentum = new MomentumScalar(BAY_SPACING * 0.5, 2.0, 12.0);
    const swaySpring = new DampedSpring(0, 7.5, 5.4, -1.6, 1.6);
    const camZSpring = new DampedSpring(CAMERA_Z, 10, 6.8, -0.35, 1.1);
    const reticleSpring = new DampedSpring(22, 22, 9.0, 18, 42);

    let shaderTime = 0;
    let prevTs = 0;
    let prevDriftTime = -1;
    let activeFrame: Readonly<MotionFrame> | null = null;
    let activeRm = false;
    const portalCenter = new THREE.Vector3();

    const stepSimulation = (dtSec: number) => {
      const frame = activeFrame;
      if (!frame) return;

      scrollMomentum.snapshotPrev();
      swaySpring.snapshotPrev();
      camZSpring.snapshotPrev();
      reticleSpring.snapshotPrev();

      if (activeRm) {
        // Honor reducedMotion strictly: freeze scroll/sway/camZ/reticle displacement
        scrollMomentum.velocity = 0;
        swaySpring.step(0, dtSec);
        camZSpring.step(CAMERA_Z, dtSec);
        reticleSpring.step(22, dtSec);
        return;
      }

      // Forward corridor glide: keep >= 1.15 units/s even in silence or when paused
      const idleFactor = frame.playing ? frame.calmIdle : 1.0;
      const grooveSpeed =
        (frame.bpm / 125) * 3.8 * (0.78 + frame.energy * 0.42 + frame.kickPulse * 0.22);
      let targetSpeed = 1.25 * idleFactor + grooveSpeed * (1 - idleFactor);
      // Breakdown coasts smoothly down to meditative glide (~1.25 units/s)
      targetSpeed = targetSpeed * (1 - frame.breakdownMix) + 1.25 * frame.breakdownMix;
      // Build applies steady gentle acceleration; Drop adds smooth momentum surge
      targetSpeed += frame.buildMix * (0.9 + frame.sceneTension * 0.85);
      targetSpeed += frame.dropMix * 2.2;
      if (targetSpeed < 1.15) targetSpeed = 1.15;
      scrollMomentum.step(targetSpeed, dtSec, 2.6);

      // Sway: calm curved drift + wider meditative sway in breakdown
      const baseSway =
        Math.sin(frame.driftTime * 0.42) * (0.28 + frame.subWeight * 0.46 + frame.energy * 0.2) +
        frame.cameraSway * 0.22;
      const targetSway = baseSway * (1 + frame.breakdownMix * 0.45);
      swaySpring.step(targetSway, dtSec);

      // Camera depth: pulled back in breakdown, subtle pull in build, slight push on drop
      const targetCamZ =
        CAMERA_Z +
        frame.breakdownMix * 0.35 -
        frame.buildMix * 0.18 -
        frame.dropMix * 0.32 -
        frame.cameraZoom * 0.06;
      camZSpring.step(targetCamZ, dtSec);

      // Reticle radius: calm liquid breath, smooth expansion on drop
      const targetReticle =
        22 +
        frame.kickPulse * 8.5 +
        frame.beatPulse * 2.5 +
        frame.dropMix * 6.5 +
        frame.buildMix * 2.0 -
        frame.breakdownMix * 1.5;
      reticleSpring.step(targetReticle, dtSec);
    };

    const renderFrame = (frame: Readonly<MotionFrame>) => {
      const rig = rigRef.current;
      if (!rig) return;

      const rawDt =
        prevTs > 0 && frame.timestamp > prevTs
          ? Math.min(0.05, (frame.timestamp - prevTs) / 1000)
          : 0;
      prevTs = frame.timestamp;

      const rm = reducedMotionRef.current;
      activeFrame = frame;
      activeRm = rm;

      // Advance shader glow clock smoothly from MotionFrame.driftTime (stays alive in silence)
      const driftDt =
        prevDriftTime >= 0 ? Math.max(0, Math.min(0.05, frame.driftTime - prevDriftTime)) : 0;
      prevDriftTime = frame.driftTime;
      if (!rm) {
        shaderTime +=
          driftDt * (1.0 + frame.buildMix * 0.45 + frame.sceneTension * 0.35 + frame.dropMix * 0.3);
      }

      const alpha = stepper.advance(rawDt, stepSimulation);
      const scrollZ = scrollMomentum.interpolated(alpha);
      const sway = rm ? 0 : swaySpring.interpolated(alpha);
      const camZ = rm ? CAMERA_Z : camZSpring.interpolated(alpha);

      camera.position.z = camZ;

      const scrollOffset = ((scrollZ % BAY_SPACING) + BAY_SPACING) % BAY_SPACING;
      rig.updateGeometry(scrollOffset, sway);

      // Push MotionFrame uniforms directly to GPU shaders (calm luminance stays active in rm)
      const sm = rig.shaderMaterials;
      const softOnset = rm ? frame.beatPulse * 0.2 : frame.beatPulse * 0.55;
      for (let i = 0; i < sm.length; i++) {
        const u = sm[i].uniforms;
        if (u.u_time) u.u_time.value = shaderTime;
        if (u.u_mid) u.u_mid.value = frame.midBody;
        if (u.u_kick) u.u_kick.value = frame.kickPulse;
        if (u.u_onset) u.u_onset.value = softOnset;
        if (u.u_energy) u.u_energy.value = frame.energy;
        if (u.u_air) u.u_air.value = frame.airShimmer;
        if (u.u_breakMix) u.u_breakMix.value = frame.breakdownMix;
        if (u.u_buildMix) u.u_buildMix.value = frame.buildMix;
        if (u.u_dropMix) u.u_dropMix.value = frame.dropMix;
        if (u.u_lumBoost) u.u_lumBoost.value = frame.luminanceBoost;
        if (u.u_tension) u.u_tension.value = frame.sceneTension;
      }

      renderer.render(scene, camera);

      // Project EXACT 3D vanishing portal center into 2D screen pixels for reticle
      portalCenter.set(curveX(-TUNNEL_DEPTH, sway), 0, -TUNNEL_DEPTH);
      portalCenter.project(camera);
      const sx = (portalCenter.x * 0.5 + 0.5) * width;
      const sy = (-portalCenter.y * 0.5 + 0.5) * height;

      const rGroup = reticleGroupRef.current;
      if (rGroup) {
        rGroup.setAttribute('transform', `translate(${sx.toFixed(2)}, ${sy.toFixed(2)})`);
      }

      const radius = rm ? 22 : reticleSpring.interpolated(alpha);
      const armOuter = radius + 10;
      const gap = 8;

      const rCircle = reticleCircleRef.current;
      if (rCircle) {
        rCircle.setAttribute('r', radius.toFixed(2));
        if (rm) {
          rCircle.setAttribute(
            'opacity',
            (0.52 + frame.energy * 0.16 + frame.luminanceBoost * 0.12 + frame.kickPulse * 0.08).toFixed(3)
          );
        } else {
          rCircle.setAttribute('opacity', '0.64');
        }
      }
      if (reticleTopRef.current) {
        reticleTopRef.current.setAttribute('y1', (-gap).toFixed(1));
        reticleTopRef.current.setAttribute('y2', (-armOuter).toFixed(2));
      }
      if (reticleBottomRef.current) {
        reticleBottomRef.current.setAttribute('y1', gap.toFixed(1));
        reticleBottomRef.current.setAttribute('y2', armOuter.toFixed(2));
      }
      if (reticleLeftRef.current) {
        reticleLeftRef.current.setAttribute('x1', (-gap).toFixed(1));
        reticleLeftRef.current.setAttribute('x2', (-armOuter).toFixed(2));
      }
      if (reticleRightRef.current) {
        reticleRightRef.current.setAttribute('x1', gap.toFixed(1));
        reticleRightRef.current.setAttribute('x2', armOuter.toFixed(2));
      }
    };

    // Draw initial frame synchronously so the reticle starts locked to the portal center
    renderFrame(engine.getMotionFrame());
    const unsubscribe = engine.subscribeMotion(renderFrame);

    return () => {
      unsubscribe();
      ro.disconnect();
      if (rigRef.current) {
        disposeRig(rigRef.current, scene);
        rigRef.current = null;
      }
      sceneRef.current = null;
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
    // Intentionally mount once; shape & palette updates handled cleanly below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine]);

  // 2. Rebuild corridor geometry cleanly when corridorShape switches
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    const current = rigRef.current;
    if (current && current.shape === corridorShape) return;

    if (current) {
      disposeRig(current, scene);
    }
    const tokens = getPaletteTokens(paletteRef.current, modeRef.current);
    const nextRig = createCorridorRig(corridorShape, tokens, modeRef.current === 'light');
    scene.add(nextRig.group);
    rigRef.current = nextRig;
  }, [corridorShape]);

  // 3. Update background, fog, wireframe colors & shader uniforms on palette/mode change
  useEffect(() => {
    const scene = sceneRef.current;
    const rig = rigRef.current;
    const tokens = getPaletteTokens(paletteId, mode);
    const isLight = mode === 'light';

    if (scene) {
      scene.background = new THREE.Color(tokens.bg);
      scene.fog = new THREE.FogExp2(tokens.bg, FOG_DENSITY);
    }
    if (rig) {
      applyPaletteToRig(rig, tokens, isLight);
    }
  }, [paletteId, mode, corridorShape]);

  return (
    <div
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        overflow: 'hidden',
        backgroundColor: initialTokens.bg,
      }}
    >
      {/* Full-bleed Three.js WebGL mount */}
      <div
        ref={mountRef}
        style={{
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
        }}
      />

      {/* Projected lightweight SVG overlay: 18 optical shutter slits + vanishing-point reticle */}
      <svg
        aria-hidden="true"
        style={{
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
          pointerEvents: 'none',
          display: 'block',
        }}
      >
        {/* 18 subtle horizontal optical shutter slit hairlines */}
        {Array.from({ length: SHUTTER_SLIT_COUNT }, (_, i) => {
          const yPct = `${(((i + 0.5) / SHUTTER_SLIT_COUNT) * 100).toFixed(4)}%`;
          return (
            <line
              key={i}
              x1="0%"
              x2="100%"
              y1={yPct}
              y2={yPct}
              stroke="var(--bg)"
              strokeWidth="1.2"
              opacity={mode === 'light' ? '0.025' : '0.04'}
            />
          );
        })}

        {/* Precision center focal reticle projected onto 3D portal center */}
        <g ref={reticleGroupRef} style={{ willChange: 'transform' }}>
          <circle
            ref={reticleCircleRef}
            cx="0"
            cy="0"
            r="22"
            fill="none"
            stroke="var(--ink)"
            strokeWidth="1"
            opacity="0.64"
          />
          <line
            ref={reticleTopRef}
            x1="0"
            y1="-8"
            x2="0"
            y2="-32"
            stroke="var(--ink)"
            strokeWidth="1"
            opacity="0.64"
          />
          <line
            ref={reticleBottomRef}
            x1="0"
            y1="8"
            x2="0"
            y2="32"
            stroke="var(--ink)"
            strokeWidth="1"
            opacity="0.64"
          />
          <line
            ref={reticleLeftRef}
            x1="-8"
            y1="0"
            x2="-32"
            y2="0"
            stroke="var(--ink)"
            strokeWidth="1"
            opacity="0.64"
          />
          <line
            ref={reticleRightRef}
            x1="8"
            y1="0"
            x2="32"
            y2="0"
            stroke="var(--ink)"
            strokeWidth="1"
            opacity="0.64"
          />
          <circle cx="0" cy="0" r="2.2" fill="var(--accent)" />
        </g>
      </svg>
    </div>
  );
}

export default Study05Corridor;
