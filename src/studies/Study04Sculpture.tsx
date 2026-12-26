import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import type { AudioEngine } from '../audio/AudioEngine';
import {
  getPaletteTokens,
  type ColorMode,
  type PaletteId,
  type PaletteModeTokens,
} from '../theme/palettes';

export interface Study04SculptureProps {
  engine: AudioEngine;
  paletteId: PaletteId;
  mode: ColorMode;
  reducedMotion: boolean;
}

const CAMERA_FOV_DEG = 36;
const CAMERA_Z = 6.2;
const ROOT_TILT_Z = (-14 * Math.PI) / 180;
const STIPPLE_COUNT = 22_000;
const CONTOUR_RINGS = 8;
const CONTOUR_SEGMENTS = 96;
const HALO_COUNT = 650;
const CORE_RADIUS = 0.92;
const KEY_LIGHT_DIR = new THREE.Vector3(0.62, 0.68, 0.39).normalize();
const FILL_LIGHT_DIR = new THREE.Vector3(-0.56, -0.32, 0.48).normalize();

/**
 * Deterministic PRNG (Mulberry32) so stipple cloud, contour rings, and halo dust
 * always form the exact same refined sculptural distribution across mounts.
 */
function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Shared spherical folded-cloth displacement used identically by the inner
 * volumetric core, main GPU stipple cloud, and 8 3D contour ridges.
 */
const CURL_DISPLACEMENT_GLSL = /* glsl */ `
  vec3 computeSculpturePos(
    vec3 baseDir,
    float baseR,
    float uTime,
    float uSub,
    float uKick,
    float uMid,
    float uAir,
    float uOnset,
    float uEnergy,
    float uMotion,
    out float foldOut
  ) {
    float theta = atan(baseDir.z, baseDir.x);
    float phi = acos(clamp(baseDir.y, -1.0, 1.0));

    float kickDrive = uKick * uMotion;
    float midDrive = uMid * uMotion;
    float subDrive = uSub * uMotion;
    float airDrive = uAir * uMotion;

    float curlA = sin(theta * 3.0 + phi * 2.6 + uTime * 0.6 + kickDrive * 1.6)
                * cos(phi * 3.2 - uTime * 0.4 - midDrive * 1.4)
                + 0.45 * cos(theta * 5.0 - phi * 4.1 + subDrive * 1.8);

    float curlB = 0.24 * sin(theta * 2.0 - phi * 3.4 - uTime * 0.34 + airDrive * 0.85);
    float sinPhi = max(0.0, sin(phi));
    float poleDamp = 0.32 + 0.68 * pow(sinPhi, 0.6);

    foldOut = curlA;

    float breathe = 1.0 + uMotion * (uSub * 0.075 + uOnset * 0.042 + uEnergy * 0.032);
    float amp = 0.145 + uMotion * (uKick * 0.056 + uMid * 0.042 + uSub * 0.035 + uAir * 0.016);
    float radius = baseR * breathe + (curlA + curlB) * poleDamp * amp;

    // Subtle tangential cloth shear along azimuth to deepen sculptural pleats
    vec3 tang = vec3(-baseDir.z, 0.0, baseDir.x);
    float tLen = length(tang);
    if (tLen > 0.0001) {
      tang /= tLen;
    } else {
      tang = vec3(1.0, 0.0, 0.0);
    }
    float shear = sin(phi * 4.0 + uTime * 0.32) * curlA * poleDamp * 0.038 * uMotion;
    return baseDir * radius + tang * shear;
  }

  vec3 computeSculptureNormal(
    vec3 baseDir,
    float baseR,
    vec3 centerPos,
    float uTime,
    float uSub,
    float uKick,
    float uMid,
    float uAir,
    float uOnset,
    float uEnergy,
    float uMotion
  ) {
    vec3 upRef = abs(baseDir.y) > 0.96 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
    vec3 t1 = normalize(cross(upRef, baseDir));
    vec3 t2 = normalize(cross(baseDir, t1));
    float eps = 0.026;
    float dummy1 = 0.0;
    float dummy2 = 0.0;
    vec3 p1 = computeSculpturePos(
      normalize(baseDir + t1 * eps),
      baseR, uTime, uSub, uKick, uMid, uAir, uOnset, uEnergy, uMotion, dummy1
    );
    vec3 p2 = computeSculpturePos(
      normalize(baseDir + t2 * eps),
      baseR, uTime, uSub, uKick, uMid, uAir, uOnset, uEnergy, uMotion, dummy2
    );
    vec3 n = cross(p1 - centerPos, p2 - centerPos);
    float nLen = length(n);
    if (nLen < 0.00001) return baseDir;
    n /= nLen;
    if (dot(n, baseDir) < 0.0) n = -n;
    return n;
  }
`;

