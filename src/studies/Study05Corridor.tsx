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
  getVisualStops,
  type ColorMode,
  type PaletteId,
  type PaletteModeTokens,
} from '../theme/palettes';
import {
  CorridorPath,
  PhraseBendScheduler,
  createCorridorSample,
  type CorridorSample,
} from './corridorPath';
import type { CorridorShape } from './studies';
import {
  DEFAULT_STUDY_TWEAKS,
  type CubeTweaks,
  type CylinderTweaks,
} from './studyTweaks';

type AnyCorridorTweaks = CubeTweaks | CylinderTweaks;

export interface Study05CorridorProps {
  engine: AudioEngine;
  paletteId: PaletteId;
  mode: ColorMode;
  reducedMotion: boolean;
  corridorShape: CorridorShape;
  tweaks?: AnyCorridorTweaks;
}

/* ==========================================================================
   Shared Architectural Constants (endless curving wireframe into exp2 fog)
   ========================================================================== */
const BAY_COUNT = 17;
const BAY_SPACING = 4.0;
const VISIBLE_BAYS = BAY_COUNT - 1; // 16
const RAIL_D_START = -4.0;
const TUNNEL_DEPTH = 64.0;
const RAIL_SPAN = 68.0; // covers d in [-4, +64]
const RAIL_SEGMENTS = 56;
const FOG_DENSITY = 0.044;
const VANISH_DEPTH = 62.0;
const CAMERA_FOV = 54;
const CAMERA_Z = 0.4;

// Mode A: Rectangular tunnel
const CUBE_W = 10.6;
const CUBE_H = 6.2;
const CUBE_SECTORS = 4;

// Mode B: Elliptical cylindrical bore
const CYL_RING_SEGMENTS = 64;
const CYL_SECTORS = 8;

// Batched wireframe cell geometry
const CELL_Z_SEGS = 4;
const CELL_CUBE_V_SEGS = 1;
const CELL_CYL_V_SEGS = 8;
const CELL_INSET = 1.0;

// World-anchored cell field pool sizes
const MAX_CELL_ENTRIES = 96;
const MAX_CELL_RUNNERS = 10;
const MAX_ALPHA_STEP_DELTA = 0.34;

/** How strongly travel speed follows the live bass; it averages out to the base speed. */
const SURGE = 2.4;

/** Share of tile brightness that comes and goes with the kick. */
const TILE_KICK_SHARE = 0.55;

/** Mids open the room by up to this share of its size, measured against their own recent average. */
const ROOM_SWELL = 0.1;
const ROOM_SWELL_GAIN = 0.6;
const MID_AVERAGE_SEC = 4;
/** The tunnel draws in through a build and opens out on the drop. */
const BUILD_LENGTH = -0.12;
const DROP_LENGTH = 0.2;

