import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import type { AudioEngine, MotionFrame } from '../audio/AudioEngine';
import {
  DampedSpring,
  EasedHit,
  FixedTimestepStepper,
  MomentumScalar,
} from '../motion/SpringPrimitives';
import {
  getPaletteTokens,
  type ColorMode,
  type PaletteId,
  type PaletteModeTokens,
} from '../theme/palettes';
import { fitVerticalFov, observeStageSize } from './stageSize';
import { DEFAULT_STUDY_TWEAKS, type SculptureTweaks } from './studyTweaks';

export interface Study04SculptureProps {
  engine: AudioEngine;
  paletteId: PaletteId;
  mode: ColorMode;
  reducedMotion: boolean;
  tweaks?: SculptureTweaks;
}

const CAMERA_FOV_DEG = 36;
const CAMERA_Z = 7.8;
const ROOT_TILT_Z = (-14 * Math.PI) / 180;
const STIPPLE_COUNT = 26_000;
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
    float uBass,
    float uMid,
    float uAir,
    float uOnset,
    float uEnergy,
    float uMotion,
    float uMicSilence,
    float uReactivity,
    float uBassPunch,
    float uCurlStrength,
    float uSwell,
    float uCurlGain,
    out float foldOut
  ) {
    float calmMask = 1.0 - uMicSilence;
    float activeMotion = uMotion * calmMask;
    float kickDrive = uKick * activeMotion;
    float bassDrive = uBass * uBassPunch * activeMotion;
    float midDrive = uMid * uReactivity * activeMotion;

    vec3 flowP = baseDir * (1.15 + midDrive * 0.24) + vec3(uTime * 0.16, -uTime * 0.12, uTime * 0.09);
    vec3 curl = sampleCurlField3D(flowP, uTime + kickDrive * 0.3 + bassDrive * 0.4);

    // Divergence-free tangential eddy (project curl onto sphere tangent plane)
    vec3 tangCurl = curl - baseDir * dot(curl, baseDir);

    float foldA = dot(curl, vec3(0.58, 0.52, 0.62));
    float foldB = 0.34 * sin(baseDir.x * 5.2 - baseDir.y * 4.4 + baseDir.z * 3.8 + uTime * 0.55 + uSub * activeMotion * 1.4);
    foldOut = (foldA + foldB * 0.4) * calmMask;

    // 3x reactivity + 5x bass curl displacement with travelling harmonic bass ripple
    float amp = (0.06 + activeMotion * ((uKick * 0.12 + uBass * 0.16 * uBassPunch) + (uMid * 0.09 + uAir * 0.06) * uReactivity)) * uCurlStrength * calmMask;
    amp = min(amp, 0.42);

    float bassRipple = sin(baseDir.y * 6.5 - uTime * 4.2 + baseDir.x * 2.5) * uBass * uBassPunch * 0.08 * activeMotion;
    float breathe = 1.0 + activeMotion * (uSub * 0.05 + uBass * 0.10 * uBassPunch + uOnset * 0.04 + uEnergy * 0.04 * uReactivity);
    float swellFactor = mix(1.0, uSwell, activeMotion);
    float radius = (baseR * breathe + (foldA + foldB) * amp + bassRipple) * swellFactor;

    // Tangential curl swirl gently capped so particles stay framed even at max sliders
    float curlMod = mix(1.0, clamp(uCurlGain, 0.0, 2.0), activeMotion);
    float swirlAmp = (0.04 + activeMotion * (uMid * 0.08 * uReactivity + uAir * 0.05 * uReactivity + uBass * 0.08 * uBassPunch)) * uCurlStrength * calmMask;
    swirlAmp = min(swirlAmp * mix(1.0, 0.65 + curlMod * 0.35, 0.5), 0.30);
    return baseDir * radius + tangCurl * swirlAmp;
  }

  vec3 computeSculptureNormal(
    vec3 baseDir,
    float baseR,
    vec3 centerPos,
    float uTime,
    float uSub,
    float uKick,
    float uBass,
    float uMid,
    float uAir,
    float uOnset,
    float uEnergy,
    float uMotion,
    float uMicSilence,
    float uReactivity,
    float uBassPunch,
    float uCurlStrength,
    float uSwell,
    float uCurlGain
  ) {
    // Pure smooth sphere normal in mic silence or reduced motion
    if (uMotion * (1.0 - uMicSilence) < 0.0005) return baseDir;

    vec3 upRef = abs(baseDir.y) > 0.96 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
    vec3 t1 = normalize(cross(upRef, baseDir));
    vec3 t2 = normalize(cross(baseDir, t1));
    float eps = 0.026;
    float dummy1 = 0.0;
    float dummy2 = 0.0;
    vec3 p1 = computeSculpturePos(
      normalize(baseDir + t1 * eps),
      baseR, uTime, uSub, uKick, uBass, uMid, uAir, uOnset, uEnergy,
      uMotion, uMicSilence, uReactivity, uBassPunch, uCurlStrength, uSwell, uCurlGain, dummy1
    );
    vec3 p2 = computeSculpturePos(
      normalize(baseDir + t2 * eps),
      baseR, uTime, uSub, uKick, uBass, uMid, uAir, uOnset, uEnergy,
      uMotion, uMicSilence, uReactivity, uBassPunch, uCurlStrength, uSwell, uCurlGain, dummy2
    );
    vec3 n = cross(p1 - centerPos, p2 - centerPos);
    float nLen = length(n);
    if (nLen < 0.00001) return baseDir;
    n /= nLen;
    if (dot(n, baseDir) < 0.0) n = -n;
    return n;
  }
