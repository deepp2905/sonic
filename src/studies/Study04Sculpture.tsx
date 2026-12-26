import { useEffect, useMemo, useRef } from 'react';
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

export interface Study04SculptureProps {
  engine: AudioEngine;
  paletteId: PaletteId;
  mode: ColorMode;
  reducedMotion: boolean;
}

const CAMERA_FOV_DEG = 36;
const CAMERA_Z = 6.2;
const ROOT_TILT_Z = (-14 * Math.PI) / 180;
const STIPPLE_COUNT = 26_000;
const CONTOUR_RINGS = 5;
const CONTOUR_SEGMENTS = 96;
const HALO_COUNT = 650;
const CORE_RADIUS = 0.94;
const KEY_LIGHT_DIR = new THREE.Vector3(-0.34, 0.36, 0.87).normalize();
const FILL_LIGHT_DIR = new THREE.Vector3(0.56, -0.32, 0.48).normalize();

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
  // Seamless 3D Cartesian divergence-free curl-like harmonic field (zero polar pinch)
  vec3 sampleCurlField3D(vec3 p, float t) {
    float cx = sin(p.y * 2.9 + t * 0.55) * cos(p.z * 2.6 - t * 0.38)
             + 0.45 * sin(p.z * 4.4 - p.y * 3.1 + t * 0.28);
    float cy = sin(p.z * 2.7 - t * 0.48) * cos(p.x * 3.0 + t * 0.41)
             + 0.45 * cos(p.x * 4.2 + p.z * 3.3 - t * 0.26);
    float cz = sin(p.x * 2.8 + t * 0.44) * cos(p.y * 2.9 - t * 0.35)
             + 0.45 * sin(p.y * 4.0 - p.x * 3.2 + t * 0.31);
    return vec3(cx, cy, cz);
  }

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
    float uSwell,
    float uCurlGain,
    out float foldOut
  ) {
    float kickDrive = uKick * uMotion;
    float midDrive = uMid * uMotion;
    float subDrive = uSub * uMotion;

    vec3 flowP = baseDir * (1.15 + midDrive * 0.14) + vec3(uTime * 0.12, -uTime * 0.09, uTime * 0.07);
    vec3 curl = sampleCurlField3D(flowP, uTime + kickDrive * 0.65);

    // Divergence-free tangential eddy (project curl onto sphere tangent plane)
    vec3 tangCurl = curl - baseDir * dot(curl, baseDir);

    float foldA = dot(curl, vec3(0.58, 0.52, 0.62));
    float foldB = 0.32 * sin(baseDir.x * 5.2 - baseDir.y * 4.4 + baseDir.z * 3.8 + uTime * 0.42 + subDrive * 0.9);
    foldOut = foldA + foldB * 0.4;

    float breathe = 1.0 + uMotion * (uSub * 0.04 + uOnset * 0.026 + uEnergy * 0.018);
    float amp = 0.02 + uMotion * (uKick * 0.018 + uMid * 0.014 + uSub * 0.012 + uAir * 0.008);
    float swellFactor = mix(1.0, uSwell, uMotion);
    float radius = (baseR * breathe + (foldA + foldB) * amp) * swellFactor;

    // Gentle tangential curl swirl keeps the iconic crisp spherical silhouette
    float curlGain = mix(1.0, uCurlGain, uMotion);
    float swirlAmp = (0.018 + uMotion * (uMid * 0.016 + uAir * 0.012 + kickDrive * 0.012)) * curlGain;
    return baseDir * radius + tangCurl * swirlAmp;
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
    float uMotion,
    float uSwell,
    float uCurlGain
  ) {
    vec3 upRef = abs(baseDir.y) > 0.96 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
    vec3 t1 = normalize(cross(upRef, baseDir));
    vec3 t2 = normalize(cross(baseDir, t1));
    float eps = 0.026;
    float dummy1 = 0.0;
    float dummy2 = 0.0;
    vec3 p1 = computeSculpturePos(
      normalize(baseDir + t1 * eps),
      baseR, uTime, uSub, uKick, uMid, uAir, uOnset, uEnergy, uMotion, uSwell, uCurlGain, dummy1
    );
    vec3 p2 = computeSculpturePos(
      normalize(baseDir + t2 * eps),
      baseR, uTime, uSub, uKick, uMid, uAir, uOnset, uEnergy, uMotion, uSwell, uCurlGain, dummy2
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
  uniform float u_swell;
  uniform float u_curlGain;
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
      baseDir, baseR, u_time, u_sub, u_kick, u_mid, u_air, u_onset, u_energy, u_motion, u_swell, u_curlGain, foldVal
    );
    vec3 nObj = computeSculptureNormal(
      baseDir, baseR, displaced, u_time, u_sub, u_kick, u_mid, u_air, u_onset, u_energy, u_motion, u_swell, u_curlGain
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
  uniform vec3 u_bg;
  uniform vec3 u_ink;
  uniform vec3 u_accent;
  uniform vec3 u_stop0;
  uniform vec3 u_stop1;
  uniform vec3 u_stop2;
  uniform vec3 u_stop3;
  uniform float u_isLight;
  uniform float u_energy;
  uniform float u_kick;
  uniform float u_lumBoost;
  uniform float u_breakMix;
  uniform float u_buildMix;
  uniform float u_dropMix;

  varying float vDiff;
  varying float vFill;
  varying float vFres;
  varying float vFold;
  varying float vFacing;

  void main() {
    float ridge = smoothstep(-0.85, 0.95, vFold);
    float shade = clamp(vDiff * 0.82 + vFill * 0.18 + ridge * 0.12, 0.0, 1.0);

    // Smooth non-muddy shading anchored between u_bg (shadow side) and u_ink / u_stop0 (lit side)
    vec3 litTone = mix(u_stop0, u_ink, 0.72);
    vec3 color = mix(u_bg, litTone, pow(shade, 0.85));
    color = mix(color, u_accent, vFres * (0.10 + u_dropMix * 0.04) * (1.0 - u_isLight * 0.4));

    float edgeSoft = smoothstep(0.0, 0.24, vFacing);
    float structureGain = 0.90 + u_energy * 0.08 + u_kick * 0.04 + u_lumBoost * 0.12 + u_buildMix * 0.03 - u_breakMix * 0.04;
    float darkAlpha = (0.04 + shade * 0.14 + vFres * 0.04) * structureGain;
    float lightAlpha = (0.03 + shade * 0.13 + vFres * 0.04) * structureGain;
    float alpha = mix(darkAlpha, lightAlpha, u_isLight) * edgeSoft;

    gl_FragColor = vec4(color, clamp(alpha, 0.0, 0.22));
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
  uniform float u_swell;
  uniform float u_curlGain;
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
      baseDir, baseR, u_time, u_sub, u_kick, u_mid, u_air, u_onset, u_energy, u_motion, u_swell, u_curlGain, foldVal
    );
    vec3 nObj = computeSculptureNormal(
      baseDir, baseR, displaced, u_time, u_sub, u_kick, u_mid, u_air, u_onset, u_energy, u_motion, u_swell, u_curlGain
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
    float basePx = mix(1.3, 2.35, aSeed * 0.54 + vDiff * 0.28 + ridgeWeight * 0.20);
    float lightScale = mix(1.0, 0.96, u_isLight);
    float energyBoost = 1.0 + u_motion * (u_kick * 0.12 + u_air * spark * 0.12 + u_onset * 0.07);

    gl_PointSize = clamp(basePx * lightScale * energyBoost * perspective * u_dpr, 1.1 * u_dpr, 4.2 * u_dpr);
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
  uniform float u_lumBoost;
  uniform float u_breakMix;
  uniform float u_buildMix;
  uniform float u_dropMix;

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
    float circle = smoothstep(0.5, 0.16, dist);

    float ridge = smoothstep(-0.65, 1.0, vFold);
    float lit = clamp(vDiff * 0.96 + ridge * 0.14 + vFill * 0.08 + vFres * 0.08, 0.0, 1.25);

    // Dense engraved stipple across lit hemisphere fading to crisp scattered dots at terminator
    float keepProb = smoothstep(0.04, 0.72, lit) * 0.96 + 0.04;
    keepProb *= mix(0.24, 1.0, vFront);
    if (vSeed > keepProb) discard;

    // Color ramp across all 8 palettes (pure luminous white on black / India-ink on white in mono-raw)
    vec3 darkColor = mix(u_stop2, u_stop0, smoothstep(0.18, 0.85, lit));
    darkColor = mix(darkColor, u_ink, smoothstep(0.45, 0.98, lit) * 0.88);
    darkColor = mix(darkColor, u_accent, smoothstep(0.62, 1.05, vFres + ridge * 0.15) * 0.28);

    vec3 lightColor = mix(u_stop2, u_stop0, smoothstep(0.14, 0.78, lit));
    lightColor = mix(lightColor, u_ink, smoothstep(0.36, 0.92, lit) * 0.92);
    lightColor = mix(lightColor, u_accent, smoothstep(0.66, 1.08, vFres + ridge * 0.15) * 0.22);

    if (u_hasPolar > 0.5) {
      float polarMask = smoothstep(0.2, -0.85, vFold) * (1.0 - vDiff * 0.5);
      darkColor = mix(darkColor, u_polar, polarMask * 0.65);
      lightColor = mix(lightColor, u_polar, polarMask * 0.58);
    }

    vec3 color = mix(darkColor, lightColor, u_isLight);

    // Subtle crisp luminance pulse (preserved gently under reducedMotion)
    float luminanceBoost = 0.86 + u_energy * 0.12 + u_kick * 0.08 + u_onset * 0.05 + u_lumBoost * 0.12 + u_buildMix * 0.04 + u_dropMix * 0.04 - u_breakMix * 0.04;
    float airShimmer = 1.0 + vSpark * u_air * 0.14;

    float baseAlpha = mix(0.38, 0.98, clamp(lit * 0.92, 0.0, 1.0));
    float backFade = mix(0.18, 1.0, vFront);

    float alpha = circle * baseAlpha * backFade * luminanceBoost * airShimmer;
    gl_FragColor = vec4(color, clamp(alpha, 0.0, 0.98));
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
  uniform float u_swell;
  uniform float u_curlGain;

  varying float vFront;
  varying float vFold;
  varying float vHeight;

  ${CURL_DISPLACEMENT_GLSL}

  void main() {
    vec3 baseDir = normalize(position);
    float baseR = length(position);
    float foldVal = 0.0;
    vec3 displaced = computeSculpturePos(
      baseDir, baseR, u_time, u_sub, u_kick, u_mid, u_air, u_onset, u_energy, u_motion, u_swell, u_curlGain, foldVal
    );
    vec3 nObj = computeSculptureNormal(
      baseDir, baseR, displaced, u_time, u_sub, u_kick, u_mid, u_air, u_onset, u_energy, u_motion, u_swell, u_curlGain
    );

    vec4 worldPos = modelMatrix * vec4(displaced, 1.0);
    vec3 worldNormal = normalize(mat3(modelMatrix) * nObj);
    vec3 viewDir = normalize(cameraPosition - worldPos.xyz);

    vFront = smoothstep(-0.35, 0.55, dot(worldNormal, viewDir));
    vFold = foldVal;
    vHeight = baseDir.y;

    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const RIDGE_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 u_ink;
  uniform float u_energy;
  uniform float u_kick;
  uniform float u_lumBoost;
  uniform float u_breakMix;
  uniform float u_buildMix;
  uniform float u_dropMix;

  varying float vFront;
  varying float vFold;
  varying float vHeight;

  void main() {
    float crownBias = smoothstep(0.12, 0.92, vHeight);
    float ridge = smoothstep(-0.3, 1.0, vFold);
    float boost = 0.85 + u_energy * 0.16 + u_kick * 0.10 + u_lumBoost * 0.12 + u_buildMix * 0.05 + u_dropMix * 0.05 - u_breakMix * 0.05;
    float alpha = 0.16 * crownBias * mix(0.28, 1.0, vFront) * (0.72 + ridge * 0.42) * boost;
    gl_FragColor = vec4(u_ink, clamp(alpha, 0.0, 0.18));
  }
`;

const HALO_VERTEX_SHADER = /* glsl */ `
  attribute float aSeed;

  uniform float u_time;
  uniform float u_air;
  uniform float u_onset;
  uniform float u_energy;
  uniform float u_motion;
  uniform float u_swell;
  uniform float u_dpr;

  varying float vSeed;
  varying float vDepth;

  void main() {
    vSeed = aSeed;

    float expand = 1.0 + u_motion * (u_air * 0.095 + u_onset * 0.052 + u_energy * 0.028 + (u_swell - 1.0) * 0.45);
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
  uniform float u_lumBoost;
  uniform float u_breakMix;
  uniform float u_dropMix;

  varying float vSeed;
  varying float vDepth;

  void main() {
    float dist = length(gl_PointCoord - 0.5);
    if (dist > 0.5) discard;
    float circle = smoothstep(0.5, 0.18, dist);
    float twinkle = 0.65 + 0.35 * vSeed;
    float boost = 0.78 + u_energy * 0.22 + u_air * 0.22 + u_lumBoost * 0.12 + u_dropMix * 0.06 - u_breakMix * 0.06;
    float alpha = circle * 0.38 * twinkle * mix(0.45, 1.0, vDepth) * boost;
    gl_FragColor = vec4(u_ink, clamp(alpha, 0.0, 0.52));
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
  // Delicate curl-flow crown filaments concentrated near the upper silhouette (no heavy hoops)
  const rng = createRng(7712026);
  const totalVerts = ringCount * segments * 2;
  const positions = new Float32Array(totalVerts * 3);
  const r = 1.028;
  let ptr = 0;

  for (let strand = 0; strand < ringCount; strand++) {
    const baseAz = (strand / ringCount) * Math.PI * 2 + (rng() - 0.5) * 0.35;
    const basePol = 0.16 * Math.PI + (strand / ringCount) * 0.24 * Math.PI;
    const arcSpan = 0.85 + rng() * 0.7;
    const waveFreq = 3 + strand * 0.7;

    for (let seg = 0; seg < segments; seg++) {
      const t0 = seg / segments;
      const t1 = (seg + 1) / segments;
      const a0 = baseAz + (t0 - 0.5) * arcSpan;
      const a1 = baseAz + (t1 - 0.5) * arcSpan;
      const p0 = basePol + Math.sin(t0 * Math.PI * waveFreq) * 0.095;
      const p1 = basePol + Math.sin(t1 * Math.PI * waveFreq) * 0.095;

      positions[ptr++] = Math.cos(a0) * Math.sin(p0) * r;
      positions[ptr++] = Math.cos(p0) * r;
      positions[ptr++] = Math.sin(a0) * Math.sin(p0) * r;

      positions[ptr++] = Math.cos(a1) * Math.sin(p1) * r;
      positions[ptr++] = Math.cos(p1) * r;
      positions[ptr++] = Math.sin(a1) * Math.sin(p1) * r;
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
  const bg = new THREE.Color(tokens.bg);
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
    if (u.u_bg) u.u_bg.value.copy(bg);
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
    mode === 'light' ? 'rgba(10, 10, 12, 0.24)' : 'rgba(255, 255, 255, 0.22)';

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

    // Shared authoritative motion uniforms (driven directly by MotionFrame + fixed-step springs)
    const createSharedUniforms = () => ({
      u_time: { value: 1.2 },
      u_sub: { value: 0 },
      u_kick: { value: 0 },
      u_mid: { value: 0 },
      u_air: { value: 0 },
      u_onset: { value: 0 },
      u_energy: { value: 0.32 },
      u_motion: { value: reducedMotionRef.current ? 0.0 : 1.0 },
      u_swell: { value: 1.0 },
      u_curlGain: { value: 1.0 },
      u_lumBoost: { value: 0.0 },
      u_breakMix: { value: 0.0 },
      u_buildMix: { value: 0.0 },
      u_dropMix: { value: 0.0 },
      u_dpr: { value: initialDpr },
      u_isLight: { value: modeRef.current === 'light' ? 1.0 : 0.0 },
      u_hasPolar: { value: tokensRef.current.polarStop ? 1.0 : 0.0 },
      u_keyLight: { value: KEY_LIGHT_DIR.clone() },
      u_fillLight: { value: FILL_LIGHT_DIR.clone() },
      u_bg: { value: new THREE.Color(tokensRef.current.bg) },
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

    // Fixed-timestep (1/60s, maxSubSteps 4) springs & momentum (allocated once per mount)
    const stepper = new FixedTimestepStepper(1 / 60, 4);
    const swellSpring = new DampedSpring(1.0, 24, 8.6, 0.88, 1.25);
    const curlSpring = new DampedSpring(1.0, 14, 7.2, 0.5, 2.0);
    const tiltXSpring = new DampedSpring(0.14, 10, 6.4, -0.45, 0.65);
    const camZSpring = new DampedSpring(CAMERA_Z, 11, 6.8, 5.2, 7.2);
    const orbitSpin = new MomentumScalar(0.42, 2.2, 1.5);

    let stepFrame: Readonly<MotionFrame> = engine.getMotionFrame();
    let stepReduced = reducedMotionRef.current;
    let lastDriftTime = stepFrame.driftTime;
    let animTime = 1.2;

    const stepSimulation = (dt: number) => {
      swellSpring.snapshotPrev();
      curlSpring.snapshotPrev();
      tiltXSpring.snapshotPrev();
      camZSpring.snapshotPrev();
      orbitSpin.snapshotPrev();

      // Gentle swell on kicks (~5–7%) & larger swell on drops (~13–15%)
      const swellTarget = stepReduced
        ? 1.0
        : 1.0 +
          stepFrame.kickPulse * 0.058 +
          stepFrame.beatPulse * 0.022 +
          stepFrame.dropMix * 0.132 -
          stepFrame.breakdownMix * 0.036 +
          (stepFrame.idleBreath - 0.5) * 0.022;

      const curlTarget = stepReduced
        ? 1.0
        : 0.85 +
          stepFrame.energy * 0.35 +
          stepFrame.buildMix * 0.38 +
          stepFrame.dropMix * 0.55 -
          stepFrame.breakdownMix * 0.25;

      const tiltTarget = stepReduced
        ? 0.14
        : 0.14 +
          Math.sin(stepFrame.driftTime * 0.36) * (0.10 + stepFrame.energy * 0.05) +
          stepFrame.cameraSway * 0.05;

      const camZTarget = stepReduced
        ? CAMERA_Z
        : CAMERA_Z +
          stepFrame.breakdownMix * 0.42 -
          stepFrame.dropMix * 0.38 -
          stepFrame.buildMix * 0.14;

      const targetSpinSpeed = stepReduced
        ? 0
        : 0.075 +
          stepFrame.energy * 0.085 +
          stepFrame.midBody * 0.045 +
          stepFrame.buildMix * 0.07 +
          stepFrame.dropMix * 0.08 -
          stepFrame.breakdownMix * 0.035;

      swellSpring.step(swellTarget, dt);
      curlSpring.step(curlTarget, dt);
      tiltXSpring.step(tiltTarget, dt);
      camZSpring.step(camZTarget, dt);
      orbitSpin.step(targetSpinSpeed, dt);
    };

    const renderFrame = (frame: Readonly<MotionFrame>) => {
      const isReduced = reducedMotionRef.current;
      stepFrame = frame;
      stepReduced = isReduced;

      const deltaDrift = Math.max(0, Math.min(0.1, frame.driftTime - lastDriftTime));
      lastDriftTime = frame.driftTime;
      if (!isReduced) {
        animTime += deltaDrift;
      }

      const alpha = stepper.advance(frame.dtSec, stepSimulation);
      const swellVal = isReduced ? 1.0 : swellSpring.interpolated(alpha);
      const curlVal = isReduced ? 1.0 : curlSpring.interpolated(alpha);
      const tiltXVal = tiltXSpring.interpolated(alpha);
      const camZVal = camZSpring.interpolated(alpha);
      const orbitYVal = orbitSpin.interpolated(alpha);

      if (!isReduced) {
        orbitGroup.rotation.y = orbitYVal;
        orbitGroup.rotation.x = tiltXVal;
        camera.position.z = camZVal;
      } else {
        camera.position.z = CAMERA_Z;
      }

      const motionBlend = 1 - Math.exp(-frame.dtSec * 12);

      for (let i = 0; i < allMaterials.length; i++) {
        const u = allMaterials[i].uniforms;
        u.u_time.value = animTime;
        u.u_sub.value = frame.subWeight;
        u.u_kick.value = frame.kickPulse;
        u.u_mid.value = frame.midBody;
        u.u_air.value = frame.airShimmer;
        u.u_onset.value = frame.beatPulse;
        u.u_energy.value = frame.energy;
        u.u_motion.value = isReduced
          ? 0.0
          : u.u_motion.value + (1.0 - u.u_motion.value) * motionBlend;
        u.u_swell.value = swellVal;
        u.u_curlGain.value = curlVal;
        u.u_lumBoost.value = frame.luminanceBoost;
        u.u_breakMix.value = frame.breakdownMix;
        u.u_buildMix.value = frame.buildMix;
        u.u_dropMix.value = frame.dropMix;
      }

      renderer.render(scene, camera);
    };

    renderFrame(stepFrame);
    const unsubscribe = engine.subscribeMotion(renderFrame);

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