interface Study05Telemetry {
  shape: CorridorShape;
  scrollDistance: number;
  speed: number;
  curvScale: number;
  bankRad: number;
  bayMinD: number;
  bayMaxD: number;
  bayRecycleCount: number;
  activeCellCount: number;
  totalCellsCount: number;
  cellLitEvents: number;
  cellRecycleCount: number;
  maxCellAlphaDelta: number;
  vanishX: number;
  vanishY: number;
  vanishZ: number;
  phraseBendCount: number;
  dropBendCount: number;
  calmIdle: number;
  reducedMotion: boolean;
  hasEndWall: false;
  hasPanels: false;
  hasFloorSpill: false;
  hasDashedRails: false;
  hasReticle: false;
  hasVoidGlow: false;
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

vec3 samplePalette(float t, vec3 s0, vec3 s1, vec3 s2, vec3 s3, vec3 s4) {
  float x = clamp(t, 0.0, 1.0) * 4.0;
  vec3 a = linearToOklab(srgbToLinear(s0));
  vec3 b = linearToOklab(srgbToLinear(s1));
  vec3 c = linearToOklab(srgbToLinear(s2));
  vec3 d = linearToOklab(srgbToLinear(s3));
  vec3 e = linearToOklab(srgbToLinear(s4));

  vec3 lab;
  if (x < 1.0) {
    lab = mix(a, b, smoothstep(0.0, 1.0, x));
  } else if (x < 2.0) {
    lab = mix(b, c, smoothstep(0.0, 1.0, x - 1.0));
  } else if (x < 3.0) {
    lab = mix(c, d, smoothstep(0.0, 1.0, x - 2.0));
  } else {
    lab = mix(d, e, smoothstep(0.0, 1.0, x - 3.0));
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
   Shader: Single-Draw-Call Batched Wireframe Cell Mesh
   ========================================================================== */
const CELL_VERT = /* glsl */ `
attribute float aAlpha;
attribute float aColorT;

varying vec2 vUv;
varying float vAlpha;
varying float vColorT;
varying float vViewZ;

void main() {
  vUv = uv;
  vAlpha = aAlpha;
  vColorT = aColorT;
  vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
  vViewZ = -mvPos.z;
  gl_Position = projectionMatrix * mvPos;
}
`;

const CELL_FRAG = /* glsl */ `
uniform vec3 u_s0;
uniform vec3 u_s1;
uniform vec3 u_s2;
uniform vec3 u_s3;
uniform vec3 u_s4;
uniform vec3 u_fogColor;
uniform float u_fogDensity;
uniform float u_isLight;
uniform float u_tileOpacity;
uniform float u_bass;
uniform float u_kickLight;

varying vec2 vUv;
varying float vAlpha;
varying float vColorT;
varying float vViewZ;

${GLSL_OKLAB}

void main() {
  float edge = smoothstep(0.0, 0.008, vUv.x) * smoothstep(1.0, 0.992, vUv.x) * smoothstep(0.0, 0.008, vUv.y) * smoothstep(1.0, 0.992, vUv.y);
  float gradSum = vColorT + vUv.x * 0.36 + vUv.y * 0.24;
  float gradT = 1.0 - abs(mod(gradSum, 2.0) - 1.0);
  vec3 col = samplePalette(gradT, u_s0, u_s1, u_s2, u_s3, u_s4);
  float sheen = 0.96 + 0.04 * sin(vUv.x * 3.14159) * sin(vUv.y * 3.14159) + u_bass * 0.04;
  col = clamp(col * sheen, 0.0, 1.0);
  float nearFade = smoothstep(0.3, 2.6, vViewZ);
  float litMix = clamp(vAlpha * u_tileOpacity * u_kickLight * edge * nearFade, 0.0, 1.0);
  vec3 surfaceCol = mix(u_fogColor, col, litMix);
  vec3 finalCol = applyExp2Fog(surfaceCol, u_fogColor, u_fogDensity, vViewZ);
  gl_FragColor = vec4(finalCol, 1.0);
}
`;

/* ==========================================================================
   World-Anchored Rhythm Cell Field (Pre-Allocated, Zero Per-Frame GC)
   ========================================================================== */
interface CellEntry {
  active: boolean;
  worldBay: number;
  sector: number;
  alpha: number;
  targetAlpha: number;
  colorT: number;
  ageSec: number;
  holdSec: number;
  fadeInTau: number;
  fadeOutTau: number;
}

interface CellRunner {
  active: boolean;
  worldBay: number;
  sector: number;
  colorT: number;
  energy: number;
  stepsLeft: number;
  stepTimer: number;
  stepInterval: number;
}

class CorridorCellField {
  private readonly entries: CellEntry[] = [];
  private readonly runners: CellRunner[] = [];
  private rngState = 0x9e3779b9;
  private prevHitPulse = 0;
  private timeSinceTrigger = 0.5;
  private silenceTimer = 0;
  private beatCounter = 0;
  private baseColorT = 0.18;
  private maxLitLimit = 12;

  public sectors: number;
  public gridAlpha: Float32Array;
  public gridColorT: Float32Array;
  public activeCellCount = 0;
  public cellLitEvents = 0;
  public cellRecycleCount = 0;
  public maxCellAlphaDelta = 0;

  constructor(initialSectors: number) {
    for (let i = 0; i < MAX_CELL_ENTRIES; i++) {
      this.entries.push({
        active: false,
        worldBay: 0,
        sector: 0,
        alpha: 0,
        targetAlpha: 0,
        colorT: 0,
        ageSec: 0,
        holdSec: 1,
        fadeInTau: 0.14,
        fadeOutTau: 0.85,
      });
    }
    for (let i = 0; i < MAX_CELL_RUNNERS; i++) {
      this.runners.push({
        active: false,
        worldBay: 0,
        sector: 0,
        colorT: 0,
        energy: 0,
        stepsLeft: 0,
        stepTimer: 0,
        stepInterval: 0.3,
      });
    }
    this.sectors = initialSectors;
    this.gridAlpha = new Float32Array(VISIBLE_BAYS * initialSectors);
    this.gridColorT = new Float32Array(VISIBLE_BAYS * initialSectors);
  }

  private rand(): number {
    let x = this.rngState;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rngState = x >>> 0;
    return this.rngState / 4294967296;
  }

  public reset(sectors: number, baseBay: number): void {
    for (let i = 0; i < MAX_CELL_ENTRIES; i++) {
      this.entries[i].active = false;
      this.entries[i].alpha = 0;
      this.entries[i].targetAlpha = 0;
    }
    for (let i = 0; i < MAX_CELL_RUNNERS; i++) {
      this.runners[i].active = false;
    }
    if (this.sectors !== sectors) {
      this.sectors = sectors;
      this.gridAlpha = new Float32Array(VISIBLE_BAYS * sectors);
      this.gridColorT = new Float32Array(VISIBLE_BAYS * sectors);
    } else {
      this.gridAlpha.fill(0);
      this.gridColorT.fill(0);
    }
    this.rngState = 0x9e3779b9;
    this.prevHitPulse = 0;
    this.timeSinceTrigger = 0.5;
    this.silenceTimer = 0;
    this.beatCounter = 0;
    this.baseColorT = 0.18;
    this.maxLitLimit = sectors === CUBE_SECTORS ? 12 : 20;
    this.activeCellCount = 0;
    this.cellLitEvents = 0;
    this.cellRecycleCount = 0;
    this.maxCellAlphaDelta = 0;
    this.seedInitial(baseBay, sectors);
  }

  public seedInitial(baseBay: number, sectors: number): void {
    this.maxLitLimit = sectors === CUBE_SECTORS ? 12 : 20;
    const sA = sectors > 4 ? 2 : 1;
    const sB = sectors > 4 ? 6 : 3;
    this.spawnCell(baseBay + 3, sA, 1.0, 0.22, 1.8, 0.08, 0.62, sectors, 0.9);
    this.spawnCell(baseBay + 6, sB, 0.92, 0.64, 2.0, 0.08, 0.62, sectors, 0.78);
    this.scatter(baseBay, sectors);
  }

  private countActiveLit(): number {
    let count = 0;
    for (let i = 0; i < MAX_CELL_ENTRIES; i++) {
      const e = this.entries[i];
      if (e.active && e.targetAlpha > 0.04 && e.ageSec < e.holdSec) {
        count++;
      }
    }
    return count;
  }

  private findEntry(worldBay: number, sector: number): CellEntry | null {
    for (let i = 0; i < MAX_CELL_ENTRIES; i++) {
      const e = this.entries[i];
      if (e.active && e.worldBay === worldBay && e.sector === sector) {
        return e;
      }
    }
    return null;
  }

  private spawnCell(
    worldBay: number,
    sector: number,
    targetAlpha: number,
    colorT: number,
    holdSec: number,
    fadeInTau: number,
    fadeOutTau: number,
    sectors: number,
    initialAlpha = 0
  ): boolean {
    const clampedSector = ((sector % sectors) + sectors) % sectors;
    const existing = this.findEntry(worldBay, clampedSector);
    if (existing) {
      existing.targetAlpha = Math.max(existing.alpha, targetAlpha);
      existing.colorT = ((colorT % 1) + 1) % 1;
      existing.ageSec = 0;
      existing.holdSec = holdSec;
      existing.fadeInTau = fadeInTau;
      existing.fadeOutTau = fadeOutTau;
      this.cellLitEvents++;
      return true;
    }

    const maxLit = this.maxLitLimit;
    if (this.countActiveLit() >= maxLit) return false;

    for (let i = 0; i < MAX_CELL_ENTRIES; i++) {
      const e = this.entries[i];
      if (!e.active) {
        e.active = true;
        e.worldBay = worldBay;
        e.sector = clampedSector;
        e.alpha = initialAlpha;
        e.targetAlpha = targetAlpha;
        e.colorT = ((colorT % 1) + 1) % 1;
        e.ageSec = 0;
        e.holdSec = holdSec;
        e.fadeInTau = fadeInTau;
        e.fadeOutTau = fadeOutTau;
        this.cellLitEvents++;
        return true;
      }
    }
    return false;
  }

  private launchRunner(
    worldBay: number,
    sector: number,
    colorT: number,
    energy: number,
    stepsLeft: number,
    stepInterval: number
  ): void {
    for (let i = 0; i < MAX_CELL_RUNNERS; i++) {
      const r = this.runners[i];
      if (!r.active) {
        r.active = true;
        r.worldBay = worldBay;
        r.sector = sector;
        r.colorT = ((colorT % 1) + 1) % 1;
        r.energy = energy;
        r.stepsLeft = stepsLeft;
        r.stepTimer = stepInterval;
        r.stepInterval = stepInterval;
        return;
      }
    }
  }

  public update(
    dtSec: number,
    frame: Readonly<MotionFrame>,
    sNow: number,
    shape: CorridorShape,
    rm: boolean,
    densityMul = 1.0
  ): void {
    if (dtSec <= 0) return;

    const sectors = shape === 'cube' ? CUBE_SECTORS : CYL_SECTORS;
    const baseBay = Math.floor(sNow / BAY_SPACING);
    const micSilent = frame.micSilenceMix > 0.35;
    const isQuiet = !frame.playing || frame.calmIdle >= 0.65 || rm;

    this.maxLitLimit =
      shape === 'cube'
        ? finiteClamp(Math.round(12 * densityMul), 2, 22, 12)
        : finiteClamp(Math.round(20 * densityMul), 3, 36, 20);

    // 1. Smooth exponential ease on every active entry with clamped delta
    for (let i = 0; i < MAX_CELL_ENTRIES; i++) {
      const e = this.entries[i];
      if (!e.active) continue;

      e.ageSec += dtSec;
      const fadingOut = micSilent || e.ageSec >= e.holdSec;
      const goal = fadingOut ? 0 : e.targetAlpha;
      const tau = micSilent ? 0.45 : fadingOut ? e.fadeOutTau : e.fadeInTau;
      const k = 1 - Math.exp(-dtSec / Math.max(0.01, tau));
      const rawNext = e.alpha + (goal - e.alpha) * k;
      let delta = rawNext - e.alpha;
      if (delta > MAX_ALPHA_STEP_DELTA) delta = MAX_ALPHA_STEP_DELTA;
      else if (delta < -MAX_ALPHA_STEP_DELTA) delta = -MAX_ALPHA_STEP_DELTA;
      e.alpha = finiteClamp(e.alpha + delta, 0, 1, 0);

      const absDelta = Math.abs(delta);
      if (absDelta > this.maxCellAlphaDelta) {
        this.maxCellAlphaDelta = absDelta;
      }

      if (e.worldBay < baseBay - 1 || (fadingOut && e.alpha < 0.004)) {
        e.active = false;
        e.alpha = 0;
        e.targetAlpha = 0;
        this.cellRecycleCount++;
      }
    }

    // Mic-silence resting state: suppress ALL new spawns & runners and clear active tunnel
    if (micSilent) {
      for (let i = 0; i < MAX_CELL_RUNNERS; i++) {
        this.runners[i].active = false;
      }
      this.prevHitPulse = frame.hitPulse;
      return;
    }

    // 2. Step active wave runners into the distance
    const maxRunnerBay = baseBay + 15;
    for (let i = 0; i < MAX_CELL_RUNNERS; i++) {
      const r = this.runners[i];
      if (!r.active) continue;

      r.stepTimer -= dtSec;
      if (r.stepTimer <= 0) {
        r.worldBay += r.energy > 0.55 ? 2 : 1;
        if (r.worldBay > maxRunnerBay) {
          r.active = false;
          continue;
        }
        r.colorT = (r.colorT + 0.085) % 1;
        r.energy *= 0.90;
        this.spawnCell(
          r.worldBay,
          r.sector,
          Math.min(1.0, r.energy),
          r.colorT,
          isQuiet ? 1.55 : 0.90,
          isQuiet ? 0.24 : 0.08,
          isQuiet ? 0.85 : 0.62,
          sectors
        );
        r.stepsLeft--;
        if (r.stepsLeft <= 0 || r.energy < 0.08) {
          r.active = false;
        } else {
          r.stepTimer = r.stepInterval;
        }
      }
    }

    // 3. Each kick lights tiles; without kicks a faint tile drifts by now and then
    this.timeSinceTrigger += dtSec;
    this.silenceTimer += dtSec;

    const kickEdge = frame.hitPulse > 0.2 && this.prevHitPulse <= 0.2;
    const kickTriggered = kickEdge && this.timeSinceTrigger >= 0.30;

    this.prevHitPulse = frame.hitPulse;

    if (!isQuiet && frame.kickPresence > 0.3) {
      if (kickTriggered) {
        this.timeSinceTrigger = 0;
        this.silenceTimer = 0;
        this.beatCounter++;

        let count = 0;
        let alphaBase = 1.0;
        let holdSec = 0.95;
        // Techno lights evenly spaced tiles on one ring; house and rave scatter them
        const ring = frame.technoMix > 0.5;

        if (frame.breakdownMix > 0.5) {
          if (this.beatCounter % 2 === 0) {
            count = Math.max(1, Math.round(1 * densityMul));
            alphaBase = 0.72;
            holdSec = 1.25;
          }
        } else if (frame.dropMix > 0.5) {
          const base =
            shape === 'cube'
              ? 3 + (this.rand() < 0.5 ? 0 : 1)
              : 4 + (this.rand() < 0.5 ? 0 : 2);
          count = Math.max(1, Math.round(base * densityMul));
          alphaBase = 1.0;
          holdSec = 0.90;
        } else if (frame.buildMix > 0.5) {
          const base = shape === 'cube' ? 2 : 3;
          count = Math.max(1, Math.round(base * densityMul));
          alphaBase = 1.0;
          holdSec = 0.85;
        } else {
          const base =
            shape === 'cube'
              ? 1 + (this.rand() < 0.5 ? 0 : 1)
              : 2 + (this.rand() < 0.45 ? 1 : 0);
          count = Math.max(1, Math.round(base * densityMul));
          alphaBase = 1.0;
          holdSec = 0.95;
        }

        count = Math.max(1, Math.round(count * (1 + frame.raveMix * 0.4)));
        holdSec *= 1 + frame.houseMix * 0.25 - frame.technoMix * 0.25 - frame.raveMix * 0.15;
        const fadeIn = 0.03 + frame.houseMix * 0.05;
        const ringBay = baseBay + 2;
        const ringStart = this.beatCounter % sectors;
        const ringStep = shape === 'cube' ? 2 : 3;
        if (ring) count = Math.floor(sectors / ringStep);

        const runnerCap = ring ? count : 1;
        let launched = 0;

        for (let c = 0; c < count; c++) {
          const bayOffset = 1 + Math.floor(this.rand() * 3); // near enough to see: baseBay + 1 .. + 3
          const bay = ring ? ringBay : baseBay + bayOffset;
          const sector = ring
            ? (ringStart + c * ringStep) % sectors
            : Math.floor(this.rand() * sectors);
          const colorT = (this.baseColorT + (ring ? 0 : c * 0.11)) % 1;

          const spawned = this.spawnCell(
            bay,
            sector,
            alphaBase,
            colorT,
            holdSec,
            fadeIn,
            0.62,
            sectors
          );
          if (spawned && launched < runnerCap) {
            const stepInterval = finiteClamp(
              (60 / Math.max(60, frame.bpm)) * 0.48,
              0.16,
              0.36,
              0.24
            );
            const stepsLeft = this.rand() < 0.5 ? 5 : 6;
            this.launchRunner(bay, sector, colorT, alphaBase, stepsLeft, stepInterval);
            launched++;
          }
        }

        this.baseColorT = (this.baseColorT + 0.06 + this.rand() * 0.05) % 1;
      }
    } else if (this.silenceTimer >= 2.2) {
      this.silenceTimer = 0;
      const bay = baseBay + 3 + Math.floor(this.rand() * 4); // baseBay + 3 .. baseBay + 6
      const sector = Math.floor(this.rand() * sectors);
      const colorT = this.baseColorT;
      if (this.spawnCell(bay, sector, 0.62, colorT, 1.5, 0.18, 0.62, sectors)) {
        this.launchRunner(bay, sector, colorT, 0.62, 3, 0.50);
      }
      this.baseColorT = (this.baseColorT + 0.07) % 1;
    }
  }

  public scatter(baseBay: number, sectors: number): void {
    this.gridAlpha.fill(0);
    this.gridColorT.fill(0);

    for (let i = 0; i < MAX_CELL_ENTRIES; i++) {
      const e = this.entries[i];
      if (!e.active) continue;
      const relBay = e.worldBay - baseBay;
      if (relBay < 0 || relBay >= VISIBLE_BAYS) continue;
      if (e.sector < 0 || e.sector >= sectors) continue;
      const idx = relBay * sectors + e.sector;
      if (e.alpha > this.gridAlpha[idx]) {
        this.gridAlpha[idx] = e.alpha;
        this.gridColorT[idx] = e.colorT;
      }
    }

    let count = 0;
    const total = VISIBLE_BAYS * sectors;
    for (let i = 0; i < total; i++) {
      if (this.gridAlpha[i] > 0.04) count++;
    }
    this.activeCellCount = count;
  }
}

/* ==========================================================================
   Procedural Wireframe + Batched Cell Rig
   ========================================================================== */
interface CorridorRig {
  shape: CorridorShape;
  sectors: number;
  totalCellsCount: number;
  group: THREE.Group;
  disposables: {
    geometries: THREE.BufferGeometry[];
    materials: THREE.Material[];
  };
  primaryLineMat: THREE.LineBasicMaterial;
  cellMat: THREE.ShaderMaterial;
  bayRecycleCount: number;
  bayMinD: number;
  bayMaxD: number;
  updateGeometry: (
    sNow: number,
    path: CorridorPath,
    gridAlpha: Float32Array,
    gridColorT: Float32Array,
    dimA: number,
    dimB: number,
    lengthScale: number
  ) => void;
}

function createCellUniforms(tokens: PaletteModeTokens, stops: readonly string[], isLight: boolean) {
  return {
    u_s0: { value: hexToSrgbVec3(stops[0], new THREE.Vector3()) },
    u_s1: { value: hexToSrgbVec3(stops[1], new THREE.Vector3()) },
    u_s2: { value: hexToSrgbVec3(stops[2], new THREE.Vector3()) },
    u_s3: { value: hexToSrgbVec3(stops[3], new THREE.Vector3()) },
    u_s4: { value: hexToSrgbVec3(stops[4], new THREE.Vector3()) },
    u_fogColor: { value: hexToSrgbVec3(tokens.bg, new THREE.Vector3()) },
    u_fogDensity: { value: FOG_DENSITY },
    u_isLight: { value: isLight ? 1 : 0 },
    u_tileOpacity: { value: 1.0 },
    u_bass: { value: 0.0 },
    u_kickLight: { value: 1.0 },
  };
}

function buildBatchedCellsGeometry(
  totalCells: number,
  zSegs: number,
  vSegs: number
): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  const vertsPerCell = (zSegs + 1) * (vSegs + 1);
  const totalVerts = totalCells * vertsPerCell;

  const positions = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const aAlpha = new Float32Array(totalVerts);
  const aColorT = new Float32Array(totalVerts);
  const indices = new Uint16Array(totalCells * zSegs * vSegs * 6);

  let uvPtr = 0;
  let idxPtr = 0;
  const stride = vSegs + 1;

  for (let c = 0; c < totalCells; c++) {
    const baseVert = c * vertsPerCell;
    for (let iz = 0; iz <= zSegs; iz++) {
      const u = iz / zSegs;
      for (let iv = 0; iv <= vSegs; iv++) {
        const v = iv / vSegs;
        uvs[uvPtr++] = u;
        uvs[uvPtr++] = v;
      }
    }
    for (let iz = 0; iz < zSegs; iz++) {
      for (let iv = 0; iv < vSegs; iv++) {
        const a = baseVert + iz * stride + iv;
        const b = a + 1;
        const d0 = a + stride;
        const d1 = d0 + 1;
        indices[idxPtr++] = a;
        indices[idxPtr++] = d0;
        indices[idxPtr++] = b;
        indices[idxPtr++] = b;
        indices[idxPtr++] = d0;
        indices[idxPtr++] = d1;
      }
    }
  }

  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setAttribute('aAlpha', new THREE.BufferAttribute(aAlpha, 1));
  geo.setAttribute('aColorT', new THREE.BufferAttribute(aColorT, 1));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  return geo;
}

function createCorridorRig(
  shape: CorridorShape,
  tokens: PaletteModeTokens,
  stops: readonly string[],
  isLight: boolean,
  wireOpacity: number
): CorridorRig {
  const group = new THREE.Group();
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];

  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    geometries.push(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    materials.push(m);
    return m;
  };

  const primaryLineMat = trackMat(
    new THREE.LineBasicMaterial({
      color: new THREE.Color(tokens.ink),
      transparent: true,
      opacity: wireOpacity,
      depthTest: true,
      depthWrite: false,
    })
  );

  const cellMat = trackMat(
    new THREE.ShaderMaterial({
      vertexShader: CELL_VERT,
      fragmentShader: CELL_FRAG,
      uniforms: createCellUniforms(tokens, stops, isLight),
      transparent: false,
      depthWrite: true,
      depthTest: true,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
      side: THREE.DoubleSide,
      fog: false,
    })
  );

  const smp = createCorridorSample();
  const sliceSamples: CorridorSample[] = [];
  for (let iz = 0; iz <= CELL_Z_SEGS; iz++) {
    sliceSamples.push(createCorridorSample());
  }

  const rigState = {
    prevBaseBay: NaN,
    bayRecycleCount: 0,
    bayMinD: 0,
    bayMaxD: TUNNEL_DEPTH,
  };

  const trackBayRecycle = (baseBay: number) => {
    if (Number.isNaN(rigState.prevBaseBay)) {
      rigState.prevBaseBay = baseBay;
      return;
    }
    if (baseBay > rigState.prevBaseBay) {
      rigState.bayRecycleCount += baseBay - rigState.prevBaseBay;
      rigState.prevBaseBay = baseBay;
    } else if (baseBay < rigState.prevBaseBay) {
      rigState.prevBaseBay = baseBay;
    }
  };

  if (shape === 'cube') {
    /* ------------------------------------------------------------------------
       Mode A: Rectangular Wireframe Corridor (17 bays + 4 solid rails + 64 cells)
       ------------------------------------------------------------------------ */
    const sectors = CUBE_SECTORS;
    const totalCellsCount = VISIBLE_BAYS * sectors;
    const vertsPerCell = (CELL_Z_SEGS + 1) * (CELL_CUBE_V_SEGS + 1);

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

    const cellsGeo = trackGeo(
      buildBatchedCellsGeometry(totalCellsCount, CELL_Z_SEGS, CELL_CUBE_V_SEGS)
    );
    const cellsMesh = new THREE.Mesh(cellsGeo, cellMat);
    cellsMesh.frustumCulled = false;
    cellsMesh.renderOrder = 3;
    group.add(cellsMesh);

    const updateGeometry = (
      sNow: number,
      path: CorridorPath,
      gridAlpha: Float32Array,
      gridColorT: Float32Array,
      dimA: number,
      dimB: number,
      lengthScale: number
    ) => {
      const baseBay = Math.floor(sNow / BAY_SPACING);
      trackBayRecycle(baseBay);

      const hw = finiteClamp(dimA, 4.0, 20.0, CUBE_W) * 0.5;
      const hh = finiteClamp(dimB, 3.0, 14.0, CUBE_H) * 0.5;
      const lScale = finiteClamp(lengthScale, 0.35, 2.2, 1.0);
      const inHW = hw * CELL_INSET;
      const inHH = hh * CELL_INSET;

      // 1. 17 rectangular bay rings
      const bayAttr = baysGeo.getAttribute('position') as THREE.BufferAttribute;
      const bp = bayAttr.array as Float32Array;
      let ptr = 0;
      let bMin = Infinity;
      let bMax = -Infinity;

      for (let i = 0; i < BAY_COUNT; i++) {
        const d = ((baseBay + i) * BAY_SPACING - sNow) * lScale;
        if (d < bMin) bMin = d;
        if (d > bMax) bMax = d;
        path.sampleFrame(d, smp);

        const rxw = smp.rx * hw;
        const ryw = smp.ry * hw;
        const rzw = smp.rz * hw;
        const uxh = smp.ux * hh;
        const uyh = smp.uy * hh;
        const uzh = smp.uz * hh;

        const tlx = smp.px - rxw + uxh, tly = smp.py - ryw + uyh, tlz = smp.pz - rzw + uzh;
        const trx = smp.px + rxw + uxh, try_ = smp.py + ryw + uyh, trz = smp.pz + rzw + uzh;
        const brx = smp.px + rxw - uxh, bry = smp.py + ryw - uyh, brz = smp.pz + rzw - uzh;
        const blx = smp.px - rxw - uxh, bly = smp.py - ryw - uyh, blz = smp.pz - rzw - uzh;

        bp[ptr++] = tlx; bp[ptr++] = tly; bp[ptr++] = tlz;
        bp[ptr++] = trx; bp[ptr++] = try_; bp[ptr++] = trz;
        bp[ptr++] = trx; bp[ptr++] = try_; bp[ptr++] = trz;
        bp[ptr++] = brx; bp[ptr++] = bry; bp[ptr++] = brz;
        bp[ptr++] = brx; bp[ptr++] = bry; bp[ptr++] = brz;
        bp[ptr++] = blx; bp[ptr++] = bly; bp[ptr++] = blz;
        bp[ptr++] = blx; bp[ptr++] = bly; bp[ptr++] = blz;
        bp[ptr++] = tlx; bp[ptr++] = tly; bp[ptr++] = tlz;
      }
      bayAttr.needsUpdate = true;
      rigState.bayMinD = bMin;
      rigState.bayMaxD = bMax;

      // 2. 4 solid corner rails
      const solidAttr = solidRailsGeo.getAttribute('position') as THREE.BufferAttribute;
      const sp = solidAttr.array as Float32Array;
      ptr = 0;
      for (let c = 0; c < 4; c++) {
        const ox = c === 0 || c === 3 ? -hw : hw;
        const oy = c === 0 || c === 1 ? hh : -hh;
        for (let s = 0; s < RAIL_SEGMENTS; s++) {
          const d0 = (RAIL_D_START + (s / RAIL_SEGMENTS) * RAIL_SPAN) * lScale;
          path.sampleFrame(d0, smp);
          sp[ptr++] = smp.px + smp.rx * ox + smp.ux * oy;
          sp[ptr++] = smp.py + smp.ry * ox + smp.uy * oy;
          sp[ptr++] = smp.pz + smp.rz * ox + smp.uz * oy;

          const d1 = (RAIL_D_START + ((s + 1) / RAIL_SEGMENTS) * RAIL_SPAN) * lScale;
          path.sampleFrame(d1, smp);
          sp[ptr++] = smp.px + smp.rx * ox + smp.ux * oy;
          sp[ptr++] = smp.py + smp.ry * ox + smp.uy * oy;
          sp[ptr++] = smp.pz + smp.rz * ox + smp.uz * oy;
        }
      }
      solidAttr.needsUpdate = true;

      // 3. Single-draw-call batched cell quads (curved along spine via CELL_Z_SEGS = 4)
      const cellPosAttr = cellsGeo.getAttribute('position') as THREE.BufferAttribute;
      const cellAlphaAttr = cellsGeo.getAttribute('aAlpha') as THREE.BufferAttribute;
      const cellColorTAttr = cellsGeo.getAttribute('aColorT') as THREE.BufferAttribute;
      const cp = cellPosAttr.array as Float32Array;
      const ca = cellAlphaAttr.array as Float32Array;
      const cc = cellColorTAttr.array as Float32Array;
      const scaledBaySpacing = BAY_SPACING * lScale;

      for (let bi = 0; bi < VISIBLE_BAYS; bi++) {
        const dBay = ((baseBay + bi) * BAY_SPACING - sNow) * lScale;
        for (let iz = 0; iz <= CELL_Z_SEGS; iz++) {
          path.sampleFrame(dBay + (iz / CELL_Z_SEGS) * scaledBaySpacing, sliceSamples[iz]);
        }

        for (let sec = 0; sec < sectors; sec++) {
          const cellIdx = bi * sectors + sec;
          const alphaVal = gridAlpha[cellIdx] ?? 0;
          const colorVal = gridColorT[cellIdx] ?? 0;
          // 0: top TL->TR, 1: right TR->BR, 2: bottom BR->BL, 3: left BL->TL
          let x0: number, y0: number, x1: number, y1: number;
          if (sec === 0) {
            x0 = -inHW; y0 = inHH; x1 = inHW; y1 = inHH;
          } else if (sec === 1) {
            x0 = inHW; y0 = inHH; x1 = inHW; y1 = -inHH;
          } else if (sec === 2) {
            x0 = inHW; y0 = -inHH; x1 = -inHW; y1 = -inHH;
          } else {
            x0 = -inHW; y0 = -inHH; x1 = -inHW; y1 = inHH;
          }

          let vBase = cellIdx * vertsPerCell;
          let pPtr = vBase * 3;
          for (let iz = 0; iz <= CELL_Z_SEGS; iz++) {
            const fs = sliceSamples[iz];
            cp[pPtr++] = fs.px + fs.rx * x0 + fs.ux * y0;
            cp[pPtr++] = fs.py + fs.ry * x0 + fs.uy * y0;
            cp[pPtr++] = fs.pz + fs.rz * x0 + fs.uz * y0;
            ca[vBase] = alphaVal;
            cc[vBase] = colorVal;
            vBase++;

            cp[pPtr++] = fs.px + fs.rx * x1 + fs.ux * y1;
            cp[pPtr++] = fs.py + fs.ry * x1 + fs.uy * y1;
            cp[pPtr++] = fs.pz + fs.rz * x1 + fs.uz * y1;
            ca[vBase] = alphaVal;
            cc[vBase] = colorVal;
            vBase++;
          }
        }
      }
      cellPosAttr.needsUpdate = true;
      cellAlphaAttr.needsUpdate = true;
      cellColorTAttr.needsUpdate = true;
    };

    return {
      shape,
      sectors,
      totalCellsCount,
      group,
      disposables: { geometries, materials },
      primaryLineMat,
      cellMat,
      get bayRecycleCount() {
        return rigState.bayRecycleCount;
      },
      get bayMinD() {
        return rigState.bayMinD;
      },
      get bayMaxD() {
        return rigState.bayMaxD;
      },
      updateGeometry,
    };
  }

  /* --------------------------------------------------------------------------
     Mode B: Elliptical Wireframe Cylinder (17 rings + 8 solid rails + 128 cells)
     -------------------------------------------------------------------------- */
  const sectors = CYL_SECTORS;
  const totalCellsCount = VISIBLE_BAYS * sectors;
  const vertsPerCell = (CELL_Z_SEGS + 1) * (CELL_CYL_V_SEGS + 1);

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
    new THREE.BufferAttribute(new Float32Array(CYL_SECTORS * RAIL_SEGMENTS * 2 * 3), 3)
  );
  const solidRailsLines = new THREE.LineSegments(solidRailsGeo, primaryLineMat);
  solidRailsLines.frustumCulled = false;
  solidRailsLines.renderOrder = 5;
  group.add(solidRailsLines);