const CORE_VERTEX_SHADER = /* glsl */ `
  uniform float u_time;
  uniform float u_sub;
  uniform float u_kick;
  uniform float u_mid;
  uniform float u_air;
  uniform float u_onset;
  uniform float u_energy;
  uniform float u_motion;
  uniform vec3 u_keyLight;
  uniform vec3 u_fillLight;

  varying float vDiff;
  varying float vFill;
  varying float vFres;
  varying float vFold;
  varying float vFacing;

  ${CURL_DISPLACEMENT_GLSL}

  void main() {
    vec3 baseDir = normalize(position);
    float baseR = length(position);
    float foldVal = 0.0;
    vec3 displaced = computeSculpturePos(
      baseDir, baseR, u_time, u_sub, u_kick, u_mid, u_air, u_onset, u_energy, u_motion, foldVal
    );
    vec3 nObj = computeSculptureNormal(
      baseDir, baseR, displaced, u_time, u_sub, u_kick, u_mid, u_air, u_onset, u_energy, u_motion
    );

    vec4 worldPos = modelMatrix * vec4(displaced, 1.0);
    vec3 worldNormal = normalize(mat3(modelMatrix) * nObj);
    vec3 viewDir = normalize(cameraPosition - worldPos.xyz);

    float ndv = max(0.0, dot(worldNormal, viewDir));
    vDiff = max(0.0, dot(worldNormal, u_keyLight));
    vFill = max(0.0, dot(worldNormal, u_fillLight));
    vFres = pow(max(0.0, 1.0 - ndv), 2.15);
    vFold = foldVal;
    vFacing = ndv;

    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const CORE_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 u_ink;
  uniform vec3 u_accent;
  uniform vec3 u_stop0;
  uniform vec3 u_stop1;
  uniform vec3 u_stop2;
  uniform vec3 u_stop3;
  uniform float u_isLight;
  uniform float u_energy;
  uniform float u_kick;

  varying float vDiff;
  varying float vFill;
  varying float vFres;
  varying float vFold;
  varying float vFacing;

  void main() {
    float ridge = smoothstep(-0.75, 1.05, vFold);
    float shade = clamp(vDiff * 0.62 + vFill * 0.24 + ridge * 0.28, 0.0, 1.0);

    vec3 darkCol = mix(u_stop3, u_stop2, shade * 0.85);
    darkCol = mix(darkCol, u_stop1, smoothstep(0.45, 0.98, shade) * 0.55);
    darkCol = mix(darkCol, u_accent, vFres * 0.42);
    darkCol = mix(darkCol, u_ink, pow(vFres, 2.2) * 0.28);

    vec3 lightCol = mix(u_stop2, u_stop1, vFres * 0.5 + ridge * 0.35);
    lightCol = mix(lightCol, u_stop0, pow(vFres, 1.8) * 0.45);
    lightCol = mix(lightCol, u_accent, vFres * 0.26);

    vec3 color = mix(darkCol, lightCol, u_isLight);

    // Subtle interior shadow density that dissolves cleanly near silhouette (no hard edge)
    float edgeSoft = smoothstep(0.0, 0.24, vFacing);
    float darkAlpha = (0.075 + ridge * 0.075 + vDiff * 0.055 + vFres * 0.14)
                    * (0.82 + u_energy * 0.24 + u_kick * 0.12);
    float lightAlpha = (0.032 + (1.0 - shade) * 0.04 + vFres * 0.068)
                     * (0.84 + u_energy * 0.22 + u_kick * 0.1);
    float alpha = mix(darkAlpha, lightAlpha, u_isLight) * edgeSoft;

    gl_FragColor = vec4(color, clamp(alpha, 0.0, 0.32));
  }
`;

