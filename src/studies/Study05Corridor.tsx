import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import type { AudioEngine, MotionFrame } from '../audio/AudioEngine';
import {
  DampedSpring,
  FixedTimestepStepper,
  MomentumScalar,
  finiteClamp,
} from '../motion/SpringPrimitives';
import {
  getPaletteTokens,
  type ColorMode,
  type PaletteId,
  type PaletteModeTokens,
} from '../theme/palettes';
import {
  CorridorPath,
  PhraseBendScheduler,
  createCorridorSample,
  hashUint,
} from './corridorPath';
import type { CorridorShape } from './studies';

export interface Study05CorridorProps {
  engine: AudioEngine;
  paletteId: PaletteId;
  mode: ColorMode;
  reducedMotion: boolean;
  corridorShape: CorridorShape;
}

/* ==========================================================================
   Shared Architectural Constants (all elements loop seamlessly into void fog)
   ========================================================================== */
const TUNNEL_DEPTH = 64.0;
const RAIL_D_START = -2.0;
const RAIL_SPAN = TUNNEL_DEPTH - RAIL_D_START; // 66.0
const BAY_COUNT = 17;
const BAY_SPACING = 4.0; // 17 * 4 = 68 covering d in [-4, +64]
const RAIL_SEGMENTS = 56;
const FOG_DENSITY = 0.044; // exp(-(0.044*64)^2) = 0.00036 => 99.96% fogged into void
const VANISH_DEPTH = 62.0;
const CAMERA_FOV = 54;
const CAMERA_Z = 0.4;

const DASH_SIZE = 0.65;
const GAP_SIZE = 0.55;
const DASH_PERIOD = DASH_SIZE + GAP_SIZE; // 1.20

const PANEL_CYCLE = 84.0;
const PANEL_RECYCLE_MARGIN = 2.0;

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
const PHASE_HASH_SEED = 0x51a7c3;
const SCROLL_WRAP_LEN = Math.PI * 200;

interface Study05Telemetry {
  shape: CorridorShape;
  scrollDistance: number;
  speed: number;
  curvScale: number;
  bankRad: number;
  bayMinD: number;
  bayMaxD: number;
  panelMinD: number;
  panelMaxD: number;
  panelRecycleCount: number;
  spillRecycleCount: number;
  dashPhase: number;
  vanishX: number;
  vanishY: number;
  vanishZ: number;
  reticleX: number;
  reticleY: number;
  phraseBendCount: number;
  dropBendCount: number;
  calmIdle: number;
  reducedMotion: boolean;
  hasEndWall: false;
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
   Shader: Glowing Wall Slabs & Curved Arc Panels (world-traveling)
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
uniform float u_scrollS;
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
  // Texture stays attached to each traveling panel; subtle slow internal shimmer drifts calmly
  float flow = u_time * (0.09 + u_tension * 0.03) + u_phase * 1.4 + u_mid * 0.18 + sin(u_scrollS * 0.05) * 0.04;
  float diag = vUv.x * 0.62 + (1.0 - vUv.y) * 0.48;
  float wave = sin(diag * 3.4 + flow * 1.2) * 0.07;
  float gradT = clamp(diag + wave + u_buildMix * 0.04 - u_breakMix * 0.03, 0.0, 1.0);

  vec3 warmCol = samplePalette(gradT * 0.56, u_s0, u_s1, u_s2, u_s3);
  vec3 coolCol = samplePalette(0.46 + gradT * 0.54, u_s0, u_s1, u_s2, u_s3);
  vec3 col = mix(warmCol, coolCol, step(0.0, u_wallSide));

  // Subtle internal architectural light stratification
  float band = 0.5 + 0.5 * sin(vUv.y * 10.0 + u_phase * 0.8 + flow * (0.75 + u_tension * 0.3));
  float shimmer = band * (0.025 + u_air * 0.045 + u_buildMix * 0.02);

  // Governed luminous lift (calm, never clipping)
  float dropLift = u_dropMix * 0.06 + u_lumBoost * 0.08;
  float breakCalm = 1.0 - u_breakMix * 0.08;
  float gain = mix(
    (0.88 + u_energy * 0.16 + u_kick * 0.22 + u_onset * 0.14 + shimmer + dropLift) * breakCalm,
    (0.94 + u_energy * 0.05 + u_kick * 0.08 + u_onset * 0.04 + shimmer * 0.3 + dropLift * 0.35) * mix(1.0, 0.96, u_breakMix),
    u_isLight
  );
  col = col * gain;
  if (u_isLight < 0.5) {
    col += (1.0 - col) * (u_onset * 0.06 + u_kick * 0.04 + u_lumBoost * 0.04);
  }

  // Crisp frameless anti-aliased light-box edges
  float edgeX = smoothstep(0.0, 0.010, vUv.x) * smoothstep(1.0, 0.990, vUv.x);
  float edgeY = smoothstep(0.0, 0.012, vUv.y) * smoothstep(1.0, 0.988, vUv.y);
  float mask = edgeX * edgeY;

  float core = sin(vUv.x * 3.14159) * sin(vUv.y * 3.14159);
  col += (u_isLight > 0.5 ? -0.015 : 0.05) * core * (0.35 + u_kick * 0.40 + u_dropMix * 0.18);

  vec3 fogged = applyExp2Fog(clamp(col, 0.0, 1.0), u_fogColor, u_fogDensity, vViewZ);
  float fogFade = clamp(exp(-(u_fogDensity * vViewZ) * (u_fogDensity * vViewZ)), 0.0, 1.0);
  float alpha = mask * fogFade * mix(
    0.88 + u_kick * 0.06 + u_energy * 0.04 + u_lumBoost * 0.03 - u_breakMix * 0.04,
    0.92 + u_kick * 0.04 + u_lumBoost * 0.02 - u_breakMix * 0.02,
    u_isLight
  );

