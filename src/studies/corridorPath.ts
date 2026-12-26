/**
 * Pure-TS Living 3D Corridor Path & Musical Phrase Bend Scheduler
 * (Zero per-frame allocations — designed for endless flight in Study 05)
 *
 * Guarantees:
 * - Deterministic non-repeating C² 1D gradient noise (quintic Hermite fade)
 *   with irrational-ratio octave mixing so curves never visibly repeat.
 * - Distance-attached bend events (ring buffer) so bends approach and pass
 *   the camera smoothly without snapping or sliding relative to walls.
 * - Pre-allocated Float32Array lookup table covering d in [-6, +86] so rings,
 *   rails, dashes, wall panels, and floor spills enter and exit deep in fog.
 * - Orthonormal (R, U, T) frame per sample so cross-sections stay perpendicular
 *   to the tunnel axis on left, right, up, and down sweeps.
 */

import type { MotionFrame } from '../motion/MotionLayer';
import { finiteClamp } from '../motion/SpringPrimitives';

export const PATH_D_MIN = -6.0;
export const PATH_D_MAX = 140.0;
export const PATH_SPLINE_SAMPLES = 160;

const MAX_BENDS = 16;
const SEED_X = 0x4f1bbcdc;
const SEED_Y = 0x9e3779b9;
const SEED_SCHED = 0x7f4a7c15;

export interface CorridorSample {
  px: number;
  py: number;
  pz: number;
  rx: number;
  ry: number;
  rz: number;
  ux: number;
  uy: number;
  uz: number;
  tx: number;
  ty: number;
  tz: number;
}

export function createCorridorSample(): CorridorSample {
  return {
    px: 0,
    py: 0,
    pz: 0,
    rx: 1,
    ry: 0,
    rz: 0,
    ux: 0,
    uy: 1,
    uz: 0,
    tx: 0,
    ty: 0,
    tz: -1,
  };
}

interface BendEvent {
  sCenter: number;
  halfWidth: number;
  ampX: number;
  ampY: number;
  active: boolean;
}

/**
 * Avalanche integer hash returning deterministic float in [0, 1).
 */
