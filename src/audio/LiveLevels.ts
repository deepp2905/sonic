/**
 * How loud the bass, mids and highs are right now, straight from the newest ~20 ms of sound.
 *
 * This is what the visuals ride on: nothing here is predicted or triggered, so every hit keeps its
 * own size and shape. Each band is scaled between its own recent quiet and loud points, rises almost
 * at once and falls away smoothly.
 */
import type { SignalSourceType } from './SignalAnalyzer';

const BASS = 0;
const MID = 1;
const AIR = 2;
const BANDS = 3;

const BASS_TOP_HZ = 150;
const MID_TOP_HZ = 2400;
const AIR_FROM_HZ = 4500;
/** Filters settle over the first part of the window before it is measured */
const SETTLE_SAMPLES = 192;

/** How fast each band's loud and quiet points adapt */
const PEAK_RISE_MS = 60;
const PEAK_FALL_MS = 5000;
const FLOOR_FALL_MS = 140;
const FLOOR_RISE_MS = 4000;
/** Smallest swing that counts as full size, so steady noise stays small */
const MIN_SWING = 0.003;
const MIN_SWING_OF_PEAK = 0.45;

/** Rise and fall per band in ms, scaled by the Attack and Release sliders */
const RISE_MS = [14, 12, 8] as const;
const FALL_MS = [120, 100, 70] as const;

/**
 * Small speakers and laptop mics often lose the bass, leaving only noise there. On `mic` the band
 * that repeats most evenly drives the bass motion. It is judged by its own rhythm, not by the
 * predicted beat; these are the shares before any rhythm is clear.
 */
const PICK_PRIOR = [0.012, 0.008, 0.003] as const;
const HISTORY_STEP_MS = 20;
/** Rounds off spikes so a beat still matches itself when it lands between two steps */
const HISTORY_BLUR_MS = 45;
const HISTORY = 320;
const PICK_EVERY_MS = 500;
/** Beat spacings tried: 86 to 188 BPM */
const SHORTEST_BEAT = 16;
const LONGEST_BEAT = 35;
/** Noise repeats about this much by chance */
const CHANCE_REPEAT = 0.12;

/** 2-pole Butterworth filter that keeps no state between windows */
class WindowFilter {
  private b0 = 1;
  private b1 = 0;
  private b2 = 0;
  private a1 = 0;
  private a2 = 0;

  constructor(
    private readonly kind: 'low' | 'high',
    private readonly hz: number
  ) {}

  public design(sampleRate: number): void {
    const w = (2 * Math.PI * Math.min(this.hz, sampleRate * 0.45)) / sampleRate;
    const cos = Math.cos(w);
    const alpha = Math.sin(w) / Math.SQRT2;
    const a0 = 1 + alpha;
    const edge = this.kind === 'low' ? 1 - cos : 1 + cos;
    this.b0 = edge / 2 / a0;
    this.b1 = (this.kind === 'low' ? edge : -edge) / a0;
    this.b2 = this.b0;
    this.a1 = (-2 * cos) / a0;
    this.a2 = (1 - alpha) / a0;
  }

  public run(input: Float32Array, output: Float32Array): void {
    let x1 = 0;
    let x2 = 0;
    let y1 = 0;
    let y2 = 0;
    for (let i = 0; i < input.length; i++) {
      const x = Number.isFinite(input[i]) ? input[i] : 0;
      const y = this.b0 * x + this.b1 * x1 + this.b2 * x2 - this.a1 * y1 - this.a2 * y2;
      x2 = x1;
      x1 = x;
      y2 = y1;
      y1 = y;
      output[i] = y;
    }
  }
}

function rms(samples: Float32Array): number {
  const start = Math.min(SETTLE_SAMPLES, samples.length >> 1);
  let sum = 0;
  for (let i = start; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / Math.max(1, samples.length - start));
}

function ease(dtMs: number, tauMs: number): number {
  return 1 - Math.exp(-dtMs / tauMs);
}

export class LiveLevels {
  /** 0..1, resting near 0 between hits */
  public bass = 0;
  public mid = 0;
  public air = 0;

  private sampleRate = 0;
  private readonly lowPass = new WindowFilter('low', BASS_TOP_HZ);
  private readonly midHigh = new WindowFilter('high', BASS_TOP_HZ);
  private readonly midLow = new WindowFilter('low', MID_TOP_HZ);
  private readonly highPass = new WindowFilter('high', AIR_FROM_HZ);
  private scratch = new Float32Array(1024);

  private readonly peak = new Float32Array(BANDS);
  private readonly floor = new Float32Array(BANDS);
  private readonly now = new Float32Array(BANDS);
  private readonly out = new Float32Array(BANDS);

  // Recent levels of each band, used to find the one with a steady rhythm
  private readonly blurred = new Float32Array(BANDS);
  private readonly history = Array.from({ length: BANDS }, () => new Float32Array(HISTORY));
  private historyAt = 0;
  private historyCount = 0;
  private stepMs = 0;
  private pickMs = 0;
  private readonly share = new Float32Array(BANDS);
  private readonly shareTarget = new Float32Array(BANDS);

  constructor() {
    this.reset();
  }

  public reset(): void {
    this.bass = this.mid = this.air = 0;
    for (const a of [this.peak, this.floor, this.now, this.out, this.blurred]) a.fill(0);
    this.historyAt = this.historyCount = 0;
    this.stepMs = this.pickMs = 0;
    this.share.set(PICK_PRIOR);
    this.shareTarget.set(PICK_PRIOR);
  }