  gl_FragColor = vec4(fogged, clamp(alpha, 0.0, 1.0));
}
`;

/* ==========================================================================
   Shader: Paired Floor Light-Spill Reflections & Lower Barrel Bounce Ribbons
   ========================================================================== */
const SPILL_FRAG = /* glsl */ `
uniform vec3 u_s0;
uniform vec3 u_s1;
uniform vec3 u_s2;
uniform vec3 u_s3;
uniform vec3 u_fogColor;
uniform float u_fogDensity;
uniform float u_time;
uniform float u_scrollS;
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
  float across = mix(vUv.x, 1.0 - vUv.x, u_invertX);
  float lateralFade = pow(clamp(1.0 - across, 0.0, 1.0), 2.1);

  // Soft longitudinal ends matching the paired wall panel
  float longFade = smoothstep(0.0, 0.18, vUv.y) * smoothstep(1.0, 0.82, vUv.y);

  float flow = u_time * (0.10 + u_tension * 0.03) + u_phase * 1.7 + u_mid * 0.22 + sin(u_scrollS * 0.05) * 0.04;
  float t = clamp(vUv.y * 0.72 + across * 0.35 + sin(flow + vUv.y * 3.0) * 0.08, 0.0, 1.0);
  vec3 col = samplePalette(t, u_s0, u_s1, u_s2, u_s3);

  float structureLift = u_dropMix * 0.05 + u_lumBoost * 0.07 + u_buildMix * 0.025 - u_breakMix * 0.04;
  float strength = mix(
    0.26 + u_energy * 0.12 + u_kick * 0.18 + u_onset * 0.10 + structureLift,
    0.22 + u_energy * 0.07 + u_kick * 0.10 + u_onset * 0.05 + structureLift * 0.48,
    u_isLight
  );

  vec3 fogged = applyExp2Fog(col, u_fogColor, u_fogDensity, vViewZ);
  float fogFade = clamp(exp(-(u_fogDensity * vViewZ) * (u_fogDensity * vViewZ)), 0.0, 1.0);
  float alpha = lateralFade * longFade * fogFade * max(0.08, strength);
  gl_FragColor = vec4(fogged, clamp(alpha, 0.0, 0.65));
}
`;

/* ==========================================================================
   Shader: Edgeless Atmospheric Radial Void Glow at Vanishing Point
   (Replaces the hard rectangular/elliptical end wall completely)
   ========================================================================== */
const VOID_GLOW_FRAG = /* glsl */ `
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
  vec2 p = (vUv - 0.5) * 2.0;
  float r = length(p);
  // Pure edgeless Gaussian radial bloom dissolving completely before plane edge
  float falloff = exp(-r * r * 4.4) * smoothstep(1.0, 0.12, r);
  float core = exp(-r * r * 14.0);

  float gradT = clamp(0.35 + 0.35 * sin(u_time * (0.14 + u_tension * 0.06)) + (1.0 - r) * 0.25, 0.0, 1.0);
  vec3 outerCol = samplePalette(gradT, u_s0, u_s1, u_s2, u_s3);
  vec3 innerCol = samplePalette(clamp(gradT - 0.18, 0.0, 1.0), u_s0, u_s1, u_s2, u_s3);
  vec3 col = mix(outerCol, mix(innerCol, vec3(1.0), u_isLight > 0.5 ? 0.08 : 0.28), core);

  float lift = u_dropMix * 0.05 + u_lumBoost * 0.06 + u_buildMix * 0.025 - u_breakMix * 0.03;
  float darkAlpha = falloff * (0.16 + u_energy * 0.07 + u_kick * 0.055 + u_onset * 0.03 + lift);
  float lightAlpha = falloff * (0.10 + u_energy * 0.045 + u_kick * 0.035 + u_onset * 0.02 + lift * 0.5);
  float alpha = mix(clamp(darkAlpha, 0.0, 0.34), clamp(lightAlpha, 0.0, 0.22), u_isLight);

  gl_FragColor = vec4(clamp(col, 0.0, 1.0), alpha);
}
`;

/* ==========================================================================
   Shader: Translucent 3D Curved Cylindrical Interior Barrel Mesh
   (World-distance scrolling bands & bounce texture — dissolves into void fog)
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
uniform float u_scrollS;
uniform float u_tunnelDepth;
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

  // World-anchored longitudinal bands & bounce texture travel toward the camera at exact sNow speed
  float worldZ = u_scrollS + vUv.y * u_tunnelDepth;
  float longBand = 0.5 + 0.5 * sin(worldZ * 0.7853982); // 8-unit harmonic aligned to BAY_SPACING=4
  float fineGrain = 0.5 + 0.5 * sin(worldZ * 3.1415926 + vUv.x * 12.56637);
  float sideGlow = pow(abs(cos(vUv.x * 6.2831853)), 1.6);

  vec3 bounceCol = mix(
    u_s1,
    u_s2,
    clamp(0.5 + 0.5 * sin(vUv.x * 6.2831853 + worldZ * 0.065 + u_time * (0.15 + u_tension * 0.06)), 0.0, 1.0)
  );
  vec3 tint = mix(u_ink * 0.45, bounceCol, 0.58 + longBand * 0.24 + fineGrain * 0.08);

  float lift = u_dropMix * 0.025 + u_lumBoost * 0.035 + u_buildMix * 0.015 - u_breakMix * 0.015;
  float baseAlpha = mix(0.052, 0.030, u_isLight);
  float rimAlpha = fresnel * mix(0.11 + u_tension * 0.02, 0.065 + u_tension * 0.01, u_isLight);
  float texMod = (0.72 + longBand * 0.34 + fineGrain * 0.14);
  float bounceAlpha = sideGlow * 0.055 * texMod * (0.65 + u_energy * 0.35 + u_kick * 0.18 + lift * 2.0);

  // Smooth exponential fog fade into pure void (NO far-end brightening wall!)
  float f = u_fogDensity * vViewZ;
  float fogFade = clamp(exp(-(f * f)), 0.0, 1.0);
  float nearFade = smoothstep(0.0, 0.06, vUv.y);
  float alpha = (baseAlpha + rimAlpha + bounceAlpha * mix(1.0, 0.52, u_isLight)) * fogFade * nearFade;

  vec3 fogged = applyExp2Fog(tint, u_fogColor, u_fogDensity, vViewZ);
  gl_FragColor = vec4(fogged, clamp(alpha, 0.0, 0.28));
}
`;

/* ==========================================================================
   Procedural Geometry & World-Anchored Recycling Rig
   ========================================================================== */