  const cellsGeo = trackGeo(
    buildBatchedCellsGeometry(totalCellsCount, CELL_Z_SEGS, CELL_CYL_V_SEGS)
  );
  const cellsMesh = new THREE.Mesh(cellsGeo, cellMat);
  cellsMesh.frustumCulled = false;
  cellsMesh.renderOrder = 3;
  group.add(cellsMesh);

  // Precompute unit-circle ring trig once (scaled dynamically by radius)
  const ringCos = new Float32Array(CYL_RING_SEGMENTS);
  const ringSin = new Float32Array(CYL_RING_SEGMENTS);
  for (let s = 0; s < CYL_RING_SEGMENTS; s++) {
    const a = (s / CYL_RING_SEGMENTS) * Math.PI * 2;
    ringCos[s] = Math.cos(a);
    ringSin[s] = -Math.sin(a);
  }

  // Precompute unit rail trig and curved arc trig per sector once
  const railCos = new Float32Array(CYL_SECTORS);
  const railSin = new Float32Array(CYL_SECTORS);
  const arcPtsPerSector = CELL_CYL_V_SEGS + 1;
  const arcCos = new Float32Array(CYL_SECTORS * arcPtsPerSector);
  const arcSin = new Float32Array(CYL_SECTORS * arcPtsPerSector);
  const sectorStepAngle = (2 * Math.PI) / CYL_SECTORS;
  for (let g = 0; g < CYL_SECTORS; g++) {
    const a0 = g * sectorStepAngle;
    railCos[g] = Math.cos(a0);
    railSin[g] = -Math.sin(a0);
    for (let iv = 0; iv <= CELL_CYL_V_SEGS; iv++) {
      const a = a0 + (iv / CELL_CYL_V_SEGS) * sectorStepAngle;
      const idx = g * arcPtsPerSector + iv;
      arcCos[idx] = Math.cos(a);
      arcSin[idx] = -Math.sin(a);
    }
  }