`;

/** Share of a kick or bass hit that reaches fold depth, dot size and brightness, on top of the swell. */
const SHAPE_HIT_SHARE = 0.7;

const STIPPLE_VERTEX_SHADER = /* glsl */ `
  attribute float aSeed;
  attribute float aRing;

  uniform float u_time;
  uniform float u_sub;
  uniform float u_kick;
  uniform float u_bass;
  uniform float u_mid;
  uniform float u_air;
  uniform float u_onset;
  uniform float u_energy;
  uniform float u_motion;
  uniform float u_micSilence;
  uniform float u_reactivity;
  uniform float u_bassPunch;
  uniform float u_curlStrength;
  uniform float u_particleSize;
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
    float activeMotion = u_motion * (1.0 - u_micSilence);
    vec3 baseDir = normalize(position);
    float baseR = length(position);
    float foldVal = 0.0;
    vec3 displaced = computeSculpturePos(
      baseDir, baseR, u_time, u_sub, u_kick, u_bass, u_mid, u_air, u_onset, u_energy,
      u_motion, u_micSilence, u_reactivity, u_bassPunch, u_curlStrength, u_swell, u_curlGain, foldVal
    );
    vec3 nObj = computeSculptureNormal(
      baseDir, baseR, displaced, u_time, u_sub, u_kick, u_bass, u_mid, u_air, u_onset, u_energy,
      u_motion, u_micSilence, u_reactivity, u_bassPunch, u_curlStrength, u_swell, u_curlGain
    );

    // Air-band and bass micro-lift along surface normal (zero in mic silence)
    float spark = 0.5 + 0.5 * sin(u_time * 3.4 + aSeed * 62.8318);
    displaced += nObj * (spark * activeMotion * (u_air * 0.036 * u_reactivity + u_bass * 0.025 * u_bassPunch));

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
    float perspective = 7.4 / max(1.2, -mvPos.z);

    float ridgeWeight = smoothstep(-0.3, 1.05, foldVal);
    float basePx = mix(1.35, 2.55, aSeed * 0.52 + vDiff * 0.28 + ridgeWeight * 0.20);
    float lightScale = mix(1.0, 0.96, u_isLight);
    float energyBoost = 1.0 + activeMotion * (u_bass * 0.42 * u_bassPunch + u_air * spark * 0.28 * u_reactivity);

    gl_PointSize = clamp(basePx * lightScale * u_particleSize * energyBoost * perspective * u_dpr, 1.0 * u_dpr, 8.0 * u_dpr);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const STIPPLE_FRAGMENT_SHADER = /* glsl */ `
  uniform float u_time;
  uniform vec3 u_ink;
  uniform vec3 u_accent;
  uniform vec3 u_s0;
  uniform vec3 u_s1;
  uniform vec3 u_s2;
  uniform vec3 u_s3;
  uniform float u_isLight;
  uniform float u_isMono;
  uniform float u_colorRichness;
  uniform float u_reactivity;
  uniform float u_bassPunch;
  uniform float u_bass;
  uniform float u_micSilence;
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

  // Compact sRGB <-> Oklab perceptual color helpers
  vec3 srgbToLinear(vec3 c) {
    vec3 lo = c / 12.92;
    vec3 hi = pow(max((c + 0.055) / 1.055, vec3(0.0)), vec3(2.4));
    return mix(lo, hi, step(vec3(0.04045), c));
  }

  vec3 linearToSrgb(vec3 c) {
    c = max(c, vec3(0.0));
    vec3 lo = c * 12.92;
    vec3 hi = 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055;
    return mix(lo, hi, step(vec3(0.0031308), c));
  }

  vec3 srgbToOklab(vec3 srgb) {
    vec3 c = srgbToLinear(srgb);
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

  vec3 oklabToSrgb(vec3 lab) {
    float l_ = lab.x + 0.3963377774 * lab.y + 0.2158037573 * lab.z;
    float m_ = lab.x - 0.1055613458 * lab.y - 0.0638541728 * lab.z;
    float s_ = lab.x - 0.0894841775 * lab.y - 1.2914855480 * lab.z;
    float l = l_ * l_ * l_;
    float m = m_ * m_ * m_;
    float s = s_ * s_ * s_;
    vec3 lin = vec3(
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
    );
    return clamp(linearToSrgb(lin), 0.0, 1.0);
  }

  vec3 samplePaletteOklab(vec3 c0, vec3 c1, vec3 c2, vec3 c3, float t) {
    float x = clamp(t, 0.0, 1.0) * 3.0;
    vec3 res = vec3(0.0);
    if (x < 1.0) {
      res = mix(srgbToOklab(c0), srgbToOklab(c1), x);
    } else if (x < 2.0) {
      res = mix(srgbToOklab(c1), srgbToOklab(c2), x - 1.0);
    } else {
      res = mix(srgbToOklab(c2), srgbToOklab(c3), x - 2.0);
    }
    return res;
  }

  void main() {
    float dist = length(gl_PointCoord - 0.5);
    if (dist > 0.5) discard;
    float circle = smoothstep(0.5, 0.16, dist);

    float calmMask = 1.0 - u_micSilence;
    float ridge = smoothstep(-0.65, 1.0, vFold);
    float lit = clamp(vDiff * 0.96 + ridge * 0.18 * calmMask + vFill * 0.12 + vFres * 0.12, 0.0, 1.28);

    // Dense engraved stipple across lit hemisphere fading to crisp scattered dots at terminator
    float keepProb = smoothstep(0.04, 0.70, lit) * 0.96 + 0.04;
    keepProb *= mix(0.24, 1.0, vFront);
    if (vSeed > keepProb) discard;

    // Flowing perceptual gradient across latitude, fold depth, Fresnel rim, and time/bass
    float flowPhase = (u_time * 0.18 + u_bass * 0.35 * u_bassPunch) * mix(0.12, 1.0, calmMask);
    float gradArg = vRing * 0.52 + clamp(vFold * 0.42 + 0.36, 0.0, 0.85) * 0.58 * calmMask + vFres * 0.38 + flowPhase;
    float gradT = 0.5 - 0.5 * cos(gradArg * 6.2831853);

    vec3 palLab = samplePaletteOklab(u_s0, u_s1, u_s2, u_s3, gradT);

    // Vivid chromatic 4-stop fallback for grayscale palettes (#2A35FF -> #00E5FF -> #FF5A36 -> #FFC83D)
    float monoBlend = u_isMono * smoothstep(0.25, 1.1, u_colorRichness);
    if (monoBlend > 0.001) {
      vec3 vividLab = samplePaletteOklab(
        vec3(0.1647, 0.2078, 1.0000),
        vec3(0.0000, 0.8980, 1.0000),
        vec3(1.0000, 0.3529, 0.2118),
        vec3(1.0000, 0.7843, 0.2392),
        gradT
      );
      palLab = mix(palLab, vividLab, monoBlend);
    }

    // Luma-preserving saturation control (dialable back to mono at 0, vibrant by default at 1.3)
    float satScale = clamp(u_colorRichness, 0.0, 1.0) + max(0.0, u_colorRichness - 1.0) * 0.65;
    palLab.yz *= satScale;

    // Gentle lightness floor/ceiling so colors stay luminous on dark and crisp on light
    float chromaOn = smoothstep(0.0, 0.45, u_colorRichness);
    if (u_isLight > 0.5) {
      palLab.x = mix(palLab.x, clamp(palLab.x * 0.78, 0.26, 0.68), chromaOn);
    } else {
      palLab.x = mix(palLab.x, max(palLab.x, 0.50), max(monoBlend, chromaOn * 0.55));
    }

    vec3 color = oklabToSrgb(palLab);

    // Subtle ink anchoring when colorRichness is dialed near zero
    float inkAnchor = (1.0 - chromaOn) * 0.55;
    color = mix(color, mix(u_ink, u_accent, smoothstep(0.55, 1.0, vFres * 0.78 + ridge * 0.34)), inkAnchor);

    // Hot highlights along folds, Fresnel rim, and bass pulses
    float bassFlash = u_bass * u_bassPunch * calmMask;
    float foldHot = smoothstep(0.32, 1.02, ridge) * calmMask * (0.20 + bassFlash * 0.48);
    float rimGlow = vFres * (0.20 + u_air * 0.24 * u_reactivity * calmMask + bassFlash * 0.22);
    vec3 hotTint = mix(vec3(1.0, 0.96, 0.90), u_ink, u_isLight * 0.45);
    color = mix(color, hotTint, clamp((foldHot + rimGlow * 0.55) * mix(0.82, 0.32, u_isLight), 0.0, 0.72));

    // Luminance boost and air shimmer (softened peacefully in mic silence)
    float luminanceBoost = 0.88 + calmMask * (u_energy * 0.14 + u_kick * 0.08 + bassFlash * 0.16 + u_onset * 0.06 + u_lumBoost * 0.14 + u_buildMix * 0.05 + u_dropMix * 0.06 - u_breakMix * 0.04);
    float airShimmer = 1.0 + vSpark * u_air * 0.22 * u_reactivity * calmMask;

    float baseAlpha = mix(0.42, 0.98, clamp(lit * 0.92, 0.0, 1.0));
    float backFade = mix(0.20, 1.0, vFront);

    float alpha = circle * baseAlpha * backFade * luminanceBoost * airShimmer;
    gl_FragColor = vec4(color, clamp(alpha, 0.0, 0.98));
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

const _tmpColor = new THREE.Color();
const _tmpRgb = { r: 0, g: 0, b: 0 };

function writeSrgbUniform(uniform: { value: THREE.Color } | undefined, hex: string): void {
  if (!uniform) return;
  _tmpColor.set(hex).getRGB(_tmpRgb, THREE.SRGBColorSpace);
  uniform.value.setRGB(_tmpRgb.r, _tmpRgb.g, _tmpRgb.b);
}

function applyPaletteUniforms(
  materials: THREE.ShaderMaterial[],
  tokens: PaletteModeTokens,
  mode: ColorMode,
  paletteId: PaletteId
): void {
  const isLight = mode === 'light' ? 1.0 : 0.0;
  const isMono = paletteId === 'mono-raw' || paletteId === 'mono-mineral' ? 1.0 : 0.0;

  for (const mat of materials) {
    const u = mat.uniforms;
    writeSrgbUniform(u.u_bg, tokens.bg);
    writeSrgbUniform(u.u_ink, tokens.ink);
    writeSrgbUniform(u.u_accent, tokens.accent);
    writeSrgbUniform(u.u_s0, tokens.stops[0]);
    writeSrgbUniform(u.u_s1, tokens.stops[1]);
    writeSrgbUniform(u.u_s2, tokens.stops[2]);
    writeSrgbUniform(u.u_s3, tokens.stops[3]);
    if (u.u_isLight) u.u_isLight.value = isLight;
    if (u.u_isMono) u.u_isMono.value = isMono;
  }
}

function applyTweakUniforms(
  materials: THREE.ShaderMaterial[],
  tweaks: SculptureTweaks
): void {
  for (const mat of materials) {
    const u = mat.uniforms;
    if (u.u_reactivity) u.u_reactivity.value = tweaks.reactivity;
    if (u.u_bassPunch) u.u_bassPunch.value = tweaks.bassPunch;
    if (u.u_curlStrength) u.u_curlStrength.value = tweaks.curlStrength;
    if (u.u_particleSize) u.u_particleSize.value = tweaks.particleSize;
    if (u.u_colorRichness) u.u_colorRichness.value = tweaks.colorRichness;
  }
}

export function Study04Sculpture({
  engine,
  paletteId,
  mode,
  reducedMotion,
  tweaks = DEFAULT_STUDY_TWEAKS.sculpture,
}: Study04SculptureProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);

  const materialsRef = useRef<THREE.ShaderMaterial[]>([]);
  const reducedMotionRef = useRef(reducedMotion);
  const tweaksRef = useRef<SculptureTweaks>(tweaks);
  const tokens = useMemo(() => getPaletteTokens(paletteId, mode), [paletteId, mode]);
  const tokensRef = useRef(tokens);
  const modeRef = useRef(mode);
  const paletteIdRef = useRef(paletteId);

  useEffect(() => {
    reducedMotionRef.current = reducedMotion;
  }, [reducedMotion]);

  useEffect(() => {
    tweaksRef.current = tweaks;
    if (materialsRef.current.length > 0) {
      applyTweakUniforms(materialsRef.current, tweaks);
    }
  }, [tweaks]);

  useEffect(() => {
    tokensRef.current = tokens;
    modeRef.current = mode;
    paletteIdRef.current = paletteId;
    if (materialsRef.current.length > 0) {
      applyPaletteUniforms(materialsRef.current, tokens, mode, paletteId);
    }
  }, [tokens, mode, paletteId]);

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
      u_bass: { value: 0 },
      u_mid: { value: 0 },
      u_air: { value: 0 },
      u_onset: { value: 0 },
      u_energy: { value: 0.32 },
      u_motion: { value: reducedMotionRef.current ? 0.0 : 1.0 },
      u_micSilence: { value: 0.0 },
      u_reactivity: { value: tweaksRef.current.reactivity },
      u_bassPunch: { value: tweaksRef.current.bassPunch },
      u_curlStrength: { value: tweaksRef.current.curlStrength },
      u_particleSize: { value: tweaksRef.current.particleSize },
      u_colorRichness: { value: tweaksRef.current.colorRichness },
      u_swell: { value: 1.0 },
      u_curlGain: { value: 1.0 },
      u_lumBoost: { value: 0.0 },
      u_breakMix: { value: 0.0 },
      u_buildMix: { value: 0.0 },
      u_dropMix: { value: 0.0 },
      u_dpr: { value: initialDpr },
      u_isLight: { value: modeRef.current === 'light' ? 1.0 : 0.0 },
      u_isMono: {
        value:
          paletteIdRef.current === 'mono-raw' || paletteIdRef.current === 'mono-mineral'
            ? 1.0
            : 0.0,
      },
      u_keyLight: { value: KEY_LIGHT_DIR.clone() },
      u_fillLight: { value: FILL_LIGHT_DIR.clone() },
      u_bg: { value: new THREE.Color() },
      u_ink: { value: new THREE.Color() },
      u_accent: { value: new THREE.Color() },
      u_s0: { value: new THREE.Color() },
      u_s1: { value: new THREE.Color() },
      u_s2: { value: new THREE.Color() },
      u_s3: { value: new THREE.Color() },
    });

    // Main GPU Stipple Cloud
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

    const allMaterials = [stippleMat];
    materialsRef.current = allMaterials;
    applyPaletteUniforms(allMaterials, tokensRef.current, modeRef.current, paletteIdRef.current);
    applyTweakUniforms(allMaterials, tweaksRef.current);

    const resize = () => {
      const width = container.clientWidth;
      const height = container.clientHeight;
      if (width <= 0 || height <= 0) return;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      renderer.setPixelRatio(dpr);
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.fov = fitVerticalFov(CAMERA_FOV_DEG, camera.aspect, 0.8);
      camera.updateProjectionMatrix();

      for (const mat of allMaterials) {
        mat.uniforms.u_dpr.value = dpr;
      }
      // Resizing clears the canvas; redraw now so it never flashes blank
      renderer.render(scene, camera);
    };

    resize();
    const unobserveSize = observeStageSize(container, resize);

    const handleContextLost = (event: Event) => {
      event.preventDefault();
    };
    renderer.domElement.addEventListener('webglcontextlost', handleContextLost, false);

    // Fixed-timestep (1/60s, maxSubSteps 4) springs & momentum (allocated once per mount)
    const stepper = new FixedTimestepStepper(1 / 60, 4);
    const swellSpring = new DampedSpring(1.0, 260, 30, 0.84, 1.3);
    const curlSpring = new DampedSpring(1.0, 14, 7.2, 0.0, 2.6);
    const tiltXSpring = new DampedSpring(0.14, 12, 6.2, -0.58, 0.78);
    const camZSpring = new DampedSpring(CAMERA_Z, 12, 6.8, 6.5, 9.0);
    // Hits swell and settle; the raw envelopes made the whole cloud jolt
    const kickHit = new EasedHit();
    const bassHit = new EasedHit();
    const snareHit = new EasedHit();
    const hatHit = new EasedHit();
    const orbitSpin = new MomentumScalar(0.42, 2.8, 2.2);

    let stepFrame: Readonly<MotionFrame> = engine.getMotionFrame();
    let stepReduced = reducedMotionRef.current;
    let stepTweaks: SculptureTweaks = tweaksRef.current;
    let lastDriftTime = stepFrame.driftTime;
    let animTime = 1.2;

    const stepSimulation = (dt: number) => {
      swellSpring.snapshotPrev();
      curlSpring.snapshotPrev();
      tiltXSpring.snapshotPrev();
      camZSpring.snapshotPrev();
      orbitSpin.snapshotPrev();

      const micActive = 1 - stepFrame.micSilenceMix;
      const reactMul = stepTweaks.reactivity;
      const bassMul = stepTweaks.bassPunch;
      const curlMul = stepTweaks.curlStrength;
      const spinMul = stepTweaks.spinSpeed;

      // 5x bass swell (easing smoothly back to 1.0 in mic silence, framed cleanly)
      const rawSwell =
        1.0 +
        (bassHit.value * 0.08 +
          kickHit.value * 0.09 +
          stepFrame.subWeight * 0.04) *
          bassMul +
        stepFrame.dropMix * 0.10 -
        stepFrame.breakdownMix * 0.05 +
        (stepFrame.idleBreath - 0.5) * 0.03 * reactMul;
      const swellTarget = stepReduced ? 1.0 : 1.0 + (rawSwell - 1.0) * micActive;

      // Curl gain scales with curlStrength & eases to 0.0 in mic silence
      const rawCurl =
        (0.85 +
          stepFrame.energy * 0.45 * reactMul +
          bassHit.value * 0.32 * bassMul +
          stepFrame.buildMix * 0.42 +
          stepFrame.dropMix * 0.62 -
          stepFrame.breakdownMix * 0.22) *
        curlMul;
      const curlTarget = stepReduced ? 0.0 : rawCurl * micActive;

      // Lively tilt sway (easing back to 0.14 in mic silence)
      const rawTilt =
        0.14 +
        Math.sin(stepFrame.driftTime * 0.52) *
          (0.16 + stepFrame.energy * 0.12 * reactMul ) +
        stepFrame.cameraSway * 0.14 * reactMul;
      const tiltTarget = stepReduced ? 0.14 : 0.14 + (rawTilt - 0.14) * micActive;

      // Dynamic camera Z breath (easing back to CAMERA_Z in mic silence)
      const rawCamZ =
        CAMERA_Z +
        stepFrame.breakdownMix * 0.48 -
        stepFrame.dropMix * 0.55 -
        stepFrame.buildMix * 0.20 -
        bassHit.value * 0.2 * bassMul;
      const camZTarget = stepReduced ? CAMERA_Z : CAMERA_Z + (rawCamZ - CAMERA_Z) * micActive;

      // Boosted orbit spin speed (easing smoothly to 0 in mic silence)
      const targetSpinSpeed = stepReduced
        ? 0
        : (0.22 +
            stepFrame.energy * 0.42 * reactMul +
            stepFrame.midBody * 0.25 * reactMul +
            stepFrame.buildMix * 0.20 +
            stepFrame.dropMix * 0.24 -
            stepFrame.breakdownMix * 0.08) *
          spinMul *
          micActive;

      swellSpring.step(swellTarget, dt);
      curlSpring.step(curlTarget, dt);
      tiltXSpring.step(tiltTarget, dt);
      camZSpring.step(camZTarget, dt);
      orbitSpin.step(targetSpinSpeed, dt);
    };

    const renderFrame = (frame: Readonly<MotionFrame>) => {
      const isReduced = reducedMotionRef.current;
      const currentTweaks = tweaksRef.current;
      const micActive = 1 - frame.micSilenceMix;
      stepFrame = frame;
      stepReduced = isReduced;
      stepTweaks = currentTweaks;

      const deltaDrift = Math.max(0, Math.min(0.1, frame.driftTime - lastDriftTime));
      lastDriftTime = frame.driftTime;
      if (!isReduced) {
        animTime +=
          deltaDrift *
          (1.0 + frame.energy * 0.8) *
          micActive;
      }

      kickHit.step(frame.kickPulse, frame.dtMs);
      bassHit.step(frame.bassPunch, frame.dtMs);
      snareHit.step(frame.snarePulse, frame.dtMs);
      hatHit.step(frame.hatPulse, frame.dtMs);

      const alpha = stepper.advance(frame.dtSec, stepSimulation);
      const swellVal = isReduced ? 1.0 : swellSpring.interpolated(alpha);
      const curlVal = isReduced ? 0.0 : curlSpring.interpolated(alpha);
      const tiltXVal = tiltXSpring.interpolated(alpha);
      const camZVal = camZSpring.interpolated(alpha);
      const orbitYVal = orbitSpin.interpolated(alpha);

      if (!isReduced) {
        orbitGroup.rotation.y = orbitYVal;
        orbitGroup.rotation.x = tiltXVal;
        camera.position.z = camZVal;
      } else {
        orbitGroup.rotation.x = 0.14;
        camera.position.z = CAMERA_Z;
      }

      const motionBlend = 1 - Math.exp(-frame.dtSec * 12);

      for (let i = 0; i < allMaterials.length; i++) {
        const u = allMaterials[i].uniforms;
        u.u_time.value = animTime;
        u.u_sub.value = frame.subWeight;
        u.u_kick.value = kickHit.value * SHAPE_HIT_SHARE;
        u.u_bass.value = bassHit.value * SHAPE_HIT_SHARE;
        u.u_mid.value = Math.max(frame.midBody, snareHit.value * 0.7);
        u.u_air.value = Math.max(frame.airShimmer, hatHit.value * 0.7);
        u.u_onset.value = frame.beatPulse;
        u.u_energy.value = frame.energy;
        u.u_motion.value = isReduced
          ? 0.0
          : u.u_motion.value + (1.0 - u.u_motion.value) * motionBlend;
        u.u_micSilence.value = frame.micSilenceMix;
        u.u_reactivity.value = currentTweaks.reactivity;
        u.u_bassPunch.value = currentTweaks.bassPunch;
        u.u_curlStrength.value = currentTweaks.curlStrength;
        u.u_particleSize.value = currentTweaks.particleSize;
        u.u_colorRichness.value = currentTweaks.colorRichness;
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
      unobserveSize();
      renderer.domElement.removeEventListener('webglcontextlost', handleContextLost, false);

      materialsRef.current = [];
      stippleGeo.dispose();
      stippleMat.dispose();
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
    />
  );
}

export default Study04Sculpture;