interface PanelUnit {
  id: number;
  side: -1 | 1;
  sStart: number;
  length: number;
  recycleCount: number;
  phase: number;
  padFrac: number;
  angleStart: number;
  angleEnd: number;
  wallGeo: THREE.BufferGeometry;
  wallMat: THREE.ShaderMaterial;
  spillGeo: THREE.BufferGeometry;
  spillMat: THREE.ShaderMaterial;
  wallSegZ: number;
  wallSegV: number;
  spillSegZ: number;
  spillSegV: number;
  spillWidth: number;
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
  voidGlowMesh: THREE.Mesh;
  baysGeo: THREE.BufferGeometry;
  solidRailsGeo: THREE.BufferGeometry;
  dashedRails: DashedRailEntry[];
  panels: PanelUnit[];
  barrelGeo?: THREE.BufferGeometry;
  panelRecycleCount: number;
  spillRecycleCount: number;
  bayMinD: number;
  bayMaxD: number;
  panelMinD: number;
  panelMaxD: number;
  updateGeometry: (sNow: number, path: CorridorPath, bankRad: number) => void;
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
    u_scrollS: { value: 0 },
    u_tunnelDepth: { value: RAIL_SPAN },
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

const PANEL_DEFS: readonly {
  side: -1 | 1;
  sStart: number;
  length: number;
  padFrac: number;
  phase: number;
  angleStartDeg: number;
  angleEndDeg: number;
}[] = [
  { side: -1, sStart: 6, length: 13.5, padFrac: 0.16, phase: 0.0, angleStartDeg: 152, angleEndDeg: 208 },
  { side: -1, sStart: 34, length: 12.5, padFrac: 0.19, phase: 1.7, angleStartDeg: 158, angleEndDeg: 202 },
  { side: -1, sStart: 61, length: 14.0, padFrac: 0.17, phase: 3.4, angleStartDeg: 154, angleEndDeg: 206 },
  { side: 1, sStart: 18, length: 14.0, padFrac: 0.16, phase: 2.6, angleStartDeg: -28, angleEndDeg: 28 },
  { side: 1, sStart: 46, length: 12.0, padFrac: 0.19, phase: 4.3, angleStartDeg: -22, angleEndDeg: 22 },
  { side: 1, sStart: 72, length: 13.5, padFrac: 0.17, phase: 5.9, angleStartDeg: -26, angleEndDeg: 26 },
];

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
      dashSize: DASH_SIZE,
      gapSize: GAP_SIZE,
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

  // Single edgeless radial vanishing-point atmospheric void glow (NO end wall!)
  const glowUniforms = createColorUniforms(tokens);
  glowUniforms.u_isLight.value = isLight ? 1 : 0;
  const glowMat = trackShader(
    new THREE.ShaderMaterial({
      vertexShader: PANEL_VERT,
      fragmentShader: VOID_GLOW_FRAG,
      uniforms: glowUniforms,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      fog: false,
    })
  );
  const voidGlowGeo = trackGeo(new THREE.PlaneGeometry(28, 28));
  const voidGlowMesh = new THREE.Mesh(voidGlowGeo, glowMat);
  voidGlowMesh.renderOrder = 1;
  voidGlowMesh.frustumCulled = false;
  group.add(voidGlowMesh);

  const panels: PanelUnit[] = [];
  const dashedRails: DashedRailEntry[] = [];
  const smp = createCorridorSample();

  const rigState = {
    panelRecycleCount: 0,
    spillRecycleCount: 0,
    bayMinD: 0,
    bayMaxD: TUNNEL_DEPTH,
    panelMinD: 0,
    panelMaxD: TUNNEL_DEPTH,
  };

  const recyclePanelsIfNeeded = (sNow: number) => {
    let pMin = Infinity;
    let pMax = -Infinity;
    for (let i = 0; i < panels.length; i++) {
      const pu = panels[i];
      if (pu.sStart + pu.length < sNow - PANEL_RECYCLE_MARGIN) {
        pu.sStart += PANEL_CYCLE;
        pu.recycleCount++;
        pu.phase = hashUint(pu.id * 97 + pu.recycleCount, PHASE_HASH_SEED) * Math.PI * 2;
        pu.wallMat.uniforms.u_phase.value = pu.phase;
        pu.spillMat.uniforms.u_phase.value = pu.phase;
        rigState.panelRecycleCount++;
        rigState.spillRecycleCount++;
      }
      const dStart = pu.sStart - sNow;
      const dEnd = dStart + pu.length;
      if (dStart < pMin) pMin = dStart;
      if (dEnd > pMax) pMax = dEnd;
    }
    rigState.panelMinD = pMin;
    rigState.panelMaxD = pMax;
  };

