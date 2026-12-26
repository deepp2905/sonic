/**
 * Pure-TS rhythm tracker for sound where kicks alone are not enough (Zero DOM / Web Audio globals).
 *
 * Laptop mics lose most of the kick, and a quiet room hides the rest, but hats, snares and bass
 * still repeat on the beat. This keeps ~8 s of onset strength from the low, mid and high bands
 * and finds the tempo at which all three repeat, then where in that cycle the beat falls.
 *
 * All buffers are pre-allocated; the search runs every `ESTIMATE_EVERY_MS`, not every frame.
 */

const SLOT_MS = 10;
const SLOTS = 800;
const ESTIMATE_EVERY_MS = 500;
const MIN_FILL_SLOTS = 400;
const GROUPS = 3;
export const RHYTHM_MIN_BPM = 82;
export const RHYTHM_MAX_BPM = 180;
const BPM_STEP = 0.5;
const CANDIDATES = Math.round((RHYTHM_MAX_BPM - RHYTHM_MIN_BPM) / BPM_STEP) + 1;
/** Beat, half-bar and bar repeats: music repeats in twos, which rejects 3:2 and 4:3 lookalikes. */
const LAG_BEATS = [1, 2, 4];
const LAG_WEIGHTS = [0.4, 0.3, 0.3];
/** Low and mid carry the beat; highs repeat strongest but also on every half beat. */
const TEMPO_WEIGHTS = [0.3, 0.4, 0.3];
const PHASE_WEIGHTS = [0.45, 0.4, 0.15];
/**
 * A true tempo also repeats every 3 beats, so 2/3 of it can look convincing. The reverse is not true:
 * if 3/2 of the winner scores nearly as well, the faster one is the real beat.
 */
const THREE_HALVES_RATIO = 0.78;
const LOCAL_MEAN_SLOTS = 40;
/** Beat positions tried per search: half-slot steps across the longest beat */
const MAX_AGES = Math.ceil((60000 / RHYTHM_MIN_BPM / SLOT_MS) * 2) + 2;
/** Stay on the current beat unless another position is clearly better (stops half-beat flips) */
const KEEP_PHASE_RATIO = 0.7;

export interface RhythmEstimate {
  bpm: number;
  /** 0..1 how strongly the sound repeats at `bpm` */
  strength: number;
  /** Beat phase [0, 1) at the moment of the last estimate */
  phase: number;
}

export class RhythmTracker {
  private readonly ring = [0, 1, 2].map(() => new Float32Array(SLOTS));
  private readonly onset = [0, 1, 2].map(() => new Float32Array(SLOTS));
  private readonly prefix = new Float32Array(SLOTS + 1);
  private readonly scores = new Float32Array(CANDIDATES);
  private readonly mixed = new Float32Array(SLOTS);
  private head = 0;
  private filled = 0;
  private slotClock = 0;
  private sinceEstimate = 0;
  private readonly phaseScores = new Float32Array(MAX_AGES);

  public readonly estimate: RhythmEstimate = { bpm: 0, strength: 0, phase: 0 };

  public reset(): void {
    for (const r of this.ring) r.fill(0);
    this.head = 0;
    this.filled = 0;
    this.slotClock = 0;
    this.sinceEstimate = 0;
    this.estimate.bpm = 0;
    this.estimate.strength = 0;
  }

  /** Returns true on frames that produced a fresh estimate. */
  public push(dtMs: number, low: number, mid: number, high: number): boolean {
    this.ring[0][this.head] += low;
    this.ring[1][this.head] += mid;
    this.ring[2][this.head] += high;
    this.slotClock += dtMs;
    while (this.slotClock >= SLOT_MS) {
      this.slotClock -= SLOT_MS;
      this.head = (this.head + 1) % SLOTS;
      for (const r of this.ring) r[this.head] = 0;
      if (this.filled < SLOTS) this.filled++;
    }
    this.sinceEstimate += dtMs;
    if (this.sinceEstimate < ESTIMATE_EVERY_MS || this.filled < MIN_FILL_SLOTS) return false;
    this.sinceEstimate = 0;
    this.search();
    return true;
  }

  /** Unroll the ring oldest-first, keep only what rises above its surroundings, scale to unit power. */
  private prepare(g: number, n: number): void {
    const src = this.ring[g];
    const out = this.onset[g];
    const start = (this.head - n + SLOTS) % SLOTS;
    // Slots can be empty when frames are longer than 10 ms, so spread each onset over its neighbours
    let a = 0;
    let b = src[start];
    this.prefix[0] = 0;
    for (let i = 0; i < n; i++) {
      const c = i + 1 < n ? src[(start + i + 1) % SLOTS] : 0;
      out[i] = a * 0.25 + b * 0.5 + c * 0.25;
      this.prefix[i + 1] = this.prefix[i] + out[i];
      a = b;
      b = c;
    }
    let power = 0;
    for (let i = 0; i < n; i++) {
      const lo = Math.max(0, i - LOCAL_MEAN_SLOTS);
      const hi = Math.min(n, i + LOCAL_MEAN_SLOTS);
      out[i] = Math.max(0, out[i] - (this.prefix[hi] - this.prefix[lo]) / (hi - lo));
      power += out[i];
    }
    const mean = power / n;
    let sq = 0;
    for (let i = 0; i < n; i++) {
      out[i] -= mean;
      sq += out[i] * out[i];
    }
    const k = sq > 1e-9 ? 1 / Math.sqrt(sq) : 0;
    for (let i = 0; i < n; i++) out[i] *= k;
  }