export function hashUint(index: number, seed: number): number {
  let h = (Math.imul(index | 0, 0x27d4eb2d) ^ (seed | 0)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return h / 4294967296;
}

/**
 * Signed deterministic gradient in [-1, 1] at an integer lattice point.
 */
function grad1D(i: number, seed: number): number {
  return hashUint(i, seed) * 2 - 1;
}

/**
 * C² smooth 1D gradient noise (quintic Hermite fade 6t^5 - 15t^4 + 10t^3).
 * Roughly bounded within [-0.7, 0.7] with continuous first and second derivatives.
 */
export function seededNoise1D(x: number, seed: number): number {
  const safeX = Number.isFinite(x) ? x : 0;
  const i0 = Math.floor(safeX);
  const f = safeX - i0;
  // Quintic fade (C² continuous at integer boundaries)
  const u = f * f * f * (f * (f * 6 - 15) + 10);
  const g0 = grad1D(i0, seed) * f;
  const g1 = grad1D(i0 + 1, seed) * (f - 1);
  return g0 + (g1 - g0) * u;
}

/**
 * Non-repeating 2-octave irrational-ratio fBm for horizontal curvature.
 */
function baseCurvX(s: number): number {
  const n1 = seededNoise1D(s * 0.0175 + 2.3, SEED_X);
  const n2 = seededNoise1D(s * 0.0175 * 1.6180339 + 13.7, SEED_X ^ 0x51a7c3);
  return (n1 * 0.72 + n2 * 0.28) * 1.95;
}

/**
 * Non-repeating 2-octave irrational-ratio fBm for vertical curvature.
 */
function baseCurvY(s: number): number {
  const n1 = seededNoise1D(s * 0.0145 + 1.7 + 31.4, SEED_Y);
  const n2 = seededNoise1D(s * 0.0145 * 2.1731 + 7.3, SEED_Y ^ 0x3c6ef372);
  return (n1 * 0.74 + n2 * 0.26) * 1.85;
}

export class CorridorPath {
  private readonly bends: BendEvent[];
  private bendWriteIdx = 0;

  // Pre-allocated lookup tables covering d in [PATH_D_MIN, PATH_D_MAX]
  private readonly stepD: number;
  private readonly invStepD: number;
  private readonly zeroIdx: number;

  private readonly posX = new Float32Array(PATH_SPLINE_SAMPLES);
  private readonly posY = new Float32Array(PATH_SPLINE_SAMPLES);
  private readonly posZ = new Float32Array(PATH_SPLINE_SAMPLES);

  private readonly rightX = new Float32Array(PATH_SPLINE_SAMPLES);
  private readonly rightY = new Float32Array(PATH_SPLINE_SAMPLES);
  private readonly rightZ = new Float32Array(PATH_SPLINE_SAMPLES);

  private readonly upX = new Float32Array(PATH_SPLINE_SAMPLES);
  private readonly upY = new Float32Array(PATH_SPLINE_SAMPLES);
  private readonly upZ = new Float32Array(PATH_SPLINE_SAMPLES);

  private readonly tanX = new Float32Array(PATH_SPLINE_SAMPLES);
  private readonly tanY = new Float32Array(PATH_SPLINE_SAMPLES);
  private readonly tanZ = new Float32Array(PATH_SPLINE_SAMPLES);

  private readonly rawSlopeX = new Float32Array(PATH_SPLINE_SAMPLES);
  private readonly rawSlopeY = new Float32Array(PATH_SPLINE_SAMPLES);
  private readonly tmpCurv = new Float32Array(2);

  /** Instantaneous horizontal curvature at camera position (d = 0) for banking. */
  public cameraCurvatureX = 0;
  /** Instantaneous vertical curvature at camera position (d = 0). */
  public cameraCurvatureY = 0;

  constructor() {
    this.bends = [];
    for (let i = 0; i < MAX_BENDS; i++) {
      this.bends.push({ sCenter: 0, halfWidth: 24, ampX: 0, ampY: 0, active: false });
    }
    this.stepD = (PATH_D_MAX - PATH_D_MIN) / (PATH_SPLINE_SAMPLES - 1);
    this.invStepD = 1 / this.stepD;
    this.zeroIdx = (0 - PATH_D_MIN) * this.invStepD;
    this.rebuild(0, 1.0);
  }

  public reset(): void {
    for (let i = 0; i < MAX_BENDS; i++) {
      this.bends[i].active = false;
    }
    this.bendWriteIdx = 0;
    this.cameraCurvatureX = 0;
    this.cameraCurvatureY = 0;
    this.rebuild(0, 1.0);
  }

  public scheduleBend(sCenter: number, halfWidth: number, ampX: number, ampY: number): void {
    const slot = this.bends[this.bendWriteIdx];
    slot.sCenter = sCenter;
    slot.halfWidth = Math.max(8, halfWidth);
    slot.ampX = finiteClamp(ampX, -0.026, 0.026, 0);
    slot.ampY = finiteClamp(ampY, -0.018, 0.018, 0);
    slot.active = true;
    this.bendWriteIdx = (this.bendWriteIdx + 1) % MAX_BENDS;
  }

  public pruneExpired(sNow: number): void {
    const cutoff = sNow - 12;
    for (let i = 0; i < MAX_BENDS; i++) {
      const b = this.bends[i];
      if (b.active && b.sCenter + b.halfWidth < cutoff) {
        b.active = false;
      }
    }
  }

  public curvatureAt(s: number, curvScale: number, outXY: Float32Array): void {
    let cx = baseCurvX(s) * 0.0135;
    let cy = baseCurvY(s) * 0.0098;

    for (let i = 0; i < MAX_BENDS; i++) {
      const b = this.bends[i];
      if (!b.active) continue;
      const u = (s - b.sCenter) / b.halfWidth;
      if (u <= -1 || u >= 1) continue;
      const bump = 0.5 * (1 + Math.cos(Math.PI * u));
      cx += b.ampX * bump;
      cy += b.ampY * bump;
    }

    const scale = finiteClamp(curvScale, 0, 5.5, 1.0);
    outXY[0] = cx * scale;
    outXY[1] = cy * scale;
  }

  /**
   * Re-integrates curvature forward & backward from d = 0 (camera origin)
   * and populates orthonormal (R, U, T) cross-section frames across [-6, +140].
   */
  public rebuild(sNow: number, curvScale: number): void {
    const n = PATH_SPLINE_SAMPLES;
    const h = this.stepD;
    const zeroFloor = Math.floor(this.zeroIdx);
    const zeroFrac = this.zeroIdx - zeroFloor;
    const c = this.tmpCurv;
    const effScale = finiteClamp(curvScale, 0, 5.5, 1.0);
    const maxSlopeX = Math.min(2.2, 0.58 + 0.44 * effScale);
    const maxSlopeY = Math.min(1.55, 0.40 + 0.30 * effScale);

    // Sample curvature right at the camera (d = 0) for banking
    this.curvatureAt(sNow, effScale, c);
    this.cameraCurvatureX = c[0];
    this.cameraCurvatureY = c[1];
    const camKx = c[0];
    const camKy = c[1];

    // Anchor slopes & positions cleanly around d = 0 (pos=(0,0,0), slope=(0,0))
    const iFwdStart = Math.min(n - 1, zeroFloor + 1);
    const dFwdStart = PATH_D_MIN + iFwdStart * h; // >= 0
    this.curvatureAt(sNow + dFwdStart * 0.5, effScale, c);
    const rsX_f0 = 0.5 * (camKx + c[0]) * dFwdStart;
    const rsY_f0 = 0.5 * (camKy + c[1]) * dFwdStart;
    this.rawSlopeX[iFwdStart] = rsX_f0;
    this.rawSlopeY[iFwdStart] = rsY_f0;

    const sx_f0 = maxSlopeX * Math.tanh(rsX_f0 / maxSlopeX);
    const sy_f0 = maxSlopeY * Math.tanh(rsY_f0 / maxSlopeY);
    this.posX[iFwdStart] = 0.5 * sx_f0 * dFwdStart;
    this.posY[iFwdStart] = 0.5 * sy_f0 * dFwdStart;
    this.posZ[iFwdStart] = -dFwdStart;

    // Forward integration (d > 0 receding into fog)
    let prevKx = c[0];
    let prevKy = c[1];
    this.curvatureAt(sNow + dFwdStart, effScale, c);
    prevKx = c[0];
    prevKy = c[1];
    let prevRawSx = rsX_f0;
    let prevRawSy = rsY_f0;
    let prevSx = sx_f0;
    let prevSy = sy_f0;
    let prevPx = this.posX[iFwdStart];
    let prevPy = this.posY[iFwdStart];

    for (let i = iFwdStart + 1; i < n; i++) {
      const d = PATH_D_MIN + i * h;
      this.curvatureAt(sNow + d, effScale, c);
      const rawSx = prevRawSx + 0.5 * (prevKx + c[0]) * h;
      const rawSy = prevRawSy + 0.5 * (prevKy + c[1]) * h;
      const sx = maxSlopeX * Math.tanh(rawSx / maxSlopeX);
      const sy = maxSlopeY * Math.tanh(rawSy / maxSlopeY);
      const px = prevPx + 0.5 * (prevSx + sx) * h;
      const py = prevPy + 0.5 * (prevSy + sy) * h;

      this.rawSlopeX[i] = rawSx;
      this.rawSlopeY[i] = rawSy;
      this.posX[i] = px;
      this.posY[i] = py;
      this.posZ[i] = -d;

      prevKx = c[0];
      prevKy = c[1];
      prevRawSx = rawSx;
      prevRawSy = rawSy;
      prevSx = sx;
      prevSy = sy;
      prevPx = px;
      prevPy = py;
    }

    // Backward integration (d <= 0 behind camera)
    const iBackStart = Math.max(0, zeroFloor);
    const dBackStart = PATH_D_MIN + iBackStart * h; // <= 0
    this.curvatureAt(sNow + dBackStart * 0.5, effScale, c);
    const rsX_b0 = 0.5 * (camKx + c[0]) * dBackStart;
    const rsY_b0 = 0.5 * (camKy + c[1]) * dBackStart;
    this.rawSlopeX[iBackStart] = rsX_b0;
    this.rawSlopeY[iBackStart] = rsY_b0;

    const sx_b0 = maxSlopeX * Math.tanh(rsX_b0 / maxSlopeX);
    const sy_b0 = maxSlopeY * Math.tanh(rsY_b0 / maxSlopeY);
    this.posX[iBackStart] = 0.5 * sx_b0 * dBackStart;
    this.posY[iBackStart] = 0.5 * sy_b0 * dBackStart;
    this.posZ[iBackStart] = -dBackStart;

    this.curvatureAt(sNow + dBackStart, effScale, c);
    prevKx = c[0];
    prevKy = c[1];
    prevRawSx = rsX_b0;
    prevRawSy = rsY_b0;
    prevSx = sx_b0;
    prevSy = sy_b0;
    prevPx = this.posX[iBackStart];
    prevPy = this.posY[iBackStart];

    for (let i = iBackStart - 1; i >= 0; i--) {
      const d = PATH_D_MIN + i * h;
      this.curvatureAt(sNow + d, effScale, c);
      const rawSx = prevRawSx - 0.5 * (prevKx + c[0]) * h;
      const rawSy = prevRawSy - 0.5 * (prevKy + c[1]) * h;
      const sx = maxSlopeX * Math.tanh(rawSx / maxSlopeX);
      const sy = maxSlopeY * Math.tanh(rawSy / maxSlopeY);
      const px = prevPx - 0.5 * (prevSx + sx) * h;
      const py = prevPy - 0.5 * (prevSy + sy) * h;

      this.rawSlopeX[i] = rawSx;
      this.rawSlopeY[i] = rawSy;
      this.posX[i] = px;
      this.posY[i] = py;
      this.posZ[i] = -d;

      prevKx = c[0];
      prevKy = c[1];
      prevRawSx = rawSx;
      prevRawSy = rawSy;
      prevSx = sx;
      prevSy = sy;
      prevPx = px;
      prevPy = py;
    }

    // Re-center tiny interpolation residual so d = 0 is identically (0, 0, 0)
    if (zeroFrac > 0 && zeroFloor + 1 < n) {
      const resX = this.posX[zeroFloor] + (this.posX[zeroFloor + 1] - this.posX[zeroFloor]) * zeroFrac;
      const resY = this.posY[zeroFloor] + (this.posY[zeroFloor + 1] - this.posY[zeroFloor]) * zeroFrac;
      if (Math.abs(resX) > 1e-6 || Math.abs(resY) > 1e-6) {
        for (let i = 0; i < n; i++) {
          this.posX[i] -= resX;
          this.posY[i] -= resY;
        }
      }
    }

    // Compute orthonormal cross-section frame (R, U) perpendicular to T
    for (let i = 0; i < n; i++) {
      const sx = maxSlopeX * Math.tanh(this.rawSlopeX[i] / maxSlopeX);
      const sy = maxSlopeY * Math.tanh(this.rawSlopeY[i] / maxSlopeY);
      const invT = 1 / Math.sqrt(sx * sx + sy * sy + 1);
      const tx = sx * invT;
      const ty = sy * invT;
      const tz = -invT;

      this.tanX[i] = tx;
      this.tanY[i] = ty;
      this.tanZ[i] = tz;

      // R = normalize(cross(T, (0, 1, 0))) = normalize(-tz, 0, tx)
      const rLen = Math.sqrt(tz * tz + tx * tx);
      const invR = rLen > 1e-6 ? 1 / rLen : 1;
      const rx = -tz * invR;
      const ry = 0;
      const rz = tx * invR;

      this.rightX[i] = rx;
      this.rightY[i] = ry;
      this.rightZ[i] = rz;

      // U = cross(R, T)
      this.upX[i] = ry * tz - rz * ty;
      this.upY[i] = rz * tx - rx * tz;
      this.upZ[i] = rx * ty - ry * tx;
    }
  }

  /**
   * O(1) linear interpolation into pre-allocated `out` (zero allocations).
   */
  public sampleFrame(d: number, out: CorridorSample): void {
    const fIdx = finiteClamp((d - PATH_D_MIN) * this.invStepD, 0, PATH_SPLINE_SAMPLES - 1, 0);
    const i0 = Math.min(PATH_SPLINE_SAMPLES - 2, Math.floor(fIdx));
    const i1 = i0 + 1;
    const t = fIdx - i0;

    out.px = this.posX[i0] + (this.posX[i1] - this.posX[i0]) * t;
    out.py = this.posY[i0] + (this.posY[i1] - this.posY[i0]) * t;
    out.pz = this.posZ[i0] + (this.posZ[i1] - this.posZ[i0]) * t;

    const rx = this.rightX[i0] + (this.rightX[i1] - this.rightX[i0]) * t;
    const ry = this.rightY[i0] + (this.rightY[i1] - this.rightY[i0]) * t;
    const rz = this.rightZ[i0] + (this.rightZ[i1] - this.rightZ[i0]) * t;
    const rInv = 1 / Math.max(1e-6, Math.sqrt(rx * rx + ry * ry + rz * rz));
    out.rx = rx * rInv;
    out.ry = ry * rInv;
    out.rz = rz * rInv;

    const ux = this.upX[i0] + (this.upX[i1] - this.upX[i0]) * t;
    const uy = this.upY[i0] + (this.upY[i1] - this.upY[i0]) * t;
    const uz = this.upZ[i0] + (this.upZ[i1] - this.upZ[i0]) * t;
    const uInv = 1 / Math.max(1e-6, Math.sqrt(ux * ux + uy * uy + uz * uz));
    out.ux = ux * uInv;
    out.uy = uy * uInv;
    out.uz = uz * uInv;

    const tx = this.tanX[i0] + (this.tanX[i1] - this.tanX[i0]) * t;
    const ty = this.tanY[i0] + (this.tanY[i1] - this.tanY[i0]) * t;
    const tz = this.tanZ[i0] + (this.tanZ[i1] - this.tanZ[i0]) * t;
    const tInv = 1 / Math.max(1e-6, Math.sqrt(tx * tx + ty * ty + tz * tz));
    out.tx = tx * tInv;
    out.ty = ty * tInv;
    out.tz = tz * tInv;
  }
}

/**
 * Schedules new 3D sweeping corridor bends on 8-bar (32 beat) or 16-bar (64 beat)
 * musical phrases and decisive direction sweeps on confirmed drops.
 */
export class PhraseBendScheduler {
  private totalBeats = 0;
  private nextPhraseBeat = 32; // start with 8-bar phrase
  private phraseIndex = 0;
  private lastAngle = 0.45;
  private prevBeatPhase = -1;
  private prevDropMix = 0;
  private dropCooldownSec = 0;

  public phraseBendCount = 0;
  public dropBendCount = 0;

  public reset(): void {
    this.totalBeats = 0;
    this.nextPhraseBeat = 32;
    this.phraseIndex = 0;
    this.lastAngle = 0.45;
    this.prevBeatPhase = -1;
    this.prevDropMix = 0;
    this.dropCooldownSec = 0;
    this.phraseBendCount = 0;
    this.dropBendCount = 0;
  }

  public update(
    dtSec: number,
    frame: Readonly<MotionFrame>,
    sNow: number,
    path: CorridorPath
  ): void {
    if (this.dropCooldownSec > 0) {
      this.dropCooldownSec = Math.max(0, this.dropCooldownSec - dtSec);
    }

    // Track continuous beat counter locked to BeatClock wraps with smooth fallback
    if (frame.playing && frame.calmIdle < 0.8) {
      if (this.prevBeatPhase >= 0) {
        let delta = frame.beatPhase - this.prevBeatPhase;
        if (delta < -0.5) delta += 1;
        if (delta > 0.5 || delta < 0) {
          delta = dtSec * (finiteClamp(frame.bpm, 82, 180, 125) / 60);
        }
        this.totalBeats += delta;
      } else {
        this.totalBeats += dtSec * (finiteClamp(frame.bpm, 82, 180, 125) / 60);
      }
      this.prevBeatPhase = frame.beatPhase;
    } else {
      this.prevBeatPhase = -1;
    }

    // Confirmed drop: sweep decisively into a new 3D direction
    const isFreshDrop = frame.playing && frame.dropMix > 0.42 && this.prevDropMix <= 0.42;
    this.prevDropMix = frame.dropMix;

    if (isFreshDrop && this.dropCooldownSec <= 0) {
      const r1 = hashUint(this.phraseIndex * 3 + 11, SEED_SCHED);
      const r2 = hashUint(this.phraseIndex * 3 + 17, SEED_SCHED);
      this.phraseIndex++;
      // Rotate 135°–210° for a dramatic, unmistakable new trajectory
      const turnRad = ((135 + r1 * 75) * Math.PI) / 180;
      this.lastAngle += turnRad;
      const mag = 0.0175 + r2 * 0.0065;
      path.scheduleBend(
        sNow + 38,
        22,
        Math.cos(this.lastAngle) * mag,
        Math.sin(this.lastAngle) * mag * 0.72
      );
      this.dropCooldownSec = 5.0;
      this.dropBendCount++;
      // Push next phrase check slightly ahead so it doesn't double-fire right after a drop
      if (this.nextPhraseBeat < this.totalBeats + 16) {
        this.nextPhraseBeat = this.totalBeats + 32;
      }
      return;
    }

    // 8- or 16-bar phrase bend boundary
    if (frame.playing && frame.calmIdle < 0.5 && this.totalBeats >= this.nextPhraseBeat) {
      const rTurn = hashUint(this.phraseIndex * 5 + 1, SEED_SCHED);
      const rMag = hashUint(this.phraseIndex * 5 + 2, SEED_SCHED);
      const rWidth = hashUint(this.phraseIndex * 5 + 3, SEED_SCHED);
      const rPhrase = hashUint(this.phraseIndex * 5 + 4, SEED_SCHED);
      this.phraseIndex++;

      // Rotate 95°–250° so consecutive phrases sweep left, right, up, and down
      const turnRad = ((95 + rTurn * 155) * Math.PI) / 180;
      this.lastAngle += turnRad;

      // Breakdowns are slow and wide; builds tighten smoothly
      const isBreak = frame.breakdownMix > 0.35;
      const isBuild = frame.buildMix > 0.35;
      const widthBase = 26 + rWidth * 8;
      const halfWidth = isBreak ? widthBase * 1.28 : isBuild ? widthBase * 0.78 : widthBase;
      const magBase = 0.012 + rMag * 0.007;
      const mag = isBreak ? magBase * 0.72 : isBuild ? magBase * 1.22 : magBase;

      path.scheduleBend(
        sNow + 54,
        halfWidth,
        Math.cos(this.lastAngle) * mag,
        Math.sin(this.lastAngle) * mag * 0.74
      );
      this.phraseBendCount++;

      // Mix 8-bar (32 beats) and 16-bar (64 beats) phrase lengths deterministically
      this.nextPhraseBeat = this.totalBeats + (rPhrase > 0.62 ? 64 : 32);
    }
  }
}