  public update(
    dtMs: number,
    samples: Float32Array,
    sampleRate: number,
    source: SignalSourceType,
    /** 1 = default; from the Attack and Release sliders */
    riseScale = 1,
    fallScale = 1
  ): void {
    if (sampleRate !== this.sampleRate) {
      this.sampleRate = sampleRate;
      for (const f of [this.lowPass, this.midHigh, this.midLow, this.highPass]) f.design(sampleRate);
    }
    if (this.scratch.length !== samples.length) this.scratch = new Float32Array(samples.length);

    this.lowPass.run(samples, this.scratch);
    this.scale(BASS, rms(this.scratch), dtMs);
    this.midHigh.run(samples, this.scratch);
    this.midLow.run(this.scratch, this.scratch);
    this.scale(MID, rms(this.scratch), dtMs);
    this.highPass.run(samples, this.scratch);
    this.scale(AIR, rms(this.scratch), dtMs);

    const bassNow = source === 'mic' ? this.pickBeatBand(dtMs) : this.now[BASS];
    this.bass = this.follow(BASS, bassNow, dtMs, riseScale, fallScale);
    this.mid = this.follow(MID, this.now[MID], dtMs, riseScale, fallScale);
    this.air = this.follow(AIR, this.now[AIR], dtMs, riseScale, fallScale);
  }

  /** Moves toward given levels instead of measured ones: the silent demo, silence and pause */
  public steer(dtMs: number, bass: number, mid: number, air: number): void {
    this.bass = this.follow(BASS, bass, dtMs, 1, 1);
    this.mid = this.follow(MID, mid, dtMs, 1, 1);
    this.air = this.follow(AIR, air, dtMs, 1, 1);
  }

  private scale(band: number, level: number, dtMs: number): void {
    const { peak, floor } = this;
    if (peak[band] === 0) {
      peak[band] = level;
      floor[band] = level;
    }
    peak[band] += (level - peak[band]) * ease(dtMs, level > peak[band] ? PEAK_RISE_MS : PEAK_FALL_MS);
    floor[band] += (level - floor[band]) * ease(dtMs, level < floor[band] ? FLOOR_FALL_MS : FLOOR_RISE_MS);
    const swing = Math.max(MIN_SWING, peak[band] * MIN_SWING_OF_PEAK, peak[band] - floor[band]);
    this.now[band] = Math.min(1, Math.max(0, (level - floor[band]) / swing));
  }

  /** Mixes the bands by how evenly each one repeats. */
  private pickBeatBand(dtMs: number): number {
    const blur = ease(dtMs, HISTORY_BLUR_MS);
    for (let b = 0; b < BANDS; b++) this.blurred[b] += (this.now[b] - this.blurred[b]) * blur;
    this.stepMs += dtMs;
    if (this.stepMs >= HISTORY_STEP_MS) {
      this.stepMs %= HISTORY_STEP_MS;
      for (let b = 0; b < BANDS; b++) this.history[b][this.historyAt] = this.blurred[b];
      this.historyAt = (this.historyAt + 1) % HISTORY;
      this.historyCount = Math.min(HISTORY, this.historyCount + 1);
    }
    this.pickMs += dtMs;
    if (this.pickMs >= PICK_EVERY_MS && this.historyCount === HISTORY) {
      this.pickMs = 0;
      for (let b = 0; b < BANDS; b++) {
        const clear = Math.max(0, this.rhythm(this.history[b]) - CHANCE_REPEAT);
        this.shareTarget[b] = PICK_PRIOR[b] + clear * clear;
      }
    }

    let total = 0;
    let mixed = 0;
    for (let b = 0; b < BANDS; b++) {
      this.share[b] += (this.shareTarget[b] - this.share[b]) * ease(dtMs, 800);
      total += this.share[b];
      mixed += this.share[b] * this.now[b];
    }
    return mixed / total;
  }

  /** 0..1 how well a band matches itself one and two beats later, at its best spacing */
  private rhythm(levels: Float32Array): number {
    let mean = 0;
    for (let i = 0; i < HISTORY; i++) mean += levels[i];
    mean /= HISTORY;
    let power = 0;
    for (let i = 0; i < HISTORY; i++) power += (levels[i] - mean) ** 2;
    if (power < 0.01) return 0;
    let best = 0;
    for (let lag = SHORTEST_BEAT; lag <= LONGEST_BEAT; lag++) {
      const match = (this.repeat(levels, mean, lag) + this.repeat(levels, mean, lag * 2)) / 2;
      if (match > best) best = match;
    }
    return best / power;
  }

  private repeat(levels: Float32Array, mean: number, lag: number): number {
    let sum = 0;
    const count = HISTORY - lag;
    for (let i = 0; i < count; i++) {
      const at = (this.historyAt + i) % HISTORY;
      sum += (levels[at] - mean) * (levels[(at + lag) % HISTORY] - mean);
    }
    return (sum * HISTORY) / count;
  }

  private follow(band: number, target: number, dtMs: number, riseScale: number, fallScale: number): number {
    const tau = target > this.out[band] ? RISE_MS[band] * riseScale : FALL_MS[band] * fallScale;
    this.out[band] += (target - this.out[band]) * ease(dtMs, tau);
    return this.out[band];
  }
}
