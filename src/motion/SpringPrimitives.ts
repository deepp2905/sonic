/**
 * Shared pure-TS motion primitives (zero allocations, no external physics engine).
 * Used by BeatClock, MotionLayer, Study04Sculpture, and Study05Corridor.
 */

export function finiteClamp(value: number, min: number, max: number, fallback = min): number {
  if (!Number.isFinite(value)) return fallback;
  return value < min ? min : value > max ? max : value;
}

export function wrapPhase01(phase: number): number {
  if (!Number.isFinite(phase)) return 0;
  const mod = phase % 1;
  return mod < 0 ? mod + 1 : mod;
}

/**
 * Shortest signed circular delta from `fromPhase` to `toPhase` on [0, 1),
 * returning a value in [-0.5, 0.5).
 */
export function shortestPhaseDelta(fromPhase: number, toPhase: number): number {
  const a = wrapPhase01(fromPhase);
  const b = wrapPhase01(toPhase);
  let diff = b - a;
  if (diff >= 0.5) diff -= 1;
  if (diff < -0.5) diff += 1;
  return diff;
}

/**
 * Frame-rate-independent exponential smoothing alpha for a given time constant (ms).
 */
export function expAlpha(dtMs: number, tauMs: number): number {
  const safeDt = finiteClamp(dtMs, 0, 50, 0);
  const safeTau = Math.max(0.5, finiteClamp(tauMs, 0.5, 60000, 100));
  return 1 - Math.exp(-safeDt / safeTau);
}

/**
 * Semi-implicit Euler damped harmonic oscillator.
 * Preserves current (value, velocity) on every target change (fully interruptible).
 * Stores `prev` and `value` for fixed-timestep interpolated rendering.
 */
export class DampedSpring {
  public value: number;
  public prev: number;
  public velocity = 0;

  private readonly min: number;
  private readonly max: number;
  private readonly stiffness: number;
  private readonly damping: number;

  constructor(initial: number, stiffness: number, damping: number, min = -Infinity, max = Infinity) {
    const safeInit = finiteClamp(initial, min, max, 0);
    this.value = safeInit;
    this.prev = safeInit;
    this.stiffness = Math.max(1, stiffness);
    this.damping = Math.max(0.1, damping);
    this.min = min;
    this.max = max;
  }

  public snapshotPrev(): void {
    this.prev = this.value;
  }

  public step(target: number, dtSec: number): number {
    const safeDt = finiteClamp(dtSec, 0, 0.05, 0);
    const safeTarget = finiteClamp(target, this.min, this.max, this.value);

    // Sub-step internally only if stiffness is very high relative to dtSec
    const subSteps = safeDt * this.stiffness > 3.5 ? 2 : 1;
    const h = safeDt / subSteps;

    for (let i = 0; i < subSteps; i++) {
      const accel = (safeTarget - this.value) * this.stiffness - this.velocity * this.damping;
      this.velocity += accel * h;
      this.value += this.velocity * h;

      if (!Number.isFinite(this.value) || !Number.isFinite(this.velocity)) {
        this.value = safeTarget;
        this.velocity = 0;
        break;
      }

      if (this.value < this.min) {
        this.value = this.min;
        if (this.velocity < 0) this.velocity = 0;
      } else if (this.value > this.max) {
        this.value = this.max;
        if (this.velocity > 0) this.velocity = 0;
      }
    }

    return this.value;
  }

  /**
   * Add an instantaneous velocity impulse (e.g. kick punch or drop burst).
   */
  public impulse(deltaVelocity: number): void {
    if (!Number.isFinite(deltaVelocity)) return;
    this.velocity = finiteClamp(this.velocity + deltaVelocity, -60, 60, this.velocity);
  }

  public interpolated(alpha: number): number {
    const t = finiteClamp(alpha, 0, 1, 1);
    return finiteClamp(this.prev + (this.value - this.prev) * t, this.min, this.max, this.value);
  }

  public reset(val: number): void {
    const safe = finiteClamp(val, this.min, this.max, 0);
    this.value = safe;
    this.prev = safe;
    this.velocity = 0;
  }
}

/**
 * Momentum integrator with smooth drag and velocity clamping.
 * Great for camera travel, sculpture spin, and drift offsets that must coast through cuts.
 */
export class MomentumScalar {
  public value: number;
  public prev: number;
  public velocity: number;

  private readonly drag: number;
  private readonly maxSpeed: number;

  constructor(initial = 0, drag = 3.2, maxSpeed = 20) {
    this.value = Number.isFinite(initial) ? initial : 0;
    this.prev = this.value;
    this.velocity = 0;
    this.drag = Math.max(0.1, drag);
    this.maxSpeed = Math.max(0.1, maxSpeed);
  }

  public snapshotPrev(): void {
    this.prev = this.value;
  }