const STIPPLE_VERTEX_SHADER = /* glsl */ `
  attribute float aSeed;
  attribute float aRing;

  uniform float u_time;
  uniform float u_sub;
  uniform float u_kick;
  uniform float u_mid;
  uniform float u_air;
  uniform float u_onset;
  uniform float u_energy;
  uniform float u_motion;
  uniform float u_dpr;
  uniform float u_isLight;
  uniform vec3 u_keyLight;
  uniform vec3 u_fillLight;

  varying float vSeed;
  varying float vRing;
  varying float vDiff;
  varying float vFill;
  varying float vFres;
  varying float vFold;
  varying float vFront;
  varying float vSpark;

  ${CURL_DISPLACEMENT_GLSL}

  void main() {
    vec3 baseDir = normalize(position);
    float baseR = length(position);
    float foldVal = 0.0;
    vec3 displaced = computeSculpturePos(
      baseDir, baseR, u_time, u_sub, u_kick, u_mid, u_air, u_onset, u_energy, u_motion, foldVal
    );
    vec3 nObj = computeSculptureNormal(
      baseDir, baseR, displaced, u_time, u_sub, u_kick, u_mid, u_air, u_onset, u_energy, u_motion
    );

    // Subtle air-band micro-lift along surface normal
    float spark = 0.5 + 0.5 * sin(u_time * 3.1 + aSeed * 62.8318);
    displaced += nObj * (spark * 0.012 * u_air * u_motion);

    vec4 worldPos = modelMatrix * vec4(displaced, 1.0);
    vec3 worldNormal = normalize(mat3(modelMatrix) * nObj);
    vec3 viewDir = normalize(cameraPosition - worldPos.xyz);

    float ndv = dot(worldNormal, viewDir);
    float ndvClamped = max(0.0, ndv);

    float fres = pow(max(0.0, 1.0 - ndvClamped), 2.05);
    vSeed = aSeed;
    vRing = aRing;
    vDiff = max(0.0, dot(worldNormal, u_keyLight));
    vFill = max(0.0, dot(worldNormal, u_fillLight));
    vFres = fres;
    vFold = foldVal;
    vFront = smoothstep(-0.38, 0.36, ndv);
    vSpark = spark;

    vec4 mvPos = viewMatrix * worldPos;
    float perspective = 6.2 / max(1.2, -mvPos.z);

    float ridgeWeight = smoothstep(-0.3, 1.05, foldVal);
    float basePx = mix(1.35, 2.55, aSeed * 0.58 + fres * 0.32 + ridgeWeight * 0.22);
    float lightScale = mix(1.0, 0.94, u_isLight);
    float energyBoost = 1.0 + u_motion * (u_kick * 0.16 + u_air * spark * 0.18 + u_onset * 0.1);

    gl_PointSize = clamp(basePx * lightScale * energyBoost * perspective * u_dpr, 1.1 * u_dpr, 4.6 * u_dpr);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const STIPPLE_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 u_ink;
  uniform vec3 u_accent;
  uniform vec3 u_stop0;
  uniform vec3 u_stop1;
  uniform vec3 u_stop2;
  uniform vec3 u_stop3;
  uniform vec3 u_polar;
  uniform float u_hasPolar;
  uniform float u_isLight;
  uniform float u_energy;
  uniform float u_kick;
  uniform float u_air;
  uniform float u_onset;

  varying float vSeed;
  varying float vRing;
  varying float vDiff;
  varying float vFill;
  varying float vFres;
  varying float vFold;
  varying float vFront;
  varying float vSpark;

  void main() {
    float dist = length(gl_PointCoord - 0.5);
    if (dist > 0.5) discard;
    float circle = smoothstep(0.5, 0.22, dist);

    float ridge = smoothstep(-0.55, 1.1, vFold);
    float lit = clamp(vDiff * 0.72 + vFres * 0.68 + ridge * 0.32 + vFill * 0.16, 0.0, 1.25);

    // Stochastic stipple density falloff in shadow creases for etched sculptural grain
    float keepProb = mix(0.24, 1.0, smoothstep(0.08, 0.92, lit));
    keepProb *= mix(0.46, 1.0, vFront);
    if (vSeed > keepProb) discard;

    // Color ramp across all 8 palettes (mono-raw white-on-black / India-ink-on-white)
    vec3 midBody = mix(u_stop2, u_stop1, clamp(vRing * 0.62 + ridge * 0.38, 0.0, 1.0));
    vec3 darkColor = mix(u_stop3, midBody, smoothstep(0.06, 0.58, lit));
    darkColor = mix(darkColor, u_stop0, smoothstep(0.48, 0.96, lit) * 0.78);
    darkColor = mix(darkColor, u_accent, smoothstep(0.42, 0.95, vFres + ridge * 0.28) * 0.68);
    darkColor = mix(darkColor, u_ink, pow(vFres, 2.4) * 0.52);

    vec3 lightColor = mix(u_stop2, u_stop1, smoothstep(0.05, 0.56, lit));
    lightColor = mix(lightColor, u_stop0, smoothstep(0.44, 0.92, lit) * 0.85);
    lightColor = mix(lightColor, u_accent, smoothstep(0.4, 0.96, vFres + ridge * 0.26) * 0.56);
    lightColor = mix(lightColor, u_ink, smoothstep(0.68, 1.15, lit + vFres * 0.32) * 0.62);

    if (u_hasPolar > 0.5) {
      float polarMask = smoothstep(0.2, -0.85, vFold) * (1.0 - vDiff * 0.5);
      darkColor = mix(darkColor, u_polar, polarMask * 0.65);
      lightColor = mix(lightColor, u_polar, polarMask * 0.58);
    }

    vec3 color = mix(darkColor, lightColor, u_isLight);

    // Subtle crisp luminance pulse (preserved gently under reducedMotion)
    float luminanceBoost = 0.78 + u_energy * 0.22 + u_kick * 0.14 + u_onset * 0.08;
    float airShimmer = 1.0 + vSpark * u_air * 0.18;

    float baseAlpha = mix(0.28, 0.96, clamp(lit * 0.82 + vFres * 0.38, 0.0, 1.0));
    float backFade = mix(0.22, 1.0, vFront);
    float lightAlphaBoost = mix(1.0, 1.06, u_isLight);

    float alpha = circle * baseAlpha * backFade * luminanceBoost * airShimmer * lightAlphaBoost;
    gl_FragColor = vec4(color, clamp(alpha, 0.0, 0.96));
  }
`;