  private repeatAt(x: Float32Array, n: number, lag: number): number {
    const whole = Math.floor(lag);
    const frac = lag - whole;
    let sum = 0;
    for (let i = whole + 1; i < n; i++) sum += x[i] * (x[i - whole] * (1 - frac) + x[i - whole - 1] * frac);
    return (sum * n) / (n - whole);
  }

  private search(): void {
    const n = this.filled;
    for (let g = 0; g < GROUPS; g++) this.prepare(g, n);

    let best = 0;
    let bestRank = -1;
    for (let c = 0; c < CANDIDATES; c++) {
      const bpm = RHYTHM_MIN_BPM + c * BPM_STEP;
      const beat = 60000 / bpm / SLOT_MS;
      let score = 0;
      for (let k = 0; k < LAG_BEATS.length; k++) {
        const lag = beat * LAG_BEATS[k];
        for (let g = 0; g < GROUPS; g++) {
          score += LAG_WEIGHTS[k] * TEMPO_WEIGHTS[g] * this.repeatAt(this.onset[g], n, lag);
        }
      }
      this.scores[c] = score;
      const octaves = Math.log2(bpm / 128);
      const prior = 1 - 0.12 * octaves * octaves;
      const steady = Math.abs(bpm - this.estimate.bpm) < 2 ? 1.15 : 1;
      if (score * prior * steady > bestRank) {
        bestRank = score * prior * steady;
        best = c;
      }
    }

    const faster = (RHYTHM_MIN_BPM + best * BPM_STEP) * 1.5;
    if (faster <= RHYTHM_MAX_BPM) {
      const mid = Math.round((faster - RHYTHM_MIN_BPM) / BPM_STEP);
      let alt = mid;
      for (let c = Math.max(0, mid - 3); c <= Math.min(CANDIDATES - 1, mid + 3); c++) {
        if (this.scores[c] > this.scores[alt]) alt = c;
      }
      if (this.scores[alt] > this.scores[best] * THREE_HALVES_RATIO) best = alt;
    }

    const y0 = this.scores[Math.max(0, best - 1)];
    const y1 = this.scores[best];
    const y2 = this.scores[Math.min(CANDIDATES - 1, best + 1)];
    const curve = y0 - 2 * y1 + y2;
    const shift = curve < -1e-6 ? Math.max(-0.5, Math.min(0.5, (0.5 * (y0 - y2)) / curve)) : 0;
    const bpm = RHYTHM_MIN_BPM + (best + shift) * BPM_STEP;
    const sameTempo = Math.abs(bpm - this.estimate.bpm) < 2;
    this.estimate.bpm = bpm;
    this.estimate.strength = Math.max(0, Math.min(1, y1));

    // Phase: slide a beat grid over recent onsets, newest beats counting most
    for (let i = 0; i < n; i++) {
      let v = 0;
      for (let g = 0; g < GROUPS; g++) v += PHASE_WEIGHTS[g] * this.onset[g][i];
      this.mixed[i] = v;
    }
    const beat = 60000 / bpm / SLOT_MS;
    const expected = this.estimate.phase * beat + ESTIMATE_EVERY_MS / SLOT_MS;
    const ages = Math.min(MAX_AGES, Math.ceil(beat * 2));
    let bestAge = 0;
    let bestSum = -Infinity;
    for (let j = 0; j < ages; j++) {
      const age = j * 0.5;
      let sum = 0;
      let w = 1;
      for (let p = n - 1 - age; p >= 1; p -= beat) {
        const i = Math.floor(p);
        const f = p - i;
        sum += w * (this.mixed[i] * (1 - f) + (i + 1 < n ? this.mixed[i + 1] * f : 0));
        w *= 0.93;
      }
      this.phaseScores[j] = sum;
      if (sum > bestSum) {
        bestSum = sum;
        bestAge = age;
      }
    }
    if (sameTempo) {
      let nearSum = -Infinity;
      let nearAge = 0;
      for (let j = 0; j < ages; j++) {
        const away = Math.abs((((j * 0.5 - expected) / beat) % 1 + 1.5) % 1 - 0.5);
        if (away < 0.1 && this.phaseScores[j] > nearSum) {
          nearSum = this.phaseScores[j];
          nearAge = j * 0.5;
        }
      }
      if (nearSum > bestSum * KEEP_PHASE_RATIO) bestAge = nearAge;
    }
    this.estimate.phase = (((bestAge + this.slotClock / SLOT_MS) / beat) % 1 + 1) % 1;
  }
}