  const updateGeometry = (
    sNow: number,
    path: CorridorPath,
    gridAlpha: Float32Array,
    gridColorT: Float32Array,
    dimA: number,
    _dimB: number,
    lengthScale: number
  ) => {
    const baseBay = Math.floor(sNow / BAY_SPACING);
    trackBayRecycle(baseBay);

    const rad = finiteClamp(dimA, 2.0, 10.0, 5.0);
    const rx = rad * 1.08;
    const ry = rad * 0.84;
    const inRx = rx * CELL_INSET;
    const inRy = ry * CELL_INSET;
    const lScale = finiteClamp(lengthScale, 0.35, 2.2, 1.0);

    // 1. 17 elliptical bay rings
    const bayAttr = baysGeo.getAttribute('position') as THREE.BufferAttribute;
    const bp = bayAttr.array as Float32Array;
    let ptr = 0;
    let bMin = Infinity;
    let bMax = -Infinity;

    for (let i = 0; i < BAY_COUNT; i++) {
      const d = ((baseBay + i) * BAY_SPACING - sNow) * lScale;
      if (d < bMin) bMin = d;
      if (d > bMax) bMax = d;
      path.sampleFrame(d, smp);

      for (let s = 0; s < CYL_RING_SEGMENTS; s++) {
        const sNext = (s + 1) % CYL_RING_SEGMENTS;
        const ox0 = ringCos[s] * rx;
        const oy0 = ringSin[s] * ry;
        const ox1 = ringCos[sNext] * rx;
        const oy1 = ringSin[sNext] * ry;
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

    // 2. 8 solid longitudinal generator rails
    const solidAttr = solidRailsGeo.getAttribute('position') as THREE.BufferAttribute;
    const sp = solidAttr.array as Float32Array;
    ptr = 0;
    for (let g = 0; g < CYL_SECTORS; g++) {
      const ox = railCos[g] * rx;
      const oy = railSin[g] * ry;
      for (let s = 0; s < RAIL_SEGMENTS; s++) {
        const d0 = (RAIL_D_START + (s / RAIL_SEGMENTS) * RAIL_SPAN) * lScale;
        path.sampleFrame(d0, smp);
        sp[ptr++] = smp.px + smp.rx * ox + smp.ux * oy;
        sp[ptr++] = smp.py + smp.ry * ox + smp.uy * oy;
        sp[ptr++] = smp.pz + smp.rz * ox + smp.uz * oy;

        const d1 = (RAIL_D_START + ((s + 1) / RAIL_SEGMENTS) * RAIL_SPAN) * lScale;
        path.sampleFrame(d1, smp);
        sp[ptr++] = smp.px + smp.rx * ox + smp.ux * oy;
        sp[ptr++] = smp.py + smp.ry * ox + smp.uy * oy;
        sp[ptr++] = smp.pz + smp.rz * ox + smp.uz * oy;
      }
    }
    solidAttr.needsUpdate = true;

    // 3. Single-draw-call batched curved arc cells
    const cellPosAttr = cellsGeo.getAttribute('position') as THREE.BufferAttribute;
    const cellAlphaAttr = cellsGeo.getAttribute('aAlpha') as THREE.BufferAttribute;
    const cellColorTAttr = cellsGeo.getAttribute('aColorT') as THREE.BufferAttribute;
    const cp = cellPosAttr.array as Float32Array;
    const ca = cellAlphaAttr.array as Float32Array;
    const cc = cellColorTAttr.array as Float32Array;
    const scaledBaySpacing = BAY_SPACING * lScale;

    for (let bi = 0; bi < VISIBLE_BAYS; bi++) {
      const dBay = ((baseBay + bi) * BAY_SPACING - sNow) * lScale;
      for (let iz = 0; iz <= CELL_Z_SEGS; iz++) {
        path.sampleFrame(dBay + (iz / CELL_Z_SEGS) * scaledBaySpacing, sliceSamples[iz]);
      }

      for (let sec = 0; sec < sectors; sec++) {
        const cellIdx = bi * sectors + sec;
        const alphaVal = gridAlpha[cellIdx] ?? 0;
        const colorVal = gridColorT[cellIdx] ?? 0;
        const arcBase = sec * arcPtsPerSector;

        let vBase = cellIdx * vertsPerCell;
        let pPtr = vBase * 3;
        for (let iz = 0; iz <= CELL_Z_SEGS; iz++) {
          const fs = sliceSamples[iz];
          for (let iv = 0; iv <= CELL_CYL_V_SEGS; iv++) {
            const ox = arcCos[arcBase + iv] * inRx;
            const oy = arcSin[arcBase + iv] * inRy;
            cp[pPtr++] = fs.px + fs.rx * ox + fs.ux * oy;
            cp[pPtr++] = fs.py + fs.ry * ox + fs.uy * oy;
            cp[pPtr++] = fs.pz + fs.rz * ox + fs.uz * oy;
            ca[vBase] = alphaVal;
            cc[vBase] = colorVal;
            vBase++;
          }
        }
      }
    }
    cellPosAttr.needsUpdate = true;
    cellAlphaAttr.needsUpdate = true;
    cellColorTAttr.needsUpdate = true;
  };

  return {
    shape,
    sectors,
    totalCellsCount,
    group,
    disposables: { geometries, materials },
    primaryLineMat,
    cellMat,
    get bayRecycleCount() {
      return rigState.bayRecycleCount;
    },
    get bayMinD() {
      return rigState.bayMinD;
    },
    get bayMaxD() {
      return rigState.bayMaxD;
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
  stops: readonly string[],
  isLight: boolean,
  wireOpacity: number
): void {
  rig.primaryLineMat.color.set(tokens.ink);
  rig.primaryLineMat.opacity = wireOpacity;

  const u = rig.cellMat.uniforms;
  hexToSrgbVec3(stops[0], u.u_s0.value as THREE.Vector3);
  hexToSrgbVec3(stops[1], u.u_s1.value as THREE.Vector3);
  hexToSrgbVec3(stops[2], u.u_s2.value as THREE.Vector3);
  hexToSrgbVec3(stops[3], u.u_s3.value as THREE.Vector3);
  hexToSrgbVec3(stops[4], u.u_s4.value as THREE.Vector3);
  hexToSrgbVec3(tokens.bg, u.u_fogColor.value as THREE.Vector3);
  u.u_isLight.value = isLight ? 1 : 0;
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
  tweaks,
}: Study05CorridorProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const rigRef = useRef<CorridorRig | null>(null);

  const resolvedTweaks =
    tweaks ??
    (corridorShape === 'cylinder'
      ? DEFAULT_STUDY_TWEAKS.cylinder
      : DEFAULT_STUDY_TWEAKS.corridor);

  const paletteRef = useRef<PaletteId>(paletteId);
  const modeRef = useRef<ColorMode>(mode);
  const reducedMotionRef = useRef<boolean>(reducedMotion);
  const tweaksRef = useRef<AnyCorridorTweaks>(resolvedTweaks);

  paletteRef.current = paletteId;
  modeRef.current = mode;
  reducedMotionRef.current = reducedMotion;
  tweaksRef.current = resolvedTweaks;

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

    const camera = new THREE.PerspectiveCamera(CAMERA_FOV, 1, 0.1, 220);
    camera.position.set(0, 0, CAMERA_Z);
    camera.rotation.set(0, 0, 0);

    let width = Math.max(1, container.clientWidth);
    let height = Math.max(1, container.clientHeight);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();

    // Build initial rig (synced cleanly by shape effect as well)
    const initialWireOpacity = finiteClamp(tweaksRef.current.wireOpacity, 0.05, 0.9, 0.28);
    const initialRig = createCorridorRig(corridorShape, tokens, getVisualStops(paletteRef.current, modeRef.current), isLight, initialWireOpacity);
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

    // Living 3D path, phrase bend scheduler, cell field, and fixed-timestep springs (zero allocs)
    const path = new CorridorPath();
    const phraseScheduler = new PhraseBendScheduler();
    const cellField = new CorridorCellField(initialRig.sectors);
    cellField.seedInitial(0, initialRig.sectors);

    const stepper = new FixedTimestepStepper(1 / 60, 4);
    const scrollMomentum = new MomentumScalar(0, 2.2, 28.0);
    const curvScaleSpring = new DampedSpring(
      finiteClamp(tweaksRef.current.curveIntensity, 0, 4.5, 1.0),
      5.2,
      4.6,
      0.0,
      6.0
    );
    const bankSpring = new DampedSpring(0, 6.0, 5.2, -0.28, 0.28);
    const camZSpring = new DampedSpring(CAMERA_Z, 10, 6.8, -0.6, 1.4);
    const roomSpring = new DampedSpring(1, 12, 6.9, 1 - ROOM_SWELL, 1 + ROOM_SWELL);
    const lengthSpring = new DampedSpring(1, 3, 3.5, 0.8, 1.3);
    let midAverage = 0.3;

    let prevTs = 0;
    let activeFrame: Readonly<MotionFrame> | null = null;
    let activeRm = false;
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
      bayRecycleCount: 0,
      activeCellCount: cellField.activeCellCount,
      totalCellsCount: initialRig.totalCellsCount,
      cellLitEvents: cellField.cellLitEvents,
      cellRecycleCount: 0,
      maxCellAlphaDelta: 0,
      vanishX: 0,
      vanishY: 0,
      vanishZ: -VANISH_DEPTH,
      phraseBendCount: 0,
      dropBendCount: 0,
      calmIdle: 0,
      reducedMotion: false,
      hasEndWall: false,
      hasPanels: false,
      hasFloorSpill: false,
      hasDashedRails: false,
      hasReticle: false,
      hasVoidGlow: false,
    };
    win.__SONIC_STUDY05__ = telemetry;

    const stepSimulation = (dtSec: number) => {
      const frame = activeFrame;
      const rig = rigRef.current;
      if (!frame || !rig) return;

      const t = tweaksRef.current;
      const speedMul = finiteClamp(t.speed, 0.25, 2.5, 1.0);
      const bassMul = finiteClamp(t.bassPunch, 0, 2.5, 1.0);
      const curveMul = finiteClamp(t.curveIntensity, 0, 4.5, 1.0);
      const bankMul = finiteClamp(t.bankAmount, 0, 2.0, 1.0);
      const densityMul = finiteClamp(t.tileDensity, 0.2, 2.0, 1.0);
      const micActive = finiteClamp(1 - frame.micSilenceMix, 0, 1, 1);

      scrollMomentum.snapshotPrev();
      curvScaleSpring.snapshotPrev();
      bankSpring.snapshotPrev();
      camZSpring.snapshotPrev();
      roomSpring.snapshotPrev();
      lengthSpring.snapshotPrev();

      midAverage += (frame.midBody - midAverage) * (1 - Math.exp(-dtSec / MID_AVERAGE_SEC));

      if (activeRm) {
        // Reduced motion: slow calm endless drift, nearly straight path, zero banking
        scrollMomentum.step(1.05 * speedMul * micActive, dtSec, 2.2);
        curvScaleSpring.step(0.12 * curveMul * micActive, dtSec);
        bankSpring.step(0, dtSec);
        camZSpring.step(CAMERA_Z, dtSec);
        roomSpring.step(1, dtSec);
        lengthSpring.step(1, dtSec);
        path.pruneExpired(scrollMomentum.value);
      } else {
        // 1. Forward speed (faster cube/cylinder + 5x bass thrust, glides to 0 in mic silence)
        const isSilent = !frame.playing || frame.calmIdle > 0.5;
        let targetSpeed: number;
        if (isSilent) {
          targetSpeed = 2.35;
        } else {
          // About one bay per beat, surging whenever the live bass rises
          const surgeDepth = 1 - frame.houseMix * 0.45;
          const surge = Math.max(0.35, 1 + frame.push * SURGE * Math.min(1, bassMul) * surgeDepth);
          const grooveSpeed = BAY_SPACING * (frame.bpm / 60) * surge;
          targetSpeed = 2.35 * frame.calmIdle + grooveSpeed * (1 - frame.calmIdle);
          targetSpeed = targetSpeed * (1 - frame.breakdownMix) + 3.0 * frame.breakdownMix;
          targetSpeed += frame.buildMix * (1.4 + frame.sceneTension * 1.6);
          targetSpeed += frame.dropMix * 3.2;
        }
        targetSpeed *= speedMul;
        if (targetSpeed < 1.5 * speedMul) targetSpeed = 1.5 * speedMul;
        targetSpeed *= micActive;
        // Respond fast enough to feel each surge while kicks are present, glide otherwise
        const response = 2.2 + 22 * (1 - frame.calmIdle);
        scrollMomentum.step(targetSpeed, dtSec, response);

        // 2. Curvature: deep bass bends the tunnel (straightens completely to 0 in mic silence)
        let targetCurv = isSilent
          ? 0.78
          : (0.82 + frame.subWeight * bassMul) *
              (1 - frame.calmIdle) +
            0.78 * frame.calmIdle;
        targetCurv = targetCurv * (1 - frame.breakdownMix) + 0.68 * frame.breakdownMix;
        targetCurv += frame.buildMix * (0.24 + frame.sceneTension * 0.18);
        targetCurv += frame.dropMix * 0.28;
        // House sweeps, techno drives nearly straight, rave winds tighter
        targetCurv *= 1 + frame.houseMix * 0.15 - frame.technoMix * 0.5 + frame.raveMix * 0.25;
        targetCurv *= curveMul * micActive;
        curvScaleSpring.step(targetCurv, dtSec);

        // 3. Phrase & drop bends attached to distance travelled
        if (micActive > 0.05) {
          phraseScheduler.update(dtSec, frame, scrollMomentum.value, path);
        }
        path.pruneExpired(scrollMomentum.value);

        // 4. Camera banking tied to curvature at camera position
        const targetBank = finiteClamp(
          -path.cameraCurvatureX * scrollMomentum.velocity * 2.1 * bankMul * micActive,
          -0.28,
          0.28,
          0
        );
        bankSpring.step(targetBank, dtSec);

        // 5. Camera leans in gently with the sub
        const targetCamZ =
          CAMERA_Z +
          (frame.breakdownMix * 0.38 -
            frame.buildMix * 0.22 -
            frame.dropMix * 0.38 -
            frame.subWeight * 0.45 * bassMul -
            frame.cameraZoom * 0.08) *
            micActive;
        camZSpring.step(targetCamZ, dtSec);

        // 6. Mids open the room; builds and drops change its length
        const swell = finiteClamp(
          (frame.midBody - midAverage) * ROOM_SWELL_GAIN,
          -ROOM_SWELL,
          ROOM_SWELL,
          0
        );
        roomSpring.step(1 + swell * micActive * (1 - frame.calmIdle), dtSec);
        lengthSpring.step(
          1 + (frame.buildMix * BUILD_LENGTH + frame.dropMix * DROP_LENGTH) * micActive,
          dtSec
        );
      }

      if (cellField.sectors !== rig.sectors) {
        cellField.reset(rig.sectors, Math.floor(scrollMomentum.value / BAY_SPACING));
      }
      cellField.update(dtSec, frame, scrollMomentum.value, rig.shape, activeRm, densityMul);
    };

    const renderFrame = (frame: Readonly<MotionFrame>) => {
      const rig = rigRef.current;
      if (!rig) return;

      const t = tweaksRef.current;
      const bassMul = finiteClamp(t.bassPunch, 0, 2.5, 1.0);
      const tileOpacity = finiteClamp(t.tileOpacity, 0.1, 1.0, 1.0);
      const wireOpacity = finiteClamp(t.wireOpacity, 0.05, 0.9, 0.28);

      const rawDt =
        prevTs > 0 && frame.timestamp > prevTs
          ? Math.min(0.05, (frame.timestamp - prevTs) / 1000)
          : 0;
      prevTs = frame.timestamp;

      const rm = reducedMotionRef.current;
      activeFrame = frame;
      activeRm = rm;

      const alpha = stepper.advance(rawDt, stepSimulation);
      const scrollZ = scrollMomentum.interpolated(alpha);
      const curvScale = curvScaleSpring.interpolated(alpha);
      const bankRad = rm ? 0 : bankSpring.interpolated(alpha);
      const camZ = rm ? CAMERA_Z : camZSpring.interpolated(alpha);

      const roomSwell = rm ? 1 : roomSpring.interpolated(alpha);
      const lengthSwell = rm ? 1 : lengthSpring.interpolated(alpha);

      const lengthScale = finiteClamp(((t.length ?? 4.0) / 4.0) * lengthSwell, 0.35, 2.2, 1.0);
      const dynFogDensity = finiteClamp(FOG_DENSITY / lengthScale, 0.018, 0.075, FOG_DENSITY);
      const dimA =
        rig.shape === 'cube'
          ? finiteClamp((t as CubeTweaks).width ?? CUBE_W, 4.0, 20.0, CUBE_W)
          : finiteClamp(((t as CylinderTweaks).radius ?? 5.0) * roomSwell, 2.0, 10.0, 5.0);
      const dimB =
        rig.shape === 'cube'
          ? finiteClamp(((t as CubeTweaks).height ?? CUBE_H) * roomSwell, 3.0, 14.0, CUBE_H)
          : 0;

      rig.primaryLineMat.opacity = wireOpacity;
      rig.cellMat.uniforms.u_tileOpacity.value = tileOpacity;
      rig.cellMat.uniforms.u_bass.value = finiteClamp(frame.kickPulse * bassMul, 0, 2.5, 0);
      // Lit tiles flash together on the kick; steady when there is no kick or motion is reduced
      const kickShare = rm ? 0 : TILE_KICK_SHARE * frame.kickPresence * Math.min(1, bassMul);
      rig.cellMat.uniforms.u_kickLight.value = 1 - kickShare * (1 - frame.flashPulse);
      rig.cellMat.uniforms.u_fogDensity.value = dynFogDensity;
      if (scene.fog instanceof THREE.FogExp2) {
        scene.fog.density = dynFogDensity;
      }

      if (cellField.sectors !== rig.sectors) {
        cellField.reset(rig.sectors, Math.floor(scrollZ / BAY_SPACING));
      }
      const baseBay = Math.floor(scrollZ / BAY_SPACING);
      cellField.scatter(baseBay, rig.sectors);

      // Rebuild living 3D path lookup table once per rendered frame at exact interpolated state
      path.rebuild(scrollZ, curvScale);

      camera.position.set(0, 0, camZ);
      camera.rotation.set(0, 0, bankRad);
      camera.updateMatrixWorld();

      rig.updateGeometry(scrollZ, path, cellField.gridAlpha, cellField.gridColorT, dimA, dimB, lengthScale);

      renderer.render(scene, camera);

      // Sample vanishing point coordinates for telemetry
      path.sampleFrame(VANISH_DEPTH, vanishSample);

      // Mutate pre-allocated telemetry struct in place
      telemetry.shape = rig.shape;
      telemetry.scrollDistance = scrollZ;
      telemetry.speed = scrollMomentum.velocity;
      telemetry.curvScale = curvScale;
      telemetry.bankRad = bankRad;
      telemetry.bayMinD = rig.bayMinD;
      telemetry.bayMaxD = rig.bayMaxD;
      telemetry.bayRecycleCount = rig.bayRecycleCount;
      telemetry.activeCellCount = cellField.activeCellCount;
      telemetry.totalCellsCount = rig.totalCellsCount;
      telemetry.cellLitEvents = cellField.cellLitEvents;
      telemetry.cellRecycleCount = cellField.cellRecycleCount;
      telemetry.maxCellAlphaDelta = cellField.maxCellAlphaDelta;
      telemetry.vanishX = vanishSample.px;
      telemetry.vanishY = vanishSample.py;
      telemetry.vanishZ = vanishSample.pz;
      telemetry.phraseBendCount = phraseScheduler.phraseBendCount;
      telemetry.dropBendCount = phraseScheduler.dropBendCount;
      telemetry.calmIdle = frame.calmIdle;
      telemetry.reducedMotion = rm;
      telemetry.hasEndWall = false;
      telemetry.hasPanels = false;
      telemetry.hasFloorSpill = false;
      telemetry.hasDashedRails = false;
      telemetry.hasReticle = false;
      telemetry.hasVoidGlow = false;
    };

    // Draw initial frame synchronously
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
    const wireOpacity = finiteClamp(tweaksRef.current.wireOpacity, 0.05, 0.9, 0.28);
    const nextRig = createCorridorRig(
      corridorShape,
      tokens,
      getVisualStops(paletteRef.current, modeRef.current),
      modeRef.current === 'light',
      wireOpacity
    );
    scene.add(nextRig.group);
    rigRef.current = nextRig;
  }, [corridorShape]);

  // 3. Update background, fog, wireframe colors & shader uniforms on palette/mode change
  useEffect(() => {
    const scene = sceneRef.current;
    const rig = rigRef.current;
    const tokens = getPaletteTokens(paletteId, mode);
    const isLight = mode === 'light';
    const wireOpacity = finiteClamp(tweaksRef.current.wireOpacity, 0.05, 0.9, 0.28);

    if (scene) {
      scene.background = new THREE.Color(tokens.bg);
      scene.fog = new THREE.FogExp2(tokens.bg, FOG_DENSITY);
    }
    if (rig) {
      applyPaletteToRig(rig, tokens, getVisualStops(paletteId, mode), isLight, wireOpacity);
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
    </div>
  );
}

export default Study05Corridor;