const RIDGE_VERTEX_SHADER = /* glsl */ `
  uniform float u_time;
  uniform float u_sub;
  uniform float u_kick;
  uniform float u_mid;
  uniform float u_air;
  uniform float u_onset;
  uniform float u_energy;
  uniform float u_motion;

  varying float vFront;
  varying float vFold;

  ${CURL_DISPLACEMENT_GLSL}

  void main() {
    vec3 baseDir = normalize(position);
    float baseR = length(position);
    float foldVal = 0.0;
    vec3 displaced = computeSculpturePos(
      baseDir, baseR, u_time, u_sub, u_kick, u_mid, u_air, u_onset, u_energy, u_motion, foldVal
    );
    vec3 nObj = computeSculptureNormal(
      baseDir, baseR, displaced, u_time, u_sub, u_kick, u_mid, u_air, u_onset, u_energy, u_motion
    );

    vec4 worldPos = modelMatrix * vec4(displaced, 1.0);
    vec3 worldNormal = normalize(mat3(modelMatrix) * nObj);
    vec3 viewDir = normalize(cameraPosition - worldPos.xyz);

    vFront = smoothstep(-0.3, 0.65, dot(worldNormal, viewDir));
    vFold = foldVal;

    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const RIDGE_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 u_ink;
  uniform float u_energy;
  uniform float u_kick;

  varying float vFront;
  varying float vFold;

  void main() {
    float ridge = smoothstep(-0.4, 1.0, vFold);
    float alpha = 0.24 * mix(0.28, 1.0, vFront) * (0.72 + ridge * 0.42) * (0.85 + u_energy * 0.18 + u_kick * 0.14);
    gl_FragColor = vec4(u_ink, clamp(alpha, 0.0, 0.34));
  }
`;

const HALO_VERTEX_SHADER = /* glsl */ `
  attribute float aSeed;

  uniform float u_time;
  uniform float u_air;
  uniform float u_onset;
  uniform float u_energy;
  uniform float u_motion;
  uniform float u_dpr;

  varying float vSeed;
  varying float vDepth;

  void main() {
    vSeed = aSeed;

    float expand = 1.0 + u_motion * (u_air * 0.095 + u_onset * 0.052 + u_energy * 0.028);
    float angle = u_time * (0.045 + (aSeed - 0.5) * 0.05) * u_motion;
    float s = sin(angle);
    float c = cos(angle);

    vec3 p = position * expand;
    p = vec3(p.x * c - p.z * s, p.y + sin(u_time * 0.28 + aSeed * 18.0) * 0.022 * u_motion, p.x * s + p.z * c);

    vec4 mvPos = modelViewMatrix * vec4(p, 1.0);
    float perspective = 6.2 / max(1.2, -mvPos.z);
    vDepth = smoothstep(-1.5, 1.4, mvPos.z + 6.2);

    float px = mix(0.95, 2.05, aSeed) * (1.0 + u_motion * u_air * 0.2);
    gl_PointSize = clamp(px * perspective * u_dpr, 0.9 * u_dpr, 3.1 * u_dpr);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const HALO_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 u_ink;
  uniform float u_air;
  uniform float u_energy;

  varying float vSeed;
  varying float vDepth;

  void main() {
    float dist = length(gl_PointCoord - 0.5);
    if (dist > 0.5) discard;
    float circle = smoothstep(0.5, 0.18, dist);
    float twinkle = 0.65 + 0.35 * vSeed;
    float alpha = circle * 0.38 * twinkle * mix(0.45, 1.0, vDepth) * (0.78 + u_energy * 0.22 + u_air * 0.22);
    gl_FragColor = vec4(u_ink, clamp(alpha, 0.0, 0.48));
  }
`;