  if (shape === 'cube') {
    /* ------------------------------------------------------------------------
       Mode A: Rectangular Endless Corridor
       ------------------------------------------------------------------------ */
    const baysGeo = trackGeo(new THREE.BufferGeometry());
    baysGeo.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array(BAY_COUNT * 8 * 3), 3)
    );
    const baysLines = new THREE.LineSegments(baysGeo, primaryLineMat);
    baysLines.frustumCulled = false;
    baysLines.renderOrder = 5;
    group.add(baysLines);

    const solidRailsGeo = trackGeo(new THREE.BufferGeometry());
    solidRailsGeo.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array(4 * RAIL_SEGMENTS * 2 * 3), 3)
    );
    const solidRailsLines = new THREE.LineSegments(solidRailsGeo, primaryLineMat);
    solidRailsLines.frustumCulled = false;
    solidRailsLines.renderOrder = 5;
    group.add(solidRailsLines);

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

    const spillWidth = CUBE_W * 0.28;
    for (let i = 0; i < PANEL_DEFS.length; i++) {
      const def = PANEL_DEFS[i];
      const wallGeo = trackGeo(buildIndexedGrid(14, 1));
      const wallMat = makePanelMat(def.phase, def.side);
      const wallMesh = new THREE.Mesh(wallGeo, wallMat);
      wallMesh.frustumCulled = false;
      wallMesh.renderOrder = 4;
      group.add(wallMesh);

      const spillGeo = trackGeo(buildFloorGrid(14, 4));
      const spillMat = makeSpillMat(def.phase, def.side === -1 ? 0.0 : 1.0);
      const spillMesh = new THREE.Mesh(spillGeo, spillMat);
      spillMesh.frustumCulled = false;
      spillMesh.renderOrder = 3;
      group.add(spillMesh);

      panels.push({
        id: i,
        side: def.side,
        sStart: def.sStart,
        length: def.length,
        recycleCount: 0,
        phase: def.phase,
        padFrac: def.padFrac,
        angleStart: def.angleStartDeg * DEG2RAD,
        angleEnd: def.angleEndDeg * DEG2RAD,
        wallGeo,
        wallMat,
        spillGeo,
        spillMat,
        wallSegZ: 14,
        wallSegV: 1,
        spillSegZ: 14,
        spillSegV: 4,
        spillWidth,
      });
    }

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

    const updateGeometry = (sNow: number, path: CorridorPath, bankRad: number) => {
      // 1. World-anchored rectangular bay frames moving toward camera at sNow
      const baseBay = Math.floor(sNow / BAY_SPACING);
      const bayAttr = baysGeo.getAttribute('position') as THREE.BufferAttribute;
      const bp = bayAttr.array as Float32Array;
      let ptr = 0;
      let bMin = Infinity;
      let bMax = -Infinity;

      for (let i = 0; i < BAY_COUNT; i++) {
        const sBay = (baseBay + i) * BAY_SPACING;
        const d = sBay - sNow;
        if (d < bMin) bMin = d;
        if (d > bMax) bMax = d;
        path.sampleFrame(d, smp);

        const rxw = smp.rx * CUBE_HW;
        const ryw = smp.ry * CUBE_HW;
        const rzw = smp.rz * CUBE_HW;
        const uxh = smp.ux * CUBE_HH;
        const uyh = smp.uy * CUBE_HH;
        const uzh = smp.uz * CUBE_HH;

        // 4 corners: TL, TR, BR, BL
        const tlx = smp.px - rxw + uxh, tly = smp.py - ryw + uyh, tlz = smp.pz - rzw + uzh;
        const trx = smp.px + rxw + uxh, try_ = smp.py + ryw + uyh, trz = smp.pz + rzw + uzh;
        const brx = smp.px + rxw - uxh, bry = smp.py + ryw - uyh, brz = smp.pz + rzw - uzh;
        const blx = smp.px - rxw - uxh, bly = smp.py - ryw - uyh, blz = smp.pz - rzw - uzh;

        // Top
        bp[ptr++] = tlx; bp[ptr++] = tly; bp[ptr++] = tlz;
        bp[ptr++] = trx; bp[ptr++] = try_; bp[ptr++] = trz;
        // Right
        bp[ptr++] = trx; bp[ptr++] = try_; bp[ptr++] = trz;
        bp[ptr++] = brx; bp[ptr++] = bry; bp[ptr++] = brz;
        // Bottom
        bp[ptr++] = brx; bp[ptr++] = bry; bp[ptr++] = brz;
        bp[ptr++] = blx; bp[ptr++] = bly; bp[ptr++] = blz;
        // Left
        bp[ptr++] = blx; bp[ptr++] = bly; bp[ptr++] = blz;
        bp[ptr++] = tlx; bp[ptr++] = tly; bp[ptr++] = tlz;
      }
      bayAttr.needsUpdate = true;
      rigState.bayMinD = bMin;
      rigState.bayMaxD = bMax;

      // 2. Solid corner rails curving smoothly along spine
      const solidAttr = solidRailsGeo.getAttribute('position') as THREE.BufferAttribute;
      const sp = solidAttr.array as Float32Array;
      ptr = 0;
      for (let c = 0; c < 4; c++) {
        const ox = corners[c][0];
        const oy = corners[c][1];
        for (let s = 0; s < RAIL_SEGMENTS; s++) {
          const d0 = RAIL_D_START + (s / RAIL_SEGMENTS) * RAIL_SPAN;
          path.sampleFrame(d0, smp);
          sp[ptr++] = smp.px + smp.rx * ox + smp.ux * oy;
          sp[ptr++] = smp.py + smp.ry * ox + smp.uy * oy;
          sp[ptr++] = smp.pz + smp.rz * ox + smp.uz * oy;

          const d1 = RAIL_D_START + ((s + 1) / RAIL_SEGMENTS) * RAIL_SPAN;
          path.sampleFrame(d1, smp);
          sp[ptr++] = smp.px + smp.rx * ox + smp.ux * oy;
          sp[ptr++] = smp.py + smp.ry * ox + smp.uy * oy;
          sp[ptr++] = smp.pz + smp.rz * ox + smp.uz * oy;
        }
      }
      solidAttr.needsUpdate = true;

      // 3. Dashed mid-axis rails locked to world distance sNow
      const dashPhase = ((sNow % DASH_PERIOD) + DASH_PERIOD) % DASH_PERIOD;
      for (let i = 0; i < dashedRails.length; i++) {
        const dr = dashedRails[i];
        const ox = midAxes[dr.idx][0];
        const oy = midAxes[dr.idx][1];
        const p = dr.posAttr.array as Float32Array;
        const dist = dr.distAttr.array as Float32Array;
        let dp = 0;
        let cumDist = dashPhase;
        let prevX = 0;
        let prevY = 0;
        let prevZ = 0;
        for (let s = 0; s <= RAIL_SEGMENTS; s++) {
          const d = RAIL_D_START + (s / RAIL_SEGMENTS) * RAIL_SPAN;
          path.sampleFrame(d, smp);
          const x = smp.px + smp.rx * ox + smp.ux * oy;
          const y = smp.py + smp.ry * ox + smp.uy * oy;
          const z = smp.pz + smp.rz * ox + smp.uz * oy;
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

      // 4. Recycling wall panels & paired floor spills (locked 1-to-1)
      recyclePanelsIfNeeded(sNow);
      const yFloor = -CUBE_HH + 0.015;
      const wallInset = 0.04;
      for (let i = 0; i < panels.length; i++) {
        const pu = panels[i];
        const dBase = pu.sStart - sNow;

        // Wall slab
        const wAttr = pu.wallGeo.getAttribute('position') as THREE.BufferAttribute;
        const wp = wAttr.array as Float32Array;
        let wPtr = 0;
        const pad = CUBE_H * pu.padFrac;
        const yBot = -CUBE_HH + pad;
        const yTop = CUBE_HH - pad;
        const ox = pu.side * (CUBE_HW - 0.045);
        for (let iz = 0; iz <= pu.wallSegZ; iz++) {
          const d = dBase + (iz / pu.wallSegZ) * pu.length;
          path.sampleFrame(d, smp);
          const bx = smp.px + smp.rx * ox;
          const by = smp.py + smp.ry * ox;
          const bz = smp.pz + smp.rz * ox;
          wp[wPtr++] = bx + smp.ux * yBot;
          wp[wPtr++] = by + smp.uy * yBot;
          wp[wPtr++] = bz + smp.uz * yBot;
          wp[wPtr++] = bx + smp.ux * yTop;
          wp[wPtr++] = by + smp.uy * yTop;
          wp[wPtr++] = bz + smp.uz * yTop;
        }
        wAttr.needsUpdate = true;

        // Paired floor spill
        const sAttr = pu.spillGeo.getAttribute('position') as THREE.BufferAttribute;
        const spArr = sAttr.array as Float32Array;
        let sPtr = 0;
        const w = pu.spillWidth;
        const xLocalStart = pu.side === -1 ? -CUBE_HW + wallInset : CUBE_HW - wallInset - w;
        for (let iz = 0; iz <= pu.spillSegZ; iz++) {
          const d = dBase + (iz / pu.spillSegZ) * pu.length;
          path.sampleFrame(d, smp);
          const fyX = smp.px + smp.ux * yFloor;
          const fyY = smp.py + smp.uy * yFloor;
          const fyZ = smp.pz + smp.uz * yFloor;
          for (let ix = 0; ix <= pu.spillSegV; ix++) {
            const lx = xLocalStart + w * (ix / pu.spillSegV);
            spArr[sPtr++] = fyX + smp.rx * lx;
            spArr[sPtr++] = fyY + smp.ry * lx;
            spArr[sPtr++] = fyZ + smp.rz * lx;
          }
        }
        sAttr.needsUpdate = true;
      }

      // 5. Edgeless atmospheric radial glow positioned at vanishing point
      path.sampleFrame(VANISH_DEPTH, smp);
      voidGlowMesh.position.set(smp.px, smp.py, smp.pz);
      voidGlowMesh.rotation.set(0, 0, bankRad);
    };

    const initPath = new CorridorPath();
    updateGeometry(0, initPath, 0);

    return {
      shape,
      group,
      disposables: { geometries, materials },
      primaryLineMat,
      dashedLineMat,
      shaderMaterials,
      voidGlowMesh,
      baysGeo,
      solidRailsGeo,
      dashedRails,
      panels,
      get panelRecycleCount() {
        return rigState.panelRecycleCount;
      },
      get spillRecycleCount() {
        return rigState.spillRecycleCount;
      },
      get bayMinD() {
        return rigState.bayMinD;
      },
      get bayMaxD() {
        return rigState.bayMaxD;
      },
      get panelMinD() {
        return rigState.panelMinD;
      },
      get panelMaxD() {
        return rigState.panelMaxD;
      },
      updateGeometry,
    };
  }

  /* --------------------------------------------------------------------------
     Mode B: Elliptical 3D Cylindrical Endless Bore
     -------------------------------------------------------------------------- */
  const baysGeo = trackGeo(new THREE.BufferGeometry());
  baysGeo.setAttribute(
    'position',
    new THREE.BufferAttribute(new Float32Array(BAY_COUNT * CYL_RING_SEGMENTS * 2 * 3), 3)
  );
  const baysLines = new THREE.LineSegments(baysGeo, primaryLineMat);
  baysLines.frustumCulled = false;
  baysLines.renderOrder = 5;
  group.add(baysLines);

  const solidRailsGeo = trackGeo(new THREE.BufferGeometry());
  solidRailsGeo.setAttribute(
    'position',
    new THREE.BufferAttribute(new Float32Array(8 * RAIL_SEGMENTS * 2 * 3), 3)
  );
  const solidRailsLines = new THREE.LineSegments(solidRailsGeo, primaryLineMat);
  solidRailsLines.frustumCulled = false;
  solidRailsLines.renderOrder = 5;
  group.add(solidRailsLines);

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

  // Translucent 3D curved interior barrel mesh (48 radial × 36 longitudinal)
  const BARREL_RAD_SEGS = 48;
  const BARREL_Z_SEGS = 36;
  const barrelGeo = trackGeo(buildIndexedGrid(BARREL_RAD_SEGS, BARREL_Z_SEGS));
  const barrelNormals = new Float32Array((BARREL_RAD_SEGS + 1) * (BARREL_Z_SEGS + 1) * 3);
  barrelGeo.setAttribute('normal', new THREE.BufferAttribute(barrelNormals, 3));

  // Precompute local unit inward elliptical normals & cross-section offsets once
  const barrelCos = new Float32Array(BARREL_RAD_SEGS + 1);
  const barrelSin = new Float32Array(BARREL_RAD_SEGS + 1);
  const barrelLnx = new Float32Array(BARREL_RAD_SEGS + 1);
  const barrelLny = new Float32Array(BARREL_RAD_SEGS + 1);
  for (let ir = 0; ir <= BARREL_RAD_SEGS; ir++) {
    const angle = (ir / BARREL_RAD_SEGS) * Math.PI * 2;
    const ca = Math.cos(angle);
    const sa = Math.sin(angle);
    barrelCos[ir] = ca * CYL_RX;
    barrelSin[ir] = -sa * CYL_RY;
    const rnx = -ca / CYL_RX;
    const rny = sa / CYL_RY;
    const invLen = 1 / Math.sqrt(rnx * rnx + rny * rny);
    barrelLnx[ir] = rnx * invLen;
    barrelLny[ir] = rny * invLen;
  }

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

  // Precompute elliptical ring trig once
  const ringOx = new Float32Array(CYL_RING_SEGMENTS);
  const ringOy = new Float32Array(CYL_RING_SEGMENTS);
  for (let s = 0; s < CYL_RING_SEGMENTS; s++) {
    const a = (s / CYL_RING_SEGMENTS) * Math.PI * 2;
    ringOx[s] = Math.cos(a) * CYL_RX;
    ringOy[s] = -Math.sin(a) * CYL_RY;
  }

  // 6 recycling curved arc wall panels paired 1-to-1 with 6 lower-barrel floor bounce ribbons
  for (let i = 0; i < PANEL_DEFS.length; i++) {
    const def = PANEL_DEFS[i];
    const wallGeo = trackGeo(buildIndexedGrid(14, 8));
    const wallMat = makePanelMat(def.phase, def.side);
    const wallMesh = new THREE.Mesh(wallGeo, wallMat);
    wallMesh.frustumCulled = false;
    wallMesh.renderOrder = 4;
    group.add(wallMesh);

    const spillGeo = trackGeo(buildFloorGrid(14, 8));
    const spillMat = makeSpillMat(def.phase, def.side === -1 ? 0.0 : 1.0);
    const spillMesh = new THREE.Mesh(spillGeo, spillMat);
    spillMesh.frustumCulled = false;
    spillMesh.renderOrder = 3;
    group.add(spillMesh);

    panels.push({
      id: i,
      side: def.side,
      sStart: def.sStart,
      length: def.length,
      recycleCount: 0,
      phase: def.phase,
      padFrac: def.padFrac,
      angleStart: def.angleStartDeg * DEG2RAD,
      angleEnd: def.angleEndDeg * DEG2RAD,
      wallGeo,
      wallMat,
      spillGeo,
      spillMat,
      wallSegZ: 14,
      wallSegV: 8,
      spillSegZ: 14,
      spillSegV: 8,
      spillWidth: 0,
    });
  }

  const bounceStartRad = 118 * DEG2RAD;
  const bounceEndRad = 62 * DEG2RAD;

  const updateGeometry = (sNow: number, path: CorridorPath, bankRad: number) => {
    // 1. World-anchored elliptical rib rings
    const baseBay = Math.floor(sNow / BAY_SPACING);
    const bayAttr = baysGeo.getAttribute('position') as THREE.BufferAttribute;
    const bp = bayAttr.array as Float32Array;
    let ptr = 0;
    let bMin = Infinity;
    let bMax = -Infinity;

    for (let i = 0; i < BAY_COUNT; i++) {
      const sBay = (baseBay + i) * BAY_SPACING;
      const d = sBay - sNow;
      if (d < bMin) bMin = d;
      if (d > bMax) bMax = d;
      path.sampleFrame(d, smp);

      for (let s = 0; s < CYL_RING_SEGMENTS; s++) {
        const sNext = (s + 1) % CYL_RING_SEGMENTS;
        const ox0 = ringOx[s];
        const oy0 = ringOy[s];
        const ox1 = ringOx[sNext];
        const oy1 = ringOy[sNext];
        bp[ptr++] = smp.px + smp.rx * ox0 + smp.ux * oy0;
        bp[ptr++] = smp.py + smp.ry * ox0 + smp.uy * oy0;
        bp[ptr++] = smp.pz + smp.rz * ox0 + smp.uz * oy0;
        bp[ptr++] = smp.px + smp.rx * ox1 + smp.ux * oy1;
        bp[ptr++] = smp.py + smp.ry * ox1 + smp.uy * oy1;
        bp[ptr++] = smp.pz + smp.rz * ox1 + smp.uz * oy1;
      }
    }
    bayAttr.needsUpdate = true;
    rigState.bayMinD = bMin;
    rigState.bayMaxD = bMax;

    // 2. 8 primary solid generator rails
    const solidAttr = solidRailsGeo.getAttribute('position') as THREE.BufferAttribute;
    const sp = solidAttr.array as Float32Array;
    ptr = 0;
    for (let g = 0; g < 8; g++) {
      const angle = ((g * 2) / CYL_GEN_COUNT) * Math.PI * 2;
      const ox = Math.cos(angle) * CYL_RX;
      const oy = -Math.sin(angle) * CYL_RY;
      for (let s = 0; s < RAIL_SEGMENTS; s++) {
        const d0 = RAIL_D_START + (s / RAIL_SEGMENTS) * RAIL_SPAN;
        path.sampleFrame(d0, smp);
        sp[ptr++] = smp.px + smp.rx * ox + smp.ux * oy;
        sp[ptr++] = smp.py + smp.ry * ox + smp.uy * oy;
        sp[ptr++] = smp.pz + smp.rz * ox + smp.uz * oy;

        const d1 = RAIL_D_START + ((s + 1) / RAIL_SEGMENTS) * RAIL_SPAN;
        path.sampleFrame(d1, smp);
        sp[ptr++] = smp.px + smp.rx * ox + smp.ux * oy;
        sp[ptr++] = smp.py + smp.ry * ox + smp.uy * oy;
        sp[ptr++] = smp.pz + smp.rz * ox + smp.uz * oy;
      }
    }
    solidAttr.needsUpdate = true;

    // 3. 8 secondary dashed generator rails locked to sNow
    const dashPhase = ((sNow % DASH_PERIOD) + DASH_PERIOD) % DASH_PERIOD;
    for (let i = 0; i < dashedRails.length; i++) {
      const dr = dashedRails[i];
      const angle = (dr.idx / CYL_GEN_COUNT) * Math.PI * 2;
      const ox = Math.cos(angle) * CYL_RX;
      const oy = -Math.sin(angle) * CYL_RY;
      const p = dr.posAttr.array as Float32Array;
      const dist = dr.distAttr.array as Float32Array;
      let dp = 0;
      let cumDist = dashPhase;
      let prevX = 0;
      let prevY = 0;
      let prevZ = 0;
      for (let s = 0; s <= RAIL_SEGMENTS; s++) {
        const d = RAIL_D_START + (s / RAIL_SEGMENTS) * RAIL_SPAN;
        path.sampleFrame(d, smp);
        const x = smp.px + smp.rx * ox + smp.ux * oy;
        const y = smp.py + smp.ry * ox + smp.uy * oy;
        const z = smp.pz + smp.rz * ox + smp.uz * oy;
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

    // 4. Translucent curved interior barrel mesh (positions + rotated analytical normals)
    const barrelPosAttr = barrelGeo.getAttribute('position') as THREE.BufferAttribute;
    const barrelNrmAttr = barrelGeo.getAttribute('normal') as THREE.BufferAttribute;
    const brp = barrelPosAttr.array as Float32Array;
    const brn = barrelNrmAttr.array as Float32Array;
    const stride = BARREL_Z_SEGS + 1;

    for (let iz = 0; iz <= BARREL_Z_SEGS; iz++) {
      const d = RAIL_D_START + (iz / BARREL_Z_SEGS) * RAIL_SPAN;
      path.sampleFrame(d, smp);
      for (let ir = 0; ir <= BARREL_RAD_SEGS; ir++) {
        const vIdx = (ir * stride + iz) * 3;
        const ox = barrelCos[ir];
        const oy = barrelSin[ir];
        brp[vIdx] = smp.px + smp.rx * ox + smp.ux * oy;
        brp[vIdx + 1] = smp.py + smp.ry * ox + smp.uy * oy;
        brp[vIdx + 2] = smp.pz + smp.rz * ox + smp.uz * oy;

        const lnx = barrelLnx[ir];
        const lny = barrelLny[ir];
        brn[vIdx] = smp.rx * lnx + smp.ux * lny;
        brn[vIdx + 1] = smp.ry * lnx + smp.uy * lny;
        brn[vIdx + 2] = smp.rz * lnx + smp.uz * lny;
      }
    }
    barrelPosAttr.needsUpdate = true;
    barrelNrmAttr.needsUpdate = true;

    // 5. Recycling curved arc wall panels & paired lower-barrel bounce ribbons
    recyclePanelsIfNeeded(sNow);
    const rxW = CYL_RX * 0.985;
    const ryW = CYL_RY * 0.985;
    const rxS = CYL_RX * 0.988;
    const ryS = CYL_RY * 0.988;

    for (let i = 0; i < panels.length; i++) {
      const pu = panels[i];
      const dBase = pu.sStart - sNow;

      // Wall arc panel
      const wAttr = pu.wallGeo.getAttribute('position') as THREE.BufferAttribute;
      const wp = wAttr.array as Float32Array;
      let wPtr = 0;
      const a0 = pu.angleStart;
      const a1 = pu.angleEnd;
      for (let iz = 0; iz <= pu.wallSegZ; iz++) {
        const d = dBase + (iz / pu.wallSegZ) * pu.length;
        path.sampleFrame(d, smp);
        for (let iv = 0; iv <= pu.wallSegV; iv++) {
          const a = a0 + (a1 - a0) * (iv / pu.wallSegV);
          const ox = Math.cos(a) * rxW;
          const oy = -Math.sin(a) * ryW;
          wp[wPtr++] = smp.px + smp.rx * ox + smp.ux * oy;
          wp[wPtr++] = smp.py + smp.ry * ox + smp.uy * oy;
          wp[wPtr++] = smp.pz + smp.rz * ox + smp.uz * oy;
        }
      }
      wAttr.needsUpdate = true;

      // Paired lower-barrel bounce ribbon
      const sAttr = pu.spillGeo.getAttribute('position') as THREE.BufferAttribute;
      const spArr = sAttr.array as Float32Array;
      let sPtr = 0;
      for (let iz = 0; iz <= pu.spillSegZ; iz++) {
        const d = dBase + (iz / pu.spillSegZ) * pu.length;
        path.sampleFrame(d, smp);
        for (let iv = 0; iv <= pu.spillSegV; iv++) {
          const a = bounceStartRad + (bounceEndRad - bounceStartRad) * (iv / pu.spillSegV);
          const ox = Math.cos(a) * rxS;
          const oy = -Math.sin(a) * ryS;
          spArr[sPtr++] = smp.px + smp.rx * ox + smp.ux * oy;
          spArr[sPtr++] = smp.py + smp.ry * ox + smp.uy * oy;
          spArr[sPtr++] = smp.pz + smp.rz * ox + smp.uz * oy;
        }
      }
      sAttr.needsUpdate = true;
    }

    // 6. Edgeless atmospheric radial glow positioned at vanishing point
    path.sampleFrame(VANISH_DEPTH, smp);
    voidGlowMesh.position.set(smp.px, smp.py, smp.pz);
    voidGlowMesh.rotation.set(0, 0, bankRad);
  };

  const initPath = new CorridorPath();
  updateGeometry(0, initPath, 0);

  return {
    shape,
    group,
    disposables: { geometries, materials },
    primaryLineMat,
    dashedLineMat,
    shaderMaterials,
    voidGlowMesh,
    baysGeo,
    solidRailsGeo,
    dashedRails,
    panels,
    barrelGeo,
    get panelRecycleCount() {
      return rigState.panelRecycleCount;
    },
    get spillRecycleCount() {
      return rigState.spillRecycleCount;
    },
    get bayMinD() {
      return rigState.bayMinD;
    },
    get bayMaxD() {
      return rigState.bayMaxD;
    },
    get panelMinD() {
      return rigState.panelMinD;
    },
    get panelMaxD() {
      return rigState.panelMaxD;
    },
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

  // 1. Initialize WebGLRenderer, Scene, Camera, Living Path & Audio rAF Loop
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

    const camera = new THREE.PerspectiveCamera(CAMERA_FOV, 1, 0.1, 140);
    camera.position.set(0, 0, CAMERA_Z);
    camera.rotation.set(0, 0, 0);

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

    // Living 3D path, phrase bend scheduler, and fixed-timestep springs (zero allocs)
    const path = new CorridorPath();
    const phraseScheduler = new PhraseBendScheduler();
    const stepper = new FixedTimestepStepper(1 / 60, 4);
    const scrollMomentum = new MomentumScalar(0, 1.8, 12.0);
    const curvScaleSpring = new DampedSpring(1.0, 4.8, 4.5, 0.08, 1.8);
    const bankSpring = new DampedSpring(0, 6.0, 5.2, -0.14, 0.14);
    const camZSpring = new DampedSpring(CAMERA_Z, 10, 6.8, -0.35, 1.1);
    const reticleSpring = new DampedSpring(22, 22, 9.0, 18, 42);

    let shaderTime = 0;
    let prevTs = 0;
    let prevDriftTime = -1;
    let activeFrame: Readonly<MotionFrame> | null = null;
    let activeRm = false;
    const vanishCenter = new THREE.Vector3();
    const vanishSample = createCorridorSample();

    const win = window as unknown as { __SONIC_STUDY05__?: Study05Telemetry };
    const telemetry: Study05Telemetry = {
      shape: corridorShape,
      scrollDistance: 0,
      speed: 0,
      curvScale: 1.0,
      bankRad: 0,
      bayMinD: 0,
      bayMaxD: TUNNEL_DEPTH,
      panelMinD: 0,
      panelMaxD: TUNNEL_DEPTH,
      panelRecycleCount: 0,
      spillRecycleCount: 0,
      dashPhase: 0,
      vanishX: 0,
      vanishY: 0,
      vanishZ: -VANISH_DEPTH,
      reticleX: width * 0.5,
      reticleY: height * 0.5,
      phraseBendCount: 0,
      dropBendCount: 0,
      calmIdle: 0,
      reducedMotion: false,
      hasEndWall: false,
    };
    win.__SONIC_STUDY05__ = telemetry;

    const stepSimulation = (dtSec: number) => {
      const frame = activeFrame;
      if (!frame) return;

      scrollMomentum.snapshotPrev();
      curvScaleSpring.snapshotPrev();
      bankSpring.snapshotPrev();
      camZSpring.snapshotPrev();
      reticleSpring.snapshotPrev();

      if (activeRm) {
        // Reduced motion: slow calm endless drift, nearly straight path, zero banking
        scrollMomentum.step(1.05, dtSec, 2.2);
        curvScaleSpring.step(0.12, dtSec);
        bankSpring.step(0, dtSec);
        camZSpring.step(CAMERA_Z, dtSec);
        reticleSpring.step(22, dtSec);
        path.pruneExpired(scrollMomentum.value);
        return;
      }

      // 1. Forward speed — one shared speed driving rings, rails, dashes, panels, spills & texture
      const isSilent = !frame.playing || frame.calmIdle > 0.5;
      let targetSpeed: number;
      if (isSilent) {
        targetSpeed = 1.55;
      } else {
        const grooveSpeed =
          (frame.bpm / 125) * 4.4 * (0.82 + frame.energy * 0.28) + 0.45 * frame.kickPulse;
        targetSpeed = 1.55 * frame.calmIdle + grooveSpeed * (1 - frame.calmIdle);
        // Breakdown eases smoothly toward wide slow glide (~1.75 u/s)
        targetSpeed = targetSpeed * (1 - frame.breakdownMix) + 1.75 * frame.breakdownMix;
        // Build accelerates steadily; Drop adds smooth momentum surge
        targetSpeed += frame.buildMix * (0.9 + frame.sceneTension * 1.1);
        targetSpeed += frame.dropMix * 1.9;
      }
      if (targetSpeed < 1.35) targetSpeed = 1.35;
      scrollMomentum.step(targetSpeed, dtSec, 2.2);

      // 2. Curvature scale — breakdowns slow & wide, builds tighten, drops sweep, silence drifts gently
      let targetCurv = isSilent
        ? 0.78
        : (1.0 + frame.energy * 0.14) * (1 - frame.calmIdle) + 0.78 * frame.calmIdle;
      targetCurv = targetCurv * (1 - frame.breakdownMix) + 0.68 * frame.breakdownMix;
      targetCurv += frame.buildMix * (0.24 + frame.sceneTension * 0.18);
      targetCurv += frame.dropMix * 0.28;
      curvScaleSpring.step(targetCurv, dtSec);

      // 3. Phrase & drop bends attached to distance travelled
      phraseScheduler.update(dtSec, frame, scrollMomentum.value, path);
      path.pruneExpired(scrollMomentum.value);

      // 4. Gentle camera banking tied to curvature at camera position (never snaps)
      const targetBank = finiteClamp(
        -path.cameraCurvatureX * scrollMomentum.velocity * 2.1,
        -0.13,
        0.13,
        0
      );
      bankSpring.step(targetBank, dtSec);

      // 5. Subtle camera depth breathing
      const targetCamZ =
        CAMERA_Z +
        frame.breakdownMix * 0.35 -
        frame.buildMix * 0.18 -
        frame.dropMix * 0.3 -
        frame.cameraZoom * 0.05;
      camZSpring.step(targetCamZ, dtSec);

      // 6. Calm reticle breath
      const targetReticle =
        22 +
        frame.kickPulse * 7.5 +
        frame.beatPulse * 2.2 +
        frame.dropMix * 6.0 +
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

      const driftDt =
        prevDriftTime >= 0 ? Math.max(0, Math.min(0.05, frame.driftTime - prevDriftTime)) : 0;
      prevDriftTime = frame.driftTime;
      shaderTime += rm
        ? driftDt * 0.35
        : driftDt * (1.0 + frame.buildMix * 0.45 + frame.sceneTension * 0.35 + frame.dropMix * 0.3);

      const alpha = stepper.advance(rawDt, stepSimulation);
      const scrollZ = scrollMomentum.interpolated(alpha);
      const curvScale = curvScaleSpring.interpolated(alpha);
      const bankRad = rm ? 0 : bankSpring.interpolated(alpha);
      const camZ = rm ? CAMERA_Z : camZSpring.interpolated(alpha);

      // Rebuild living 3D path lookup table once per rendered frame at exact interpolated state
      path.rebuild(scrollZ, curvScale);

      camera.position.set(0, 0, camZ);
      camera.rotation.set(0, 0, bankRad);
      camera.updateMatrixWorld();

      rig.updateGeometry(scrollZ, path, bankRad);

      // Push MotionFrame uniforms directly to GPU shaders
      const sm = rig.shaderMaterials;
      const wrappedScroll = ((scrollZ % SCROLL_WRAP_LEN) + SCROLL_WRAP_LEN) % SCROLL_WRAP_LEN;
      const softOnset = rm ? frame.beatPulse * 0.2 : frame.beatPulse * 0.5;
      for (let i = 0; i < sm.length; i++) {
        const u = sm[i].uniforms;
        if (u.u_time) u.u_time.value = shaderTime;
        if (u.u_scrollS) u.u_scrollS.value = wrappedScroll;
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

      // Project EXACT 3D vanishing point into 2D screen pixels for reticle
      path.sampleFrame(VANISH_DEPTH, vanishSample);
      vanishCenter.set(vanishSample.px, vanishSample.py, vanishSample.pz);
      vanishCenter.project(camera);
      const sx = (vanishCenter.x * 0.5 + 0.5) * width;
      const sy = (-vanishCenter.y * 0.5 + 0.5) * height;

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

      // Mutate pre-allocated telemetry struct in place
      telemetry.shape = rig.shape;
      telemetry.scrollDistance = scrollZ;
      telemetry.speed = scrollMomentum.velocity;
      telemetry.curvScale = curvScale;
      telemetry.bankRad = bankRad;
      telemetry.bayMinD = rig.bayMinD;
      telemetry.bayMaxD = rig.bayMaxD;
      telemetry.panelMinD = rig.panelMinD;
      telemetry.panelMaxD = rig.panelMaxD;
      telemetry.panelRecycleCount = rig.panelRecycleCount;
      telemetry.spillRecycleCount = rig.spillRecycleCount;
      telemetry.dashPhase = ((scrollZ % DASH_PERIOD) + DASH_PERIOD) % DASH_PERIOD;
      telemetry.vanishX = vanishSample.px;
      telemetry.vanishY = vanishSample.py;
      telemetry.vanishZ = vanishSample.pz;
      telemetry.reticleX = sx;
      telemetry.reticleY = sy;
      telemetry.phraseBendCount = phraseScheduler.phraseBendCount;
      telemetry.dropBendCount = phraseScheduler.dropBendCount;
      telemetry.calmIdle = frame.calmIdle;
      telemetry.reducedMotion = rm;
      telemetry.hasEndWall = false;
    };

    // Draw initial frame synchronously so the reticle starts locked to the vanishing point
    renderFrame(engine.getMotionFrame());
    const unsubscribe = engine.subscribeMotion(renderFrame);

    return () => {
      unsubscribe();
      ro.disconnect();
      if (win.__SONIC_STUDY05__ === telemetry) {
        delete win.__SONIC_STUDY05__;
      }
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

        {/* Precision center focal reticle projected onto 3D vanishing point */}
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