  public step(targetSpeed: number, dtSec: number, response = 4.0): number {
    const safeDt = finiteClamp(dtSec, 0, 0.05, 0);
    const safeTarget = finiteClamp(targetSpeed, -this.maxSpeed, this.maxSpeed, 0);
    const blend = 1 - Math.exp(-Math.max(0.1, response) * safeDt);
    this.velocity += (safeTarget - this.velocity) * blend;
    this.velocity *= Math.exp(-this.drag * safeDt * 0.08);
    this.velocity = finiteClamp(this.velocity, -this.maxSpeed, this.maxSpeed, 0);
    this.value += this.velocity * safeDt;
    if (!Number.isFinite(this.value)) {
      this.value = 0;
      this.velocity = 0;
    }
    return this.value;
  }

  public kick(deltaSpeed: number): void {
    if (!Number.isFinite(deltaSpeed)) return;
    this.velocity = finiteClamp(this.velocity + deltaSpeed, -this.maxSpeed, this.maxSpeed, this.velocity);
  }

  public interpolated(alpha: number): number {
    const t = finiteClamp(alpha, 0, 1, 1);
    return this.prev + (this.value - this.prev) * t;
  }

  public reset(val = 0): void {
    this.value = Number.isFinite(val) ? val : 0;
    this.prev = this.value;
    this.velocity = 0;
  }
}

/**
 * Fixed-timestep accumulator (1/60s default) with clamped frame delta and interpolation alpha.
 * Prevents physics drift across 60Hz, 120Hz, 144Hz, and stalled frames.
 */
export class FixedTimestepStepper {
  public readonly fixedDt: number;
  private accumulator = 0;
  private readonly maxSubSteps: number;

  constructor(fixedDt = 1 / 60, maxSubSteps = 4) {
    this.fixedDt = finiteClamp(fixedDt, 1 / 240, 1 / 20, 1 / 60);
    this.maxSubSteps = Math.max(1, Math.min(8, Math.round(maxSubSteps)));
  }

  public reset(): void {
    this.accumulator = 0;
  }

  /**
   * Advances simulation in fixed steps and returns interpolation alpha in [0, 1].
   */
  public advance(rawDtSec: number, onStep: (dtSec: number) => void): number {
    const clampedDt = finiteClamp(rawDtSec, 0, 0.05, 0);
    this.accumulator += clampedDt;
    let steps = 0;
    while (this.accumulator >= this.fixedDt && steps < this.maxSubSteps) {
      onStep(this.fixedDt);
      this.accumulator -= this.fixedDt;
      steps++;
    }
    if (steps === this.maxSubSteps && this.accumulator > this.fixedDt) {
      this.accumulator = this.fixedDt;
    }
    return finiteClamp(this.accumulator / this.fixedDt, 0, 1, 0);
  }
}

/**
 * Divergence-free 3D curl-noise flow approximation (zero allocations).
 * Writes result into `out[0..2]` using analytical derivatives of smooth trig potentials.
 */
export function curlFlow3D(
  x: number,
  y: number,
  z: number,
  time: number,
  out: Float32Array
): void {
  const s = 0.75;
  const px = x * s + time * 0.23;
  const py = y * s - time * 0.17;
  const pz = z * s + time * 0.19;

  // Potential field F = (sin(py)*cos(pz), sin(pz)*cos(px), sin(px)*cos(py))
  // Curl = (dFz/dy - dFy/dz, dFx/dz - dFz/dx, dFy/dx - dFx/dy)
  const dFz_dy = -Math.sin(px) * Math.sin(py);
  const dFy_dz = Math.cos(pz) * Math.cos(px);
  const dFx_dz = -Math.sin(py) * Math.sin(pz);
  const dFz_dx = Math.cos(px) * Math.cos(py);
  const dFy_dx = -Math.sin(pz) * Math.sin(px);
  const dFx_dy = Math.cos(py) * Math.cos(pz);

  out[0] = (dFz_dy - dFy_dz) * 0.5;
  out[1] = (dFx_dz - dFz_dx) * 0.5;
  out[2] = (dFy_dx - dFx_dy) * 0.5;
}

/**
 * Rounds a drum hit for shapes that move as one piece, where a direct hit reads as a jolt:
 * it still arrives within ~30 ms but crests and settles without a corner. Peaks stay a little below the input.
 */
export class EasedHit {
  public value = 0;
  private stage = 0;

  public step(input: number, dtMs: number): number {
    const target = finiteClamp(input, 0, 1, 0);
    this.stage += (target - this.stage) * expAlpha(dtMs, target > this.stage ? 16 : 60);
    this.value += (this.stage - this.value) * expAlpha(dtMs, this.stage > this.value ? 14 : 45);
    return this.value;
  }
}