function buildStippleGeometry(count: number): THREE.BufferGeometry {
  const rng = createRng(4042026);
  const positions = new Float32Array(count * 3);
  const seeds = new Float32Array(count);
  const rings = new Float32Array(count);

  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  const fibCount = Math.floor(count * 0.66);
  const ribbonCount = count - fibCount;
  const ribbonLats = 20;

  let idx = 0;

  // 1. Fibonacci spherical shell for even, architectural stipple density
  for (let i = 0; i < fibCount; i++) {
    const t = (i + 0.5) / fibCount;
    const y = 1 - t * 2;
    const radXZ = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = goldenAngle * i + (rng() - 0.5) * 0.06;

    // Very subtle radial thickness so folds catch depth on turn
    const r = 0.965 + rng() * 0.065;
    positions[idx * 3] = Math.cos(theta) * radXZ * r;
    positions[idx * 3 + 1] = y * r;
    positions[idx * 3 + 2] = Math.sin(theta) * radXZ * r;
    seeds[idx] = rng();
    rings[idx] = (y + 1) * 0.5;
    idx++;
  }

  // 2. Structured latitude ribbons for delicate woven cloth striations
  for (let i = 0; i < ribbonCount; i++) {
    const band = i % ribbonLats;
    const u = (band + 0.5) / ribbonLats;
    const phi = 0.14 * Math.PI + u * 0.72 * Math.PI + (rng() - 0.5) * 0.022;
    const theta = rng() * Math.PI * 2;
    const sinPhi = Math.sin(phi);
    const r = 0.995 + (rng() - 0.5) * 0.032;

    positions[idx * 3] = Math.cos(theta) * sinPhi * r;
    positions[idx * 3 + 1] = Math.cos(phi) * r;
    positions[idx * 3 + 2] = Math.sin(theta) * sinPhi * r;
    seeds[idx] = rng();
    rings[idx] = u;
    idx++;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));
  geo.setAttribute('aRing', new THREE.BufferAttribute(rings, 1));
  return geo;
}

function buildContourRidgesGeometry(ringCount: number, segments: number): THREE.BufferGeometry {
  const totalVerts = ringCount * segments * 2;
  const positions = new Float32Array(totalVerts * 3);
  const r = 1.016;
  let ptr = 0;

  for (let ring = 0; ring < ringCount; ring++) {
    const v = ringCount === 1 ? 0.5 : ring / (ringCount - 1);
    const phi = 0.19 * Math.PI + v * 0.62 * Math.PI;
    const sinPhi = Math.sin(phi);
    const cosPhi = Math.cos(phi);

    for (let seg = 0; seg < segments; seg++) {
      const t0 = (seg / segments) * Math.PI * 2;
      const t1 = ((seg + 1) / segments) * Math.PI * 2;

      positions[ptr++] = Math.cos(t0) * sinPhi * r;
      positions[ptr++] = cosPhi * r;
      positions[ptr++] = Math.sin(t0) * sinPhi * r;

      positions[ptr++] = Math.cos(t1) * sinPhi * r;
      positions[ptr++] = cosPhi * r;
      positions[ptr++] = Math.sin(t1) * sinPhi * r;
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  return geo;
}

function buildHaloGeometry(count: number): THREE.BufferGeometry {
  const rng = createRng(9092026);
  const positions = new Float32Array(count * 3);
  const seeds = new Float32Array(count);

  for (let i = 0; i < count; i++) {
    // Spherical shell r = 1.05..1.32 with subtle density bias near the shell center
    const u = rng();
    const v = rng();
    const theta = u * Math.PI * 2;
    const phi = Math.acos(2 * v - 1);
    const r = 1.05 + Math.pow(rng(), 0.9) * 0.27;
    const sinPhi = Math.sin(phi);

    positions[i * 3] = Math.cos(theta) * sinPhi * r;
    positions[i * 3 + 1] = Math.cos(phi) * r;
    positions[i * 3 + 2] = Math.sin(theta) * sinPhi * r;
    seeds[i] = rng();
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));
  return geo;
}

function applyPaletteUniforms(
  materials: THREE.ShaderMaterial[],
  tokens: PaletteModeTokens,
  mode: ColorMode
): void {
  const isLight = mode === 'light' ? 1.0 : 0.0;
  const ink = new THREE.Color(tokens.ink);
  const accent = new THREE.Color(tokens.accent);
  const stop0 = new THREE.Color(tokens.stops[0]);
  const stop1 = new THREE.Color(tokens.stops[1]);
  const stop2 = new THREE.Color(tokens.stops[2]);
  const stop3 = new THREE.Color(tokens.stops[3]);
  const polar = new THREE.Color(tokens.polarStop ?? tokens.accent);
  const hasPolar = tokens.polarStop ? 1.0 : 0.0;

  for (const mat of materials) {
    const u = mat.uniforms;
    if (u.u_ink) u.u_ink.value.copy(ink);
    if (u.u_accent) u.u_accent.value.copy(accent);
    if (u.u_stop0) u.u_stop0.value.copy(stop0);
    if (u.u_stop1) u.u_stop1.value.copy(stop1);
    if (u.u_stop2) u.u_stop2.value.copy(stop2);
    if (u.u_stop3) u.u_stop3.value.copy(stop3);
    if (u.u_polar) u.u_polar.value.copy(polar);
    if (u.u_hasPolar) u.u_hasPolar.value = hasPolar;
    if (u.u_isLight) u.u_isLight.value = isLight;
  }
}

export function Study04Sculpture({
  engine,
  paletteId,
  mode,
  reducedMotion,
}: Study04SculptureProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const datumCircleRef = useRef<SVGCircleElement | null>(null);
  const tickNRef = useRef<SVGLineElement | null>(null);
  const tickSRef = useRef<SVGLineElement | null>(null);
  const tickERef = useRef<SVGLineElement | null>(null);
  const tickWRef = useRef<SVGLineElement | null>(null);

  const materialsRef = useRef<THREE.ShaderMaterial[]>([]);
  const reducedMotionRef = useRef(reducedMotion);
  const tokens = useMemo(() => getPaletteTokens(paletteId, mode), [paletteId, mode]);
  const tokensRef = useRef(tokens);
  const modeRef = useRef(mode);

  const datumStroke =
    mode === 'light' ? 'rgba(10, 10, 12, 0.14)' : 'rgba(255, 255, 255, 0.16)';

  useEffect(() => {
    reducedMotionRef.current = reducedMotion;
  }, [reducedMotion]);

  useEffect(() => {
    tokensRef.current = tokens;
    modeRef.current = mode;
    if (materialsRef.current.length > 0) {
      applyPaletteUniforms(materialsRef.current, tokens, mode);
    }
  }, [tokens, mode]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
    });
    const initialDpr = Math.min(window.devicePixelRatio || 1, 2);
    renderer.setPixelRatio(initialDpr);
    renderer.setClearColor(0x000000, 0);
    renderer.domElement.style.position = 'absolute';
    renderer.domElement.style.inset = '0';
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.style.zIndex = '0';
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(CAMERA_FOV_DEG, 1, 0.1, 100);
    camera.position.set(0, 0, CAMERA_Z);

    // Outer tilt group fixed at -14° around Z; inner group handles gentle Y/X orbit
    const tiltGroup = new THREE.Group();
    tiltGroup.rotation.z = ROOT_TILT_Z;
    scene.add(tiltGroup);

    const orbitGroup = new THREE.Group();
    orbitGroup.rotation.set(0.14, 0.42, 0);
    tiltGroup.add(orbitGroup);

    // Shared reactive scalar state (smoothed directly in rAF — zero React re-renders)
    const smooth = {
      sub: 0,
      kick: 0,
      mid: 0,
      air: 0,
      onset: 0,
      energy: 0.32,
    };

    const createSharedUniforms = () => ({
      u_time: { value: 1.2 },
      u_sub: { value: 0 },
      u_kick: { value: 0 },
      u_mid: { value: 0 },
      u_air: { value: 0 },
      u_onset: { value: 0 },
      u_energy: { value: 0.32 },
      u_motion: { value: reducedMotionRef.current ? 0.0 : 1.0 },
      u_dpr: { value: initialDpr },
      u_isLight: { value: modeRef.current === 'light' ? 1.0 : 0.0 },
      u_hasPolar: { value: tokensRef.current.polarStop ? 1.0 : 0.0 },
      u_keyLight: { value: KEY_LIGHT_DIR.clone() },
      u_fillLight: { value: FILL_LIGHT_DIR.clone() },
      u_ink: { value: new THREE.Color(tokensRef.current.ink) },
      u_accent: { value: new THREE.Color(tokensRef.current.accent) },
      u_stop0: { value: new THREE.Color(tokensRef.current.stops[0]) },
      u_stop1: { value: new THREE.Color(tokensRef.current.stops[1]) },
      u_stop2: { value: new THREE.Color(tokensRef.current.stops[2]) },
      u_stop3: { value: new THREE.Color(tokensRef.current.stops[3]) },
      u_polar: { value: new THREE.Color(tokensRef.current.polarStop ?? tokensRef.current.accent) },
    });

    // Layer 1: Inner Volumetric Curl-Fold Core
    const coreGeo = new THREE.IcosahedronGeometry(CORE_RADIUS, 5);
    const coreMat = new THREE.ShaderMaterial({
      uniforms: createSharedUniforms(),
      vertexShader: CORE_VERTEX_SHADER,
      fragmentShader: CORE_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      side: THREE.FrontSide,
    });
    const coreMesh = new THREE.Mesh(coreGeo, coreMat);
    coreMesh.renderOrder = 1;
    orbitGroup.add(coreMesh);

    // Layer 2: Main GPU Stipple Cloud (~22,000 points)
    const stippleGeo = buildStippleGeometry(STIPPLE_COUNT);
    const stippleMat = new THREE.ShaderMaterial({
      uniforms: createSharedUniforms(),
      vertexShader: STIPPLE_VERTEX_SHADER,
      fragmentShader: STIPPLE_FRAGMENT_SHADER,
      transparent: true,
      depthTest: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
    });
    const stipplePoints = new THREE.Points(stippleGeo, stippleMat);
    stipplePoints.renderOrder = 2;
    orbitGroup.add(stipplePoints);

    // Layer 3: 8 Delicate 3D Folded Contour Ridges
    const ridgeGeo = buildContourRidgesGeometry(CONTOUR_RINGS, CONTOUR_SEGMENTS);
    const ridgeMat = new THREE.ShaderMaterial({
      uniforms: createSharedUniforms(),
      vertexShader: RIDGE_VERTEX_SHADER,
      fragmentShader: RIDGE_FRAGMENT_SHADER,
      transparent: true,
      depthTest: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
    });
    const ridgeLines = new THREE.LineSegments(ridgeGeo, ridgeMat);
    ridgeLines.renderOrder = 3;
    orbitGroup.add(ridgeLines);

    // Layer 4: Orbital Halo Dust (650 particles)
    const haloGeo = buildHaloGeometry(HALO_COUNT);
    const haloMat = new THREE.ShaderMaterial({
      uniforms: createSharedUniforms(),
      vertexShader: HALO_VERTEX_SHADER,
      fragmentShader: HALO_FRAGMENT_SHADER,
      transparent: true,
      depthTest: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
    });
    const haloPoints = new THREE.Points(haloGeo, haloMat);
    haloPoints.renderOrder = 0;
    tiltGroup.add(haloPoints);

    const allMaterials = [coreMat, stippleMat, ridgeMat, haloMat];
    materialsRef.current = allMaterials;
    applyPaletteUniforms(allMaterials, tokensRef.current, modeRef.current);

    const tanHalfFov = Math.tan(((CAMERA_FOV_DEG * 0.5) * Math.PI) / 180);

    const updateDatumOverlay = (width: number, height: number) => {
      if (width <= 0 || height <= 0) return;
      const cx = width * 0.5;
      const cy = height * 0.5;
      const projectedR = (height * 0.5) * (1.0 / (CAMERA_Z * tanHalfFov));
      const ringR = projectedR * 1.38;
      const tickCenterR = projectedR * 1.52;
      const halfTick = 9; // 18px total crosshair tick length

      const circle = datumCircleRef.current;
      if (circle) {
        circle.setAttribute('cx', cx.toFixed(2));
        circle.setAttribute('cy', cy.toFixed(2));
        circle.setAttribute('r', ringR.toFixed(2));
      }

      const tickN = tickNRef.current;
      if (tickN) {
        tickN.setAttribute('x1', cx.toFixed(2));
        tickN.setAttribute('x2', cx.toFixed(2));
        tickN.setAttribute('y1', (cy - tickCenterR - halfTick).toFixed(2));
        tickN.setAttribute('y2', (cy - tickCenterR + halfTick).toFixed(2));
      }

      const tickS = tickSRef.current;
      if (tickS) {
        tickS.setAttribute('x1', cx.toFixed(2));
        tickS.setAttribute('x2', cx.toFixed(2));
        tickS.setAttribute('y1', (cy + tickCenterR - halfTick).toFixed(2));
        tickS.setAttribute('y2', (cy + tickCenterR + halfTick).toFixed(2));
      }

      const tickE = tickERef.current;
      if (tickE) {
        tickE.setAttribute('y1', cy.toFixed(2));
        tickE.setAttribute('y2', cy.toFixed(2));
        tickE.setAttribute('x1', (cx + tickCenterR - halfTick).toFixed(2));
        tickE.setAttribute('x2', (cx + tickCenterR + halfTick).toFixed(2));
      }

      const tickW = tickWRef.current;
      if (tickW) {
        tickW.setAttribute('y1', cy.toFixed(2));
        tickW.setAttribute('y2', cy.toFixed(2));
        tickW.setAttribute('x1', (cx - tickCenterR - halfTick).toFixed(2));
        tickW.setAttribute('x2', (cx - tickCenterR + halfTick).toFixed(2));
      }
    };

    const resize = () => {
      const width = container.clientWidth;
      const height = container.clientHeight;
      if (width <= 0 || height <= 0) return;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      renderer.setPixelRatio(dpr);
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();

      for (const mat of allMaterials) {
        mat.uniforms.u_dpr.value = dpr;
      }
      updateDatumOverlay(width, height);
    };

    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(container);

    const handleContextLost = (event: Event) => {
      event.preventDefault();
    };
    renderer.domElement.addEventListener('webglcontextlost', handleContextLost, false);

    let lastTimestamp = performance.now();
    let animTime = 1.2;
    let orbitY = 0.42;

    const unsubscribe = engine.subscribe((frame) => {
      const now = frame.timestamp || performance.now();
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTimestamp) / 1000));
      lastTimestamp = now;

      const isReduced = reducedMotionRef.current;
      const targetMotion = isReduced ? 0.0 : 1.0;

      // Asymmetric smoothing: snappy attack for kick/onset, liquid decay
      const attack = 1 - Math.exp(-dt * 24);
      const decay = 1 - Math.exp(-dt * 8.5);
      const slow = 1 - Math.exp(-dt * 5.0);

      smooth.sub += (frame.sub - smooth.sub) * slow;
      smooth.kick += (frame.kick - smooth.kick) * (frame.kick > smooth.kick ? attack : decay);
      smooth.mid += (frame.mid - smooth.mid) * (frame.mid > smooth.mid ? attack * 0.75 : decay);
      smooth.air += (frame.air - smooth.air) * (frame.air > smooth.air ? attack * 0.85 : decay);
      smooth.onset += (frame.onset - smooth.onset) * (frame.onset > smooth.onset ? 1 - Math.exp(-dt * 36) : decay);
      smooth.energy += (frame.energy - smooth.energy) * (1 - Math.exp(-dt * 4.5));

      if (!isReduced) {
        animTime += dt * (0.9 + smooth.energy * 0.25);
        orbitY += dt * (0.14 + smooth.mid * 0.05 + smooth.sub * 0.04);
        orbitGroup.rotation.y = orbitY;
        orbitGroup.rotation.x = 0.14 + Math.sin(animTime * 0.31) * 0.12;
      }

      for (const mat of allMaterials) {
        const u = mat.uniforms;
        u.u_time.value = animTime;
        u.u_sub.value = smooth.sub;
        u.u_kick.value = smooth.kick;
        u.u_mid.value = smooth.mid;
        u.u_air.value = smooth.air;
        u.u_onset.value = smooth.onset;
        u.u_energy.value = smooth.energy;
        u.u_motion.value = isReduced ? 0.0 : u.u_motion.value + (targetMotion - u.u_motion.value) * (1 - Math.exp(-dt * 12));
      }

      renderer.render(scene, camera);
    });

    return () => {
      unsubscribe();
      ro.disconnect();
      renderer.domElement.removeEventListener('webglcontextlost', handleContextLost, false);

      materialsRef.current = [];
      coreGeo.dispose();
      stippleGeo.dispose();
      ridgeGeo.dispose();
      haloGeo.dispose();
      coreMat.dispose();
      stippleMat.dispose();
      ridgeMat.dispose();
      haloMat.dispose();
      renderer.dispose();

      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, [engine]);

  return (
    <div
      ref={containerRef}
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        overflow: 'hidden',
        backgroundColor: tokens.bg,
      }}
      aria-label="Study 04 Sculpture audio-reactive 3D stipple cloud"
    >
      {/* Layer 5: Precision Specimen Orbit Datum Overlay */}
      <svg
        style={{
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
          pointerEvents: 'none',
          zIndex: 1,
        }}
        aria-hidden="true"
      >
        <circle
          ref={datumCircleRef}
          fill="none"
          stroke={datumStroke}
          strokeWidth={1}
          strokeDasharray="2 7"
        />
        <line ref={tickNRef} stroke={datumStroke} strokeWidth={1} />
        <line ref={tickSRef} stroke={datumStroke} strokeWidth={1} />
        <line ref={tickERef} stroke={datumStroke} strokeWidth={1} />
        <line ref={tickWRef} stroke={datumStroke} strokeWidth={1} />
      </svg>
    </div>
  );
}

export default Study04Sculpture;
