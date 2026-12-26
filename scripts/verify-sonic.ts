/**
 * Deterministic Node 22 DSP & Motion Verification Suite for Sonic Lab
 *
 * Imports the EXACT production modules:
 *   - SignalAnalyzer (src/audio/SignalAnalyzer.ts)
 *   - BeatClock      (src/audio/BeatClock.ts)
 *   - SongStructure  (src/audio/SongStructure.ts)
 *   - MotionLayer    (src/motion/MotionLayer.ts)
 *
 * Runs synthetic 44.1 kHz PCM through:
 *   - Real in-place Radix-2 FFT (4096 Hann-windowed, dB -92..-10 -> 0..255)
 *   - Real 1024-sample time-domain kick window
 *   - Exact 60 fps visual steps (dtMs = 16.6667, 735 PCM samples/frame)
 *   - Both `device` (clean) and `mic` (95 Hz 2-pole HPF, +4 dB @ 1.2 kHz, -38 dB noise, echo tail)
 */

import { SignalAnalyzer, readBandEnergy, type SignalSourceType } from '../src/audio/SignalAnalyzer.ts';
import { BeatClock } from '../src/audio/BeatClock.ts';
import { SongStructure, type MusicalState } from '../src/audio/SongStructure.ts';
import {
  MotionLayer,
  MOTION_SPECTRUM_BINS,
  MOTION_WAVEFORM_SAMPLES,
  type MotionFrame,
  type MotionLayerInput,
} from '../src/motion/MotionLayer.ts';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------
const SAMPLE_RATE = 44100;
const FPS = 60;
const SAMPLES_PER_FRAME = 735; // exact: 44100 / 60 = 735
const DT_MS = 1000 / FPS; // 16.666666...
const FFT_SIZE = 4096;
const HALF_FFT = FFT_SIZE / 2; // 2048 bins
const KICK_WIN_SIZE = 1024;
const MIN_DB = -92;
const MAX_DB = -10;
const ANALYSER_SMOOTHING = 0.14; // matches AudioEngine.ts

// ---------------------------------------------------------------------------
// Deterministic PRNG (Mulberry32)
// ---------------------------------------------------------------------------
function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// Real in-place Radix-2 Cooley-Tukey FFT (4096 Hann-windowed)
// ---------------------------------------------------------------------------
class Radix2FFT {
  public readonly size: number;
  private readonly bitRev: Uint32Array;
  private readonly cosTable: Float64Array;
  private readonly sinTable: Float64Array;
  private readonly hann: Float64Array;
  private readonly re: Float64Array;
  private readonly im: Float64Array;
  private readonly prevMag: Float64Array;

  constructor(size: number) {
    this.size = size;
    this.bitRev = new Uint32Array(size);
    const bits = Math.log2(size) | 0;
    for (let i = 0; i < size; i++) {
      let r = 0;
      let x = i;
      for (let b = 0; b < bits; b++) {
        r = (r << 1) | (x & 1);
        x >>>= 1;
      }
      this.bitRev[i] = r;
    }

    const half = size >> 1;
    this.cosTable = new Float64Array(half);
    this.sinTable = new Float64Array(half);
    for (let i = 0; i < half; i++) {
      const ang = (-2 * Math.PI * i) / size;
      this.cosTable[i] = Math.cos(ang);
      this.sinTable[i] = Math.sin(ang);
    }

    this.hann = new Float64Array(size);
    for (let i = 0; i < size; i++) {
      this.hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (size - 1)));
    }

    this.re = new Float64Array(size);
    this.im = new Float64Array(size);
    this.prevMag = new Float64Array(half);
  }

  public resetSmoothing(): void {
    this.prevMag.fill(0);
  }

  /**
   * Computes 2048 magnitude bins scaled to 0..255 matching Web Audio AnalyserNode
   * (minDecibels = -92, maxDecibels = -10, smoothingTimeConstant = 0.14).
   */
  public analyzeToByteBins(ring: Float32Array, writePos: number, outBins: Uint8Array): void {
    const N = this.size;
    const mask = N - 1;
    const re = this.re;
    const im = this.im;
    const hann = this.hann;

    // Copy oldest -> newest from ring buffer with Hann window
    for (let i = 0; i < N; i++) {
      const idx = (writePos + i) & mask;
      const sample = ring[idx];
      const rev = this.bitRev[i];
      re[rev] = (Number.isFinite(sample) ? sample : 0) * hann[i];
      im[rev] = 0;
    }

    // Iterative Cooley-Tukey butterflies
    for (let len = 2; len <= N; len <<= 1) {
      const halfLen = len >> 1;
      const step = N / len;
      for (let i = 0; i < N; i += len) {
        let tw = 0;
        for (let j = 0; j < halfLen; j++) {
          const c = this.cosTable[tw];
          const s = this.sinTable[tw];
          tw += step;
          const idx1 = i + j;
          const idx2 = idx1 + halfLen;
          const tr = re[idx2] * c - im[idx2] * s;
          const ti = re[idx2] * s + im[idx2] * c;
          re[idx2] = re[idx1] - tr;
          im[idx2] = im[idx1] - ti;
          re[idx1] += tr;
          im[idx1] += ti;
        }
      }
    }

    const invN = 1 / N;
    const dbRange = MAX_DB - MIN_DB;
    const half = N >> 1;
    for (let k = 0; k < half; k++) {
      const rawMag = Math.hypot(re[k], im[k]) * invN;
      const mag = ANALYSER_SMOOTHING * this.prevMag[k] + (1 - ANALYSER_SMOOTHING) * rawMag;
      this.prevMag[k] = mag;
      const db = 20 * Math.log10(mag > 1e-12 ? mag : 1e-12);
      const norm = (db - MIN_DB) / dbRange;
      const b = norm <= 0 ? 0 : norm >= 1 ? 255 : Math.floor(norm * 255);
      outBins[k] = b;
    }
  }
}

// ---------------------------------------------------------------------------
// Biquad Filters for realistic Mic Acoustic Coloring
// ---------------------------------------------------------------------------
interface Biquad {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
  x1: number;
  x2: number;
  y1: number;
  y2: number;
}

function makeHighPass(sr: number, fc: number, q = 0.7071): Biquad {
  const w0 = (2 * Math.PI * fc) / sr;
  const cosW = Math.cos(w0);
  const sinW = Math.sin(w0);
  const alpha = sinW / (2 * q);
  const a0 = 1 + alpha;
  return {
    b0: (1 + cosW) / 2 / a0,
    b1: -(1 + cosW) / a0,
    b2: (1 + cosW) / 2 / a0,
    a1: (-2 * cosW) / a0,
    a2: (1 - alpha) / a0,
    x1: 0, x2: 0, y1: 0, y2: 0,
  };
}

function makePeakingEQ(sr: number, fc: number, gainDb: number, q = 1.1): Biquad {
  const A = Math.pow(10, gainDb / 40);
  const w0 = (2 * Math.PI * fc) / sr;
  const cosW = Math.cos(w0);
  const sinW = Math.sin(w0);
  const alpha = sinW / (2 * q);
  const a0 = 1 + alpha / A;
  return {
    b0: (1 + alpha * A) / a0,
    b1: (-2 * cosW) / a0,
    b2: (1 - alpha * A) / a0,
    a1: (-2 * cosW) / a0,
    a2: (1 - alpha / A) / a0,
    x1: 0, x2: 0, y1: 0, y2: 0,
  };
}

function processBiquad(bq: Biquad, x: number): number {
  const y = bq.b0 * x + bq.b1 * bq.x1 + bq.b2 * bq.x2 - bq.a1 * bq.y1 - bq.a2 * bq.y2;
  bq.x2 = bq.x1;
  bq.x1 = x;
  bq.y2 = bq.y1;
  bq.y1 = y;
  return y;
}

class MicPathProcessor {
  private readonly hpf = makeHighPass(SAMPLE_RATE, 95, 0.7071);
  private readonly midPeak = makePeakingEQ(SAMPLE_RATE, 1200, 4.0, 1.0);
  // Short room echo tail (~38 ms & ~63 ms taps)
  private readonly delayBuf1 = new Float32Array(Math.round(0.038 * SAMPLE_RATE));
  private readonly delayBuf2 = new Float32Array(Math.round(0.063 * SAMPLE_RATE));
  private idx1 = 0;
  private idx2 = 0;
  private readonly noiseAmp = Math.pow(10, -38 / 20); // -38 dB room floor
  private readonly rng = createRng(0x51a9c0de);

  public process(x: number): number {
    // 2-pole 95 Hz HPF + gentle 1.2 kHz +4 dB mid resonance
    let y = processBiquad(this.hpf, x);
    y = processBiquad(this.midPeak, y);

    // Short room early reflections / echo tail
    const e1 = this.delayBuf1[this.idx1];
    const e2 = this.delayBuf2[this.idx2];
    this.delayBuf1[this.idx1] = y + e1 * 0.22;
    this.delayBuf2[this.idx2] = y + e2 * 0.16;
    this.idx1 = (this.idx1 + 1) % this.delayBuf1.length;
    this.idx2 = (this.idx2 + 1) % this.delayBuf2.length;

    const white = (this.rng() * 2 - 1) * this.noiseAmp;
    return y * 0.88 + e1 * 0.24 + e2 * 0.14 + white;
  }
}

// ---------------------------------------------------------------------------
// Instrumental Dance Track Synthesis (NO vocals)
// ---------------------------------------------------------------------------
interface DanceTrackSpec {
  id: string;
  bpm: number;
  durationSec: number;
  breakdownStartSec: number;
  buildStartSec: number;
  dropNominalSec: number;
  dropActualSec: number; // snapped to exact beat boundary so tempo grid is seamless
  kickPitchStart: number;
  kickPitchEnd: number;
  subFreq: number;
  chordFreqs: readonly number[];
  seed: number;
}

function makeDanceTrack(
  id: string,
  bpm: number,
  breakdownStartSec: number,
  buildStartSec: number,
  dropNominalSec: number,
  durationSec: number,
  kickPitchStart: number,
  kickPitchEnd: number,
  subFreq: number,
  chordFreqs: readonly number[],
  seed: number
): DanceTrackSpec {
  const beatSec = 60 / bpm;
  const dropBeatIdx = Math.round(dropNominalSec / beatSec);
  return {
    id,
    bpm,
    durationSec,
    breakdownStartSec,
    buildStartSec,
    dropNominalSec,
    dropActualSec: dropBeatIdx * beatSec,
    kickPitchStart,
    kickPitchEnd,
    subFreq,
    chordFreqs,
    seed,
  };
}

interface SynthesizedTrack {
  id: string;
  durationSec: number;
  samples: Float32Array;
  groundTruthBeatsSec: number[];
  /** Segments where beat error should be scored */
  evalIntervalsSec: Array<[number, number]>;
  breakdownIntervalSec?: [number, number];
  dropTimeSec?: number;
  /** True for stress-75s */
  isStress?: boolean;
  /** Source switch events (sec -> next source) for stress track */
  sourceSwitches?: Array<{ timeSec: number; source: SignalSourceType }>;
  /** Stall / NaN / Infinity injection start time (sec) */
  stallStartSec?: number;
  /** Tempo jump info for stress track */
  tempoJump?: { timeSec: number; fromBpm: number; toBpm: number };
  /** Overlap interval for stress track */
  overlapIntervalSec?: [number, number];
  /** Silence interval */
  silenceIntervalSec?: [number, number];
  /** Spike interval */
  spikeIntervalSec?: [number, number];
  /** Track change time */
  trackChangeSec?: number;
}

function synthKick(dt: number, fStart: number, fEnd: number, decay = 0.095, amp = 0.85): number {
  if (dt < 0 || dt > 0.36) return 0;
  // Smooth frequency sweep integral: f(t) = fEnd + (fStart - fEnd) * exp(-t / tau)
  const tau = 0.028;
  const phase = 2 * Math.PI * (fEnd * dt + (fStart - fEnd) * tau * (1 - Math.exp(-dt / tau)));
  const env = Math.exp(-dt / decay);
  const click = dt < 0.005 ? Math.sin(2 * Math.PI * 1850 * dt) * (1 - dt / 0.005) * 0.28 : 0;
  return (Math.sin(phase) * env + click) * amp;
}

function synthHat(dt: number, rngVal: number, decay = 0.045, amp = 0.28): number {
  if (dt < 0 || dt > 0.16) return 0;
  // Deterministic crisp high-frequency shimmer
  const env = Math.exp(-dt / decay);
  const metallic =
    Math.sin(2 * Math.PI * 6350 * dt) * 0.35 +
    Math.sin(2 * Math.PI * 8420 * dt) * 0.35 +
    Math.sin(2 * Math.PI * 11200 * dt) * 0.25 +
    (rngVal * 2 - 1) * 0.55;
  return metallic * env * amp;
}

function synthChordStab(dt: number, freqs: readonly number[], decay = 0.22, amp = 0.14): number {
  if (dt < 0 || dt > 0.65) return 0;
  const env = Math.exp(-dt / decay) * (1 - Math.exp(-dt / 0.006));
  let s = 0;
  for (let i = 0; i < freqs.length; i++) {
    const f = freqs[i];
    s += Math.sin(2 * Math.PI * f * dt) + 0.32 * Math.sin(2 * Math.PI * f * 2 * dt);
  }
  return (s / freqs.length) * env * amp;
}

function synthesizeDanceTrack(spec: DanceTrackSpec): SynthesizedTrack {
  const totalSamples = Math.round(spec.durationSec * SAMPLE_RATE);
  const samples = new Float32Array(totalSamples);
  const beatSec = 60 / spec.bpm;
  const rng = createRng(spec.seed);

  const groundTruthBeatsSec: number[] = [];
  for (let t = 0; t < spec.durationSec; t += beatSec) {
    groundTruthBeatsSec.push(t);
  }

  for (let i = 0; i < totalSamples; i++) {
    const t = i / SAMPLE_RATE;
    const totalBeats = t / beatSec;
    const beatIdx = Math.floor(totalBeats);
    const beatPos = t - beatIdx * beatSec;
    const step16Idx = Math.floor(totalBeats * 4);
    const step16 = step16Idx % 16;
    const stepPos = t - step16Idx * (beatSec / 4);

    const isGroove = t < spec.breakdownStartSec || t >= spec.dropActualSec;
    const isBreakdown = t >= spec.breakdownStartSec && t < spec.buildStartSec;
    const isBuild = t >= spec.buildStartSec && t < spec.dropActualSec;
    const isPostDrop = t >= spec.dropActualSec && t < spec.dropActualSec + 4.0;

    let out = 0;
    const hatNoise = rng();

    if (isGroove) {
      const dropBoost = isPostDrop ? 1.24 : 1.0;

      // 1. Punchy 4-on-the-floor kick
      out += synthKick(beatPos, spec.kickPitchStart, spec.kickPitchEnd, 0.095, 0.72 * dropBoost);

      // 2. Sidechained sub bass (ducks under kick, rises cleanly on offbeat)
      const sidechain = 1 - Math.exp(-beatPos / 0.085);
      const subNote = spec.subFreq * (Math.floor(beatIdx / 8) % 2 === 0 ? 1 : 0.8909);
      out += Math.sin(2 * Math.PI * subNote * t) * sidechain * 0.24 * dropBoost;

      // 3. Offbeat open hi-hat + gentle 16th ghost hat
      if (step16 % 4 === 2) {
        out += synthHat(stepPos, hatNoise, 0.055, 0.22 * dropBoost);
      } else if (step16 % 2 === 1) {
        out += synthHat(stepPos, hatNoise, 0.02, 0.06);
      }

      // 4. Dub chord stabs (steps 6, 10, 14) + subtle pad
      if (step16 === 6 || step16 === 10 || step16 === 14) {
        out += synthChordStab(stepPos, spec.chordFreqs, 0.18, 0.15 * dropBoost);
      }
      out += synthChordStab(beatPos % 2, spec.chordFreqs, 1.5, 0.045);

      // Subtle snare/clap on 2 & 4
      if (beatIdx % 2 === 1 && beatPos < 0.12) {
        const sEnv = Math.exp(-beatPos / 0.042);
        out += ((rng() * 2 - 1) * 0.14 + Math.sin(2 * Math.PI * 240 * beatPos) * 0.10) * sEnv;
      }
    } else if (isBreakdown) {
      // Kicks & sub completely withheld — airy dub pad & sparse chord shimmer
      const padEnv = 0.7 + 0.3 * Math.sin(2 * Math.PI * 0.28 * t);
      for (let c = 0; c < spec.chordFreqs.length; c++) {
        const f = spec.chordFreqs[c] * 1.5;
        out += Math.sin(2 * Math.PI * f * t) * 0.036 * padEnv;
      }
      if (step16 === 6 || step16 === 14) {
        out += synthChordStab(stepPos, spec.chordFreqs, 0.25, 0.08);
      }
    } else if (isBuild) {
      // Rising tension: ascending pitch riser + accelerating hats + bright snare roll (still no sub/kick)
      const u = (t - spec.buildStartSec) / Math.max(0.1, spec.dropActualSec - spec.buildStartSec);
      const riserFreq = 320 * Math.pow(8.5, u);
      const riserAmp = 0.03 + u * 0.14;
      out += (Math.sin(2 * Math.PI * riserFreq * t) + (rng() * 2 - 1) * (0.04 + u * 0.14)) * riserAmp;

      // Accelerating snare/hat ticks (quarter -> eighth -> sixteenth)
      const rollDiv = u < 0.35 ? 1 : u < 0.7 ? 2 : 4;
      const rollPeriod = beatSec / rollDiv;
      const rollPos = t - Math.floor(t / rollPeriod) * rollPeriod;
      out += synthHat(rollPos, hatNoise, 0.032, 0.14 + u * 0.22);
      if (rollPos < 0.08) {
        out += ((rng() * 2 - 1) * 0.10 + Math.sin(2 * Math.PI * 420 * rollPos) * 0.05) *
          Math.exp(-rollPos / 0.025) * (0.5 + u * 0.9);
      }

      // Brief 1-beat breath gap right before the drop? Keep riser building straight into drop kick
      if (t > spec.dropActualSec - 0.18) {
        out *= 0.25;
      }
    }

    // Gentle mastering soft clip
    samples[i] = Math.tanh(out * 1.15);
  }

  return {
    id: spec.id,
    durationSec: spec.durationSec,
    samples,
    groundTruthBeatsSec,
    evalIntervalsSec: [
      [4.0, spec.breakdownStartSec],
      [spec.dropActualSec + 0.5, spec.durationSec],
    ],
    breakdownIntervalSec: [spec.breakdownStartSec, spec.buildStartSec],
    dropTimeSec: spec.dropActualSec,
  };
}

function synthesizeStressTrack(): SynthesizedTrack {
  const durationSec = 75;
  const totalSamples = Math.round(durationSec * SAMPLE_RATE);
  const samples = new Float32Array(totalSamples);
  const rng = createRng(0x75572e55);

  const chordsA = [220, 261.63, 329.63, 392.0]; // A minor 7
  const chordsB = [1380, 1760, 2349, 3136]; // bright high mid/air chord (hard cut)
  const chordsC = [329.63, 415.3, 493.88, 659.25]; // E major bright shift (track change)

  const groundTruthBeatsSec: number[] = [];

  // Phase 1: 0–27s @ 126 BPM
  const p1 = 60 / 126;
  for (let t = 0; t < 27; t += p1) groundTruthBeatsSec.push(t);
  // Phase 2: 27–39s @ 138 BPM (continuous from 27s)
  const p2 = 60 / 138;
  for (let t = 27; t < 39; t += p2) groundTruthBeatsSec.push(t);
  // Phase 3: 39–49s @ 132 BPM
  const p3 = 60 / 132;
  for (let t = 39; t < 49; t += p3) groundTruthBeatsSec.push(t);
  // Phase 4: 59–75s @ 132 BPM (resume clean single track after overlap 49–59s)
  for (let t = 59; t < 75; t += p3) groundTruthBeatsSec.push(t);

  for (let i = 0; i < totalSamples; i++) {
    const t = i / SAMPLE_RATE;
    const n = rng();
    let out = 0;

    if (t < 10) {
      // 0–10s: steady 126 BPM groove
      const beatPos = t % p1;
      const stepPos = t % (p1 / 4);
      const step16 = Math.floor((t / p1) * 4) % 16;
      out += synthKick(beatPos, 152, 50, 0.09, 0.72);
      out += Math.sin(2 * Math.PI * 55 * t) * (1 - Math.exp(-beatPos / 0.08)) * 0.22;
      if (step16 % 4 === 2) out += synthHat(stepPos, n, 0.05, 0.20);
      if (step16 === 6 || step16 === 14) out += synthChordStab(stepPos, chordsA, 0.16, 0.12);
    } else if (t < 15) {
      // 10–15s: hard cut (sudden bright mid/air synth chord + 126 BPM)
      const beatPos = t % p1;
      const stepPos = t % (p1 / 4);
      const step16 = Math.floor((t / p1) * 4) % 16;
      out += synthKick(beatPos, 165, 58, 0.08, 0.64);
      // Sudden bright chord bed
      for (let c = 0; c < chordsB.length; c++) {
        out += Math.sin(2 * Math.PI * chordsB[c] * t) * 0.09;
      }
      if (step16 % 2 === 1) out += synthHat(stepPos, n, 0.055, 0.26);
    } else if (t < 21) {
      // 15–21s: total silence
      out = 0;
    } else if (t < 27) {
      // 21–27s: sudden +18 dB loudness spike (10^(18/20) = 7.94x gain, clipped hard to ±1.0)
      const beatPos = t % p1;
      const stepPos = t % (p1 / 4);
      const step16 = Math.floor((t / p1) * 4) % 16;
      const base =
        synthKick(beatPos, 152, 50, 0.09, 0.72) +
        Math.sin(2 * Math.PI * 55 * t) * (1 - Math.exp(-beatPos / 0.08)) * 0.22 +
        (step16 % 4 === 2 ? synthHat(stepPos, n, 0.05, 0.20) : 0);
      const spikeGain = Math.pow(10, 18 / 20); // ~7.94x (+18 dB)
      out = Math.max(-1, Math.min(1, base * spikeGain * 0.55));
    } else if (t < 39) {
      // 27–39s: tempo jump 126 -> 138 BPM
      const localT = t - 27;
      const beatPos = localT % p2;
      const stepPos = localT % (p2 / 4);
      const step16 = Math.floor((localT / p2) * 4) % 16;
      out += synthKick(beatPos, 160, 52, 0.085, 0.74);
      out += Math.sin(2 * Math.PI * 58 * t) * (1 - Math.exp(-beatPos / 0.075)) * 0.22;
      if (step16 % 4 === 2) out += synthHat(stepPos, n, 0.045, 0.21);
      if (step16 === 6 || step16 === 14) out += synthChordStab(stepPos, chordsA, 0.14, 0.12);
    } else if (t < 49) {
      // 39–49s: track change (centroid & key shift to 132 BPM)
      const localT = t - 39;
      const beatPos = localT % p3;
      const stepPos = localT % (p3 / 4);
      const step16 = Math.floor((localT / p3) * 4) % 16;
      out += synthKick(beatPos, 185, 62, 0.075, 0.68);
      for (let c = 0; c < chordsC.length; c++) {
        out += Math.sin(2 * Math.PI * chordsC[c] * 2.1 * t) * 0.065;
      }
      if (step16 % 2 === 0) out += synthHat(stepPos, n, 0.04, 0.20);
      if (step16 === 4 || step16 === 12) out += synthChordStab(stepPos, chordsB, 0.14, 0.13);
    } else if (t < 59) {
      // 49–59s: two overlapping tracks (132 BPM + 141 BPM clashing kicks simultaneously)
      const localT = t - 49;
      const pClash = 60 / 141;
      const b1 = localT % p3;
      const b2 = (localT + 0.19) % pClash;
      out += synthKick(b1, 156, 52, 0.085, 0.56);
      out += synthKick(b2, 168, 56, 0.08, 0.54);
      out += synthHat(localT % (p3 / 2), n, 0.04, 0.14);
      out += synthHat((localT + 0.11) % (pClash / 2), n, 0.04, 0.14);
    } else {
      // 59–75s: clean 132 BPM groove through input switching (59–67s) and stall injection (67–75s)
      const localT = t - 59;
      const beatPos = localT % p3;
      const stepPos = localT % (p3 / 4);
      const step16 = Math.floor((localT / p3) * 4) % 16;
      out += synthKick(beatPos, 156, 50, 0.09, 0.72);
      out += Math.sin(2 * Math.PI * 55 * t) * (1 - Math.exp(-beatPos / 0.08)) * 0.22;
      if (step16 % 4 === 2) out += synthHat(stepPos, n, 0.048, 0.20);
      if (step16 === 6 || step16 === 14) out += synthChordStab(stepPos, chordsA, 0.15, 0.12);
    }

    samples[i] = t >= 21 && t < 27 ? out : Math.tanh(out * 1.1);
  }

  return {
    id: 'stress-75s',
    durationSec,
    samples,
    groundTruthBeatsSec,
    evalIntervalsSec: [
      [4.0, 10.0],
      [10.5, 15.0],
      [31.0, 39.0], // after tempo jump settle
      [43.0, 49.0], // after track change settle
      [60.0, 67.0],
    ],
    isStress: true,
    silenceIntervalSec: [15, 21],
    spikeIntervalSec: [21, 27],
    tempoJump: { timeSec: 27, fromBpm: 126, toBpm: 138 },
    trackChangeSec: 39,
    overlapIntervalSec: [49, 59],
    sourceSwitches: [
      { timeSec: 59, source: 'device' },
      { timeSec: 61, source: 'mic' },
      { timeSec: 63, source: 'demo' },
      { timeSec: 65, source: 'device' },
    ],
    stallStartSec: 67,
  };
}

// ---------------------------------------------------------------------------
// Production AudioEngine adaptive helpers (mirrored exactly from src/audio/AudioEngine.ts)
// ---------------------------------------------------------------------------
function softKnee(x: number): number {
  if (!Number.isFinite(x) || x <= 0) return 0;
  if (x <= 0.72) return x;
  const excess = x - 0.72;
  const v = 0.72 + (excess / (0.28 + excess)) * 0.28;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothAsymmetric(
  current: number,
  target: number,
  dtMs: number,
  attackMs: number,
  releaseMs: number
): number {
  const tau = target > current ? Math.max(2, attackMs) : Math.max(12, releaseMs);
  const alpha = 1 - Math.exp(-dtMs / tau);
  return current + (target - current) * alpha;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

// ---------------------------------------------------------------------------
// Study 01 & Study 02 Exact Simulation Helpers
// ---------------------------------------------------------------------------
const SHUTTER_SLATS = 20;
const SLAT_GEOMETRY = (() => {
  const arr: Array<{ t: number; specBin: number }> = [];
  for (let i = 0; i < SHUTTER_SLATS; i++) {
    const t = (i + 0.5) / SHUTTER_SLATS;
    arr.push({ t, specBin: Math.min(63, Math.floor(t * 48)) });
  }
  return arr;
})();

function createStudy01Sim() {
  const prevDx = new Float32Array(SHUTTER_SLATS);
  let maxDeltaPx = 0;
  return {
    step(frame: Readonly<MotionFrame>): number {
      const vpScale = 1.0; // 1440x900 reference
      const frameScale = Math.min(1, frame.dtSec / (1 / 60));
      const maxDxDelta = 4.0 * frameScale;
      const dxEase = 0.16 * frameScale;

      const idleWeight = frame.playing ? frame.calmIdle : 1;
      const activityScale = 1 - 0.65 * idleWeight;
      const buildOsc = frame.buildMix * frame.sceneTension;
      const structureSpread = clamp(
        1 - frame.breakdownMix * 0.52 - frame.buildMix * 0.14 + frame.dropMix * 0.36,
        0.42,
        1.38
      );
      const baseWaveSpeed = 1.05 + buildOsc * 0.45 - frame.breakdownMix * 0.32;
      const cosAmp = 0.38 - frame.breakdownMix * 0.12;
      const rawAmpBase =
        (26 +
          frame.kickPulse * 24 +
          frame.beatPulse * 14 +
          frame.energy * 14 +
          frame.snarePulse * 6 +
          buildOsc * 8) *
        activityScale *
        structureSpread *
        vpScale;
      const specAmpScale = 14 * activityScale * structureSpread * vpScale;

      let frameMax = 0;
      for (let i = 0; i < SHUTTER_SLATS; i++) {
        const geo = SLAT_GEOMETRY[i];
        const spec = frame.spectrum[geo.specBin];
        const dropSCurve = Math.sin((geo.t - 0.5) * Math.PI * 2.0);
        const wave =
          Math.sin(
            geo.t * Math.PI * 3.0 +
              frame.driftTime * baseWaveSpeed +
              frame.kickPulse * 1.15 +
              frame.snarePulse * 0.35 +
              buildOsc * 0.65
          ) *
            0.62 +
          Math.cos(geo.t * Math.PI * 5.0 - frame.driftTime * 0.68 - frame.subWeight * 1.15) *
            cosAmp +
          dropSCurve * frame.dropMix * 0.55;
        const targetDx = wave * 0.62 * (rawAmpBase + spec * specAmpScale);
        const dx = prevDx[i] + clamp((targetDx - prevDx[i]) * dxEase, -maxDxDelta, maxDxDelta);
        const delta = Math.abs(dx - prevDx[i]);
        prevDx[i] = dx;
        if (delta > frameMax) frameMax = delta;
      }
      if (frameMax > maxDeltaPx) maxDeltaPx = frameMax;
      return frameMax;
    },
    getMaxDeltaPx: () => maxDeltaPx,
  };
}

const S02_COLS = 20;
function mapSpectrumToColumns(frame: Readonly<MotionFrame>, out: Float32Array): void {
  const spec = frame.spectrum;
  const specLen = spec.length;
  const {
    subWeight,
    kickPulse,
    midBody,
    airShimmer,
    beatPulse,
    energy,
    breakdownMix,
    buildMix,
    dropMix,
    sceneTension,
    luminanceBoost,
    calmIdle,
    driftTime,
    idleBreath,
  } = frame;

  const breakdownFactor = 1.0 - breakdownMix * 0.42;
  const dropGain = 1.0 + dropMix * 0.62 + luminanceBoost * 0.14;
  const kneeStart = 0.58 + buildMix * 0.14 + dropMix * 0.26;
  const kneeSlope = 0.26 + dropMix * 0.24;
  const activeFloor = 0.055 + idleBreath * 0.02 + breakdownMix * 0.04;

  for (let c = 0; c < S02_COLS; c++) {
    const u = c / (S02_COLS - 1);
    const startIdx = Math.floor(Math.pow(u, 1.08) * (specLen - 4));
    const endIdx = Math.min(
      specLen - 1,
      Math.max(startIdx + 1, Math.floor(Math.pow((c + 1) / S02_COLS, 1.08) * (specLen - 1)))
    );
    let specSum = 0;
    let count = 0;
    for (let b = startIdx; b <= endIdx; b++) {
      specSum += spec[b];
      count++;
    }
    const specVal = count > 0 ? specSum / count : 0;

    const wSub = Math.exp(-Math.pow((c - 0.8) / 2.1, 2));
    const wKick = Math.exp(-Math.pow((c - 3.8) / 2.35, 2));
    const wMid = Math.exp(-Math.pow((c - 11.0) / 3.9, 2));
    const wAir = Math.exp(-Math.pow((c - 17.6) / 2.6, 2));

    const envVal =
      subWeight * 0.54 * wSub +
      (kickPulse * 0.64 + beatPulse * 0.24) * wKick +
      midBody * 0.60 * wMid +
      airShimmer * 0.62 * wAir;

    const contour = 0.93 + 0.07 * Math.sin(c * 0.95 + 0.4 + driftTime * 0.22);
    const upperFocus = clamp((u - 0.30) / 0.70, 0, 1);
    const buildLift = buildMix * sceneTension * (0.12 + 0.36 * upperFocus);
    const baseRaw = (specVal * 0.48 + envVal * 0.60 + energy * 0.16) * contour;
    const structured = (baseRaw * breakdownFactor + buildLift) * dropGain;
    const shaped =
      structured > kneeStart ? kneeStart + (structured - kneeStart) * kneeSlope : structured;
    const activeLevel = Math.max(activeFloor, shaped);
    const idleWave =
      0.155 +
      0.036 * Math.sin(driftTime * 0.95 + u * 4.6) +
      0.017 * Math.sin(driftTime * 0.52 - u * 2.2) +
      0.014 * (idleBreath - 0.5);
    out[c] = clamp(activeLevel * (1 - calmIdle) + idleWave * calmIdle, 0, 1);
  }
}

// ---------------------------------------------------------------------------
// Stats helpers
// ---------------------------------------------------------------------------
function median(vals: number[]): number {
  if (vals.length === 0) return NaN;
  const s = vals.slice().sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) * 0.5;
}

function maxAbs(vals: number[]): number {
  let m = 0;
  for (const v of vals) {
    const a = Math.abs(v);
    if (a > m) m = a;
  }
  return m;
}

function inAnyInterval(tSec: number, intervals: Array<[number, number]>): boolean {
  for (const [a, b] of intervals) {
    if (tSec >= a && tSec < b) return true;
  }
  return false;
}

function checkFrameFinite(f: Readonly<MotionFrame>): number {
  let bad = 0;
  const nums = [
    f.dtSec, f.dtMs, f.elapsedSec, f.driftTime, f.idleBreath,
    f.kickPulse, f.snarePulse, f.hatPulse, f.beatPulse, f.anticipation,
    f.energy, f.subWeight, f.midBody, f.airShimmer, f.colorShift,
    f.cameraZoom, f.cameraSway, f.sceneTension, f.luminanceBoost,
    f.flashCount1s, f.breakdownMix, f.buildMix, f.dropMix, f.calmIdle,
    f.bpm, f.beatPhase, f.nextBeatMs, f.beatConfidence, f.structureConfidence,
    f.timestamp,
  ];
  for (const v of nums) if (!Number.isFinite(v)) bad++;
  for (let i = 0; i < f.spectrum.length; i++) if (!Number.isFinite(f.spectrum[i])) bad++;
  for (let i = 0; i < f.waveform.length; i++) if (!Number.isFinite(f.waveform[i])) bad++;
  return bad;
}

// ---------------------------------------------------------------------------
// Track Runner
// ---------------------------------------------------------------------------
interface TrackMetrics {
  trackId: string;
  path: 'device' | 'mic';
  beatAbsErrorsMs: number[];
  beatSignedErrorsMs: number[];
  peakAlignMs: number[];
  missedDrops: number;
  falseDrops: number;
  falseDropTimes: Array<{ timeSec: number; note: string }>;
  detectedDropTimes: number[];
  trueDropTimeSec: number | null;
  breakdownStartBpm: number | null;
  breakdownEndBpm: number | null;
  breakdownDriftBpm: number | null;
  breakdownMaxDriftBpm: number | null;
  breakdownHoldRatio: number | null;
  maxFlashCount1sInternal: number;
  maxLumRiseEvents1sExternal: number;
  study01MaxSlatDeltaPx: number;
  study02GrooveAvgFillPct: number;
  study02PeakDropAvgFillPct: number;
  study02PeakDropMaxColPct: number;
  nanInfCount: number;
  maxEnergyJump: number;
  maxLumJump: number;
  // Stress-specific
  silenceDriftDelta: number;
  silenceCalmIdleStart: number;
  silenceCalmIdleEnd: number;
  overlapAmbiguousTriggered: boolean;
  overlapAmbiguousFrames: number;
  overlapMinConfidence: number;
  overlapMaxCalmIdle: number;
  tempoJumpMaxPhaseExcess: number;
  tempoJumpFinalBpm: number;
  tempoJumpSettledErrBpm: number;
  switchMaxEnergyJump: number;
  switchMaxLumJump: number;
  stallNanInfCount: number;
  stallMaxEnergyJump: number;
  stallMaxLumJump: number;
  stallMaxDtSec: number;
}

function classifyStressSegment(tSec: number): string {
  if (tSec < 10) return 'groove-126';
  if (tSec < 15) return 'hard-cut';
  if (tSec < 21) return 'silence';
  if (tSec < 27) return 'spike+18dB';
  if (tSec < 39) return 'tempo-jump';
  if (tSec < 49) return 'track-change';
  if (tSec < 59) return 'overlap-132+141';
  if (tSec < 67) return 'input-switch';
  return 'stall-nan-inf';
}

function runTrack(track: SynthesizedTrack, path: 'device' | 'mic'): TrackMetrics {
  const fft = new Radix2FFT(FFT_SIZE);
  const micProc = new MicPathProcessor();
  const analyzer = new SignalAnalyzer();
  const beatClock = new BeatClock(125);
  const songStructure = new SongStructure();
  const motionLayer = new MotionLayer();
  const study01 = createStudy01Sim();
  const s02Cols = new Float32Array(S02_COLS);

  const ring = new Float32Array(FFT_SIZE);
  let ringWritePos = 0;
  const freqBins = new Uint8Array(HALF_FFT);
  const kickWindow = new Float32Array(KICK_WIN_SIZE);
  const spectrum = new Float32Array(MOTION_SPECTRUM_BINS);
  const waveform = new Float32Array(MOTION_WAVEFORM_SAMPLES);

  // Adaptive band trackers (matching AudioEngine.ts)
  let peakSub = 0.35, peakKick = 0.35, peakMid = 0.35, peakAir = 0.35, peakSpec = 0.35;
  let floorSub = 0, floorKick = 0, floorMid = 0, floorAir = 0;
  let smoothSub = 0, smoothKick = 0, smoothMid = 0, smoothAir = 0, smoothEnergy = 0.34;
  let snarePulse = 0, hatPulse = 0;
  let avgNovelty = 0.14;
  let lastCutNotifyMs = -10000;
  const sensitivity = 1.0;
  const attackMs = 18;
  const releaseMs = 220;

  let currentSource: SignalSourceType = path;
  let activeMicPath = path === 'mic';

  const updateAdaptiveBand = (raw: number, dtMs: number, band: 'sub' | 'kick' | 'mid' | 'air'): number => {
    let peak = band === 'sub' ? peakSub : band === 'kick' ? peakKick : band === 'mid' ? peakMid : peakAir;
    let floor = band === 'sub' ? floorSub : band === 'kick' ? floorKick : band === 'mid' ? floorMid : floorAir;
    const peakTau = raw > peak ? 90 : 3800;
    peak += (raw - peak) * (1 - Math.exp(-dtMs / peakTau));
    if (peak < 0.18) peak = 0.18;
    const floorTau = raw < floor ? 250 : 5000;
    floor += (raw - floor) * (1 - Math.exp(-dtMs / floorTau));
    if (floor > 0.35) floor = 0.35;
    if (floor < 0) floor = 0;
    if (band === 'sub') { peakSub = peak; floorSub = floor; }
    else if (band === 'kick') { peakKick = peak; floorKick = floor; }
    else if (band === 'mid') { peakMid = peak; floorMid = floor; }
    else { peakAir = peak; floorAir = floor; }
    const base = floor * 0.55;
    return clamp((raw - base) / Math.max(0.2, peak - base), 0, 1);
  };

  const resetAdaptiveForSwitch = () => {
    peakSub = clamp(peakSub, 0.28, 0.85);
    peakKick = clamp(peakKick, 0.28, 0.85);
    peakMid = clamp(peakMid, 0.28, 0.85);
    peakAir = clamp(peakAir, 0.28, 0.85);
    peakSpec = clamp(peakSpec, 0.28, 0.85);
    floorSub *= 0.4; floorKick *= 0.4; floorMid *= 0.4; floorAir *= 0.4;
    snarePulse *= 0.5; hatPulse *= 0.5;
    avgNovelty = 0.14;
    analyzer.reset();
    beatClock.notifySourceSwitch();
    songStructure.notifySourceSwitch();
    motionLayer.notifySourceSwitch();
  };

  const totalFrames = Math.floor(track.samples.length / SAMPLES_PER_FRAME);
  const beatPulseSeries = new Float32Array(totalFrames);
  const frameTimesMs = new Float64Array(totalFrames);

  let prevBeatPhase = 0;
  let prevStructState: MusicalState = 'groove';
  let prevEnergy = motionLayer.frame.energy;
  let prevLum = motionLayer.frame.luminanceBoost;
  let nanInfCount = 0;
  let maxEnergyJump = 0;
  let maxLumJump = 0;
  let maxFlashCount1sInternal = 0;

  // External independent rising luminance >= 0.16 flash counter
  const extFlashTimes: number[] = [];
  let extTrough = 0;
  let extPeak = 0;
  let extInRise = false;
  let maxLumRiseEvents1sExternal = 0;

  const predictedBeatsMs: number[] = [];
  const detectedDropTimes: number[] = [];

  let breakdownStartBpm: number | null = null;
  let breakdownEndBpm: number | null = null;
  let breakdownMaxDriftBpm = 0;
  let breakdownHoldFrames = 0;
  let breakdownTotalFrames = 0;

  const grooveFillSamples: number[] = [];
  let peakDropAvgFill = 0;
  let peakDropMaxCol = 0;

  // Stress metrics
  let silenceDriftStart: number | null = null;
  let silenceDriftEnd = 0;
  let silenceCalmIdleStart = 0;
  let silenceCalmIdleEnd = 0;
  let overlapAmbiguousTriggered = false;
  let overlapAmbiguousFrames = 0;
  let overlapMinConfidence = 1;
  let overlapMaxCalmIdle = 0;
  let tempoJumpMaxPhaseExcess = 0;
  let tempoJumpFinalBpm = 0;
  let switchMaxEnergyJump = 0;
  let switchMaxLumJump = 0;
  let stallNanInfCount = 0;
  let stallMaxEnergyJump = 0;
  let stallMaxLumJump = 0;
  let stallMaxDtSec = 0;

  let nextSwitchIdx = 0;
  const nyquist = SAMPLE_RATE * 0.5;
  const hzPerBin = nyquist / HALF_FFT;
  const minLog = Math.log(24);
  const maxLog = Math.log(Math.min(16000, nyquist));

  const motionInput: MotionLayerInput = {
    rawSub: 0, rawKick: 0, rawMid: 0, rawAir: 0,
    kickOnset: 0, snareOnset: 0, hatOnset: 0,
    rawEnergy: 0.34, beatPhase: 0, bpm: 125, nextBeatMs: 480,
    beatConfidence: 0, holdingTempo: false, ambiguousTempo: false,
    musicalState: 'groove', structureConfidence: 0.72, tension: 0, dropTrigger: 0,
    isSilence: false, playing: true, source: currentSource,
    spectrum, waveform, timestamp: 0,
  };

  for (let frameIdx = 0; frameIdx < totalFrames; frameIdx++) {
    const nowMs = frameIdx * DT_MS;
    const nowSec = nowMs * 0.001;
    frameTimesMs[frameIdx] = nowMs;

    // Input switching schedule for stress-75s
    if (track.sourceSwitches && nextSwitchIdx < track.sourceSwitches.length) {
      const sw = track.sourceSwitches[nextSwitchIdx];
      if (nowSec >= sw.timeSec) {
        currentSource = sw.source;
        activeMicPath = sw.source === 'mic';
        resetAdaptiveForSwitch();
        nextSwitchIdx++;
      }
    }

    // Feed 735 PCM samples into ring buffer
    const sampleStart = frameIdx * SAMPLES_PER_FRAME;
    for (let s = 0; s < SAMPLES_PER_FRAME; s++) {
      const raw = track.samples[sampleStart + s];
      const processed = activeMicPath ? micProc.process(raw) : raw;
      ring[ringWritePos] = processed;
      ringWritePos = (ringWritePos + 1) & (FFT_SIZE - 1);
    }

    // Copy latest 1024 samples into kickWindow (oldest -> newest)
    const winStart = (ringWritePos - KICK_WIN_SIZE) & (FFT_SIZE - 1);
    for (let i = 0; i < KICK_WIN_SIZE; i++) {
      kickWindow[i] = ring[(winStart + i) & (FFT_SIZE - 1)];
    }

    // Run real 4096-pt Hann-windowed Radix-2 FFT -> 0..255 bins
    fft.analyzeToByteBins(ring, ringWritePos, freqBins);

    // Run exact production SignalAnalyzer
    const feats = analyzer.analyze(freqBins, kickWindow, SAMPLE_RATE, currentSource);

    // Hard track cut check (mirrors AudioEngine.ts)
    const novAlpha = 1 - Math.exp(-DT_MS / 1600);
    avgNovelty += (feats.spectralNovelty - avgNovelty) * novAlpha;
    const isHardTrackCut =
      nowMs - lastCutNotifyMs > 2800 &&
      feats.spectralNovelty > Math.max(1.05, avgNovelty * 3.2) &&
      feats.centroidJump > 0.14 &&
      !songStructure.isExpectingDrop();
    if (isHardTrackCut) {
      lastCutNotifyMs = nowMs;
      beatClock.notifyTrackCut();
      songStructure.notifyTrackCut();
      motionLayer.notifyTrackCut();
    }

    // Run exact production BeatClock
    const bc = beatClock.update(nowMs, DT_MS, feats, false, 125, prevBeatPhase, currentSource);

    // Detect BeatClock predicted beat crossing (phase wrap)
    if (frameIdx > 0 && bc.beatPhase < prevBeatPhase && prevBeatPhase - bc.beatPhase > 0.45) {
      const denom = (1 - prevBeatPhase) + bc.beatPhase;
      const frac = denom > 1e-6 ? (1 - prevBeatPhase) / denom : 0;
      const tCrossMs = (frameIdx - 1) * DT_MS + frac * DT_MS;
      predictedBeatsMs.push(tCrossMs);
    }

    // Smooth phase blend check during tempo jump (27–39s)
    if (track.tempoJump && nowSec >= track.tempoJump.timeSec && nowSec < track.tempoJump.timeSec + 12) {
      let diff = bc.beatPhase - prevBeatPhase;
      if (diff < -0.5) diff += 1;
      if (diff > 0.5) diff -= 1;
      const expectedStep = (DT_MS * 0.001) * (bc.bpm / 60);
      const excess = Math.abs(diff - expectedStep);
      if (excess > tempoJumpMaxPhaseExcess) tempoJumpMaxPhaseExcess = excess;
      if (nowSec >= track.tempoJump.timeSec + 11.9) {
        tempoJumpFinalBpm = bc.bpm;
      }
    }
    prevBeatPhase = bc.beatPhase;

    // Run exact production SongStructure
    const ss = songStructure.update(DT_MS, feats, bc, false, currentSource);
    if (ss.state === 'drop' && prevStructState !== 'drop') {
      detectedDropTimes.push(nowSec);
    }
    prevStructState = ss.state;

    // Breakdown tempo-hold tracking
    if (track.breakdownIntervalSec) {
      const [bStart, bEnd] = track.breakdownIntervalSec;
      if (nowSec >= bStart && nowSec < bEnd) {
        if (breakdownStartBpm === null) breakdownStartBpm = bc.bpm;
        breakdownEndBpm = bc.bpm;
        const d = Math.abs(bc.bpm - breakdownStartBpm);
        if (d > breakdownMaxDriftBpm) breakdownMaxDriftBpm = d;
        breakdownTotalFrames++;
        if (bc.holdingTempo) breakdownHoldFrames++;
      }
    }

    // Adaptive AGC bands + softKnee (mirrors AudioEngine.ts)
    const subNorm = updateAdaptiveBand(feats.rawSub, DT_MS, 'sub');
    const kickNorm = updateAdaptiveBand(feats.rawKick, DT_MS, 'kick');
    const midNorm = updateAdaptiveBand(feats.rawMid, DT_MS, 'mid');
    const airNorm = updateAdaptiveBand(feats.rawAir, DT_MS, 'air');

    const scaledSub = softKnee(Math.pow(subNorm, 0.82) * sensitivity);
    let scaledKick = softKnee(Math.pow(kickNorm, 0.82) * sensitivity);
    const scaledMid = softKnee(midNorm * sensitivity);
    const scaledAir = softKnee(airNorm * sensitivity);
    if (bc.kickOnset > 0.5) scaledKick = clamp(scaledKick + 0.26, 0, 1);

    if (bc.snareOnset > 0.5) snarePulse = 1.0;
    else { snarePulse *= Math.exp(-DT_MS / 100); if (snarePulse < 0.002) snarePulse = 0; }
    if (bc.hatOnset > 0.5) hatPulse = 1.0;
    else { hatPulse *= Math.exp(-DT_MS / 65); if (hatPulse < 0.002) hatPulse = 0; }

    const isMic = currentSource === 'mic';
    let frameMaxBin = 0;
    for (let i = 0; i < MOTION_SPECTRUM_BINS; i++) {
      const u = i / (MOTION_SPECTRUM_BINS - 1);
      const f0 = Math.exp(minLog + ((maxLog - minLog) * i) / MOTION_SPECTRUM_BINS);
      const f1 = Math.exp(minLog + ((maxLog - minLog) * (i + 1)) / MOTION_SPECTRUM_BINS);
      const tilt = (1.0 + u * 0.55) * (isMic && u < 0.28 ? 1.35 : 1.0);
      const tilted = readBandEnergy(freqBins, f0, f1, hzPerBin) * tilt;
      if (tilted > frameMaxBin) frameMaxBin = tilted;
    }
    const specPeakTau = frameMaxBin > peakSpec ? 120 : 3500;
    peakSpec += (frameMaxBin - peakSpec) * (1 - Math.exp(-DT_MS / specPeakTau));
    if (peakSpec < 0.26) peakSpec = 0.26;
    for (let i = 0; i < MOTION_SPECTRUM_BINS; i++) {
      const u = i / (MOTION_SPECTRUM_BINS - 1);
      const f0 = Math.exp(minLog + ((maxLog - minLog) * i) / MOTION_SPECTRUM_BINS);
      const f1 = Math.exp(minLog + ((maxLog - minLog) * (i + 1)) / MOTION_SPECTRUM_BINS);
      const tilt = (1.0 + u * 0.55) * (isMic && u < 0.28 ? 1.35 : 1.0);
      const tilted = readBandEnergy(freqBins, f0, f1, hzPerBin) * tilt;
      spectrum[i] = smoothAsymmetric(spectrum[i], clamp((tilted / peakSpec) * sensitivity, 0, 1), DT_MS, attackMs, releaseMs);
    }

    const stride = Math.floor(KICK_WIN_SIZE / MOTION_WAVEFORM_SAMPLES);
    for (let i = 0; i < MOTION_WAVEFORM_SAMPLES; i++) {
      waveform[i] = clamp(kickWindow[i * stride], -1, 1);
    }

    smoothSub = smoothAsymmetric(smoothSub, scaledSub, DT_MS, attackMs * 1.4, releaseMs * 1.25);
    smoothKick = smoothAsymmetric(smoothKick, scaledKick, DT_MS, attackMs, releaseMs);
    smoothMid = smoothAsymmetric(smoothMid, scaledMid, DT_MS, attackMs * 1.2, releaseMs * 1.1);
    smoothAir = smoothAsymmetric(smoothAir, scaledAir, DT_MS, attackMs * 0.75, releaseMs * 0.75);
    const instantEnergy = scaledSub * 0.3 + scaledKick * 0.34 + scaledMid * 0.2 + scaledAir * 0.16;
    smoothEnergy += (instantEnergy - smoothEnergy) * (1 - Math.exp(-DT_MS / 2400));

    // Populate MotionLayer input
    motionInput.rawSub = smoothSub;
    motionInput.rawKick = smoothKick;
    motionInput.rawMid = smoothMid;
    motionInput.rawAir = smoothAir;
    motionInput.kickOnset = bc.kickOnset;
    motionInput.snareOnset = snarePulse;
    motionInput.hatOnset = hatPulse;
    motionInput.rawEnergy = smoothEnergy;
    motionInput.beatPhase = bc.beatPhase;
    motionInput.bpm = bc.bpm;
    motionInput.nextBeatMs = bc.nextBeatMs;
    motionInput.beatConfidence = bc.confidence;
    motionInput.holdingTempo = bc.holdingTempo;
    motionInput.ambiguousTempo = bc.ambiguousTempo;
    motionInput.musicalState = ss.state;
    motionInput.structureConfidence = ss.confidence;
    motionInput.tension = ss.tension;
    motionInput.dropTrigger = ss.dropTrigger;
    motionInput.isSilence = ss.isSilence;
    motionInput.playing = true;
    motionInput.source = currentSource;
    motionInput.timestamp = nowMs;

    // Stall / NaN / Infinity injection during 67–75s in stress track
    let injectedDt = DT_MS;
    const inStallWindow = track.stallStartSec !== undefined && nowSec >= track.stallStartSec;
    if (inStallWindow) {
      const localF = frameIdx - Math.floor(track.stallStartSec! * FPS);
      if (localF === 10 || localF === 150) injectedDt = 2500;
      else if (localF === 40) {
        injectedDt = NaN;
        motionInput.rawSub = NaN;
        motionInput.rawKick = Infinity;
        motionInput.rawEnergy = NaN;
        motionInput.beatPhase = NaN;
        motionInput.bpm = Infinity;
        motionInput.spectrum[0] = NaN;
        motionInput.waveform[0] = -Infinity;
      } else if (localF === 90) {
        injectedDt = Infinity;
        motionInput.rawMid = Infinity;
        motionInput.rawAir = -Infinity;
        motionInput.dropTrigger = NaN;
        motionInput.nextBeatMs = Infinity;
      } else if (localF === 200) {
        motionInput.beatConfidence = NaN;
        motionInput.tension = Infinity;
      }
    }

    const mf = motionLayer.update(injectedDt, motionInput);
    beatPulseSeries[frameIdx] = mf.beatPulse;

    const bad = checkFrameFinite(mf);
    nanInfCount += bad;
    if (inStallWindow) {
      stallNanInfCount += bad;
      if (mf.dtSec > stallMaxDtSec) stallMaxDtSec = mf.dtSec;
    }

    const eJump = Math.abs(mf.energy - prevEnergy);
    const lJump = Math.abs(mf.luminanceBoost - prevLum);
    prevEnergy = mf.energy;
    prevLum = mf.luminanceBoost;
    if (eJump > maxEnergyJump) maxEnergyJump = eJump;
    if (lJump > maxLumJump) maxLumJump = lJump;
    if (track.sourceSwitches && nowSec >= 59 && nowSec < 67) {
      if (eJump > switchMaxEnergyJump) switchMaxEnergyJump = eJump;
      if (lJump > switchMaxLumJump) switchMaxLumJump = lJump;
    }
    if (inStallWindow) {
      if (eJump > stallMaxEnergyJump) stallMaxEnergyJump = eJump;
      if (lJump > stallMaxLumJump) stallMaxLumJump = lJump;
    }

    if (mf.flashCount1s > maxFlashCount1sInternal) maxFlashCount1sInternal = mf.flashCount1s;

    // Independent rolling 1000ms rising luminance >= 0.16 detector
    while (extFlashTimes.length > 0 && nowMs - extFlashTimes[0] > 1000) {
      extFlashTimes.shift();
    }
    if (mf.luminanceBoost < extTrough) extTrough = mf.luminanceBoost;
    if (mf.luminanceBoost > extPeak) extPeak = mf.luminanceBoost;
    if (!extInRise && mf.luminanceBoost - extTrough >= 0.16) {
      extFlashTimes.push(nowMs);
      extInRise = true;
      extPeak = mf.luminanceBoost;
    } else if (extInRise && mf.luminanceBoost < extPeak - 0.08) {
      extInRise = false;
      extTrough = mf.luminanceBoost;
      extPeak = mf.luminanceBoost;
    }
    if (extFlashTimes.length > maxLumRiseEvents1sExternal) {
      maxLumRiseEvents1sExternal = extFlashTimes.length;
    }

    // Study 01 simulated max slat delta (px/frame @ 60fps, 1440x900)
    study01.step(mf);

    // Study 02 simulated column fill
    mapSpectrumToColumns(mf, s02Cols);
    let colSum = 0;
    let colMax = 0;
    for (let c = 0; c < S02_COLS; c++) {
      colSum += s02Cols[c];
      if (s02Cols[c] > colMax) colMax = s02Cols[c];
    }
    const avgFill = colSum / S02_COLS;

    if (track.breakdownIntervalSec && nowSec >= 4.0 && nowSec < track.breakdownIntervalSec[0] && mf.musicalState === 'groove') {
      grooveFillSamples.push(avgFill);
    }
    if (track.dropTimeSec !== undefined && nowSec >= track.dropTimeSec && nowSec <= track.dropTimeSec + 4.0) {
      if (avgFill > peakDropAvgFill) peakDropAvgFill = avgFill;
      if (colMax > peakDropMaxCol) peakDropMaxCol = colMax;
    }

    // Stress: silence check (15–21s)
    if (track.silenceIntervalSec && nowSec >= track.silenceIntervalSec[0] && nowSec < track.silenceIntervalSec[1]) {
      if (silenceDriftStart === null) {
        silenceDriftStart = mf.driftTime;
        silenceCalmIdleStart = mf.calmIdle;
      }
      silenceDriftEnd = mf.driftTime;
      silenceCalmIdleEnd = mf.calmIdle;
    }

    // Stress: overlap check (49–59s)
    if (track.overlapIntervalSec && nowSec >= track.overlapIntervalSec[0] && nowSec < track.overlapIntervalSec[1]) {
      if (bc.ambiguousTempo) {
        overlapAmbiguousTriggered = true;
        overlapAmbiguousFrames++;
      }
      if (bc.confidence < overlapMinConfidence) overlapMinConfidence = bc.confidence;
      if (mf.calmIdle > overlapMaxCalmIdle) overlapMaxCalmIdle = mf.calmIdle;
    }
  }

  // Evaluate beat timing errors (compare predicted crossings vs nearest true beat)
  const beatAbsErrorsMs: number[] = [];
  const beatSignedErrorsMs: number[] = [];
  for (const tCrossMs of predictedBeatsMs) {
    const tSec = tCrossMs * 0.001;
    if (!inAnyInterval(tSec, track.evalIntervalsSec)) continue;
    let bestErr = Infinity;
    for (const tbSec of track.groundTruthBeatsSec) {
      const err = tCrossMs - tbSec * 1000;
      if (Math.abs(err) < Math.abs(bestErr)) bestErr = err;
    }
    if (Math.abs(bestErr) < 600) {
      beatSignedErrorsMs.push(bestErr);
      beatAbsErrorsMs.push(Math.abs(bestErr));
    }
  }

  // Evaluate pre-beat visual peak alignment from MotionFrame.beatPulse
  const peakAlignMs: number[] = [];
  for (const tbSec of track.groundTruthBeatsSec) {
    if (!inAnyInterval(tbSec, track.evalIntervalsSec)) continue;
    const tbMs = tbSec * 1000;
    const iStart = Math.max(0, Math.floor((tbMs - 180) / DT_MS));
    const iEnd = Math.min(totalFrames - 1, Math.ceil((tbMs + 220) / DT_MS));
    let bestVal = -1;
    let bestIdx = iStart;
    for (let i = iStart; i <= iEnd; i++) {
      if (beatPulseSeries[i] > bestVal) {
        bestVal = beatPulseSeries[i];
        bestIdx = i;
      }
    }
    if (bestVal > 0.15) {
      peakAlignMs.push(frameTimesMs[bestIdx] - tbMs);
    }
  }

  // Evaluate missed / false drops
  let missedDrops = 0;
  let falseDrops = 0;
  const falseDropTimes: Array<{ timeSec: number; note: string }> = [];
  let matchedTrueDrop = false;
  for (const td of detectedDropTimes) {
    if (track.dropTimeSec !== undefined && Math.abs(td - track.dropTimeSec) <= 1.2 && !matchedTrueDrop) {
      matchedTrueDrop = true;
    } else {
      falseDrops++;
      falseDropTimes.push({
        timeSec: td,
        note: track.isStress ? classifyStressSegment(td) : (track.dropTimeSec !== undefined ? (td < track.dropTimeSec ? 'pre-drop' : 'post-drop') : 'unexpected'),
      });
    }
  }
  if (track.dropTimeSec !== undefined && !matchedTrueDrop) missedDrops = 1;

  const grooveMeanFill = grooveFillSamples.length > 0
    ? grooveFillSamples.reduce((a, b) => a + b, 0) / grooveFillSamples.length
    : 0;

  return {
    trackId: track.id,
    path,
    beatAbsErrorsMs,
    beatSignedErrorsMs,
    peakAlignMs,
    missedDrops,
    falseDrops,
    falseDropTimes,
    detectedDropTimes,
    trueDropTimeSec: track.dropTimeSec ?? null,
    breakdownStartBpm,
    breakdownEndBpm,
    breakdownDriftBpm: breakdownStartBpm !== null && breakdownEndBpm !== null ? breakdownEndBpm - breakdownStartBpm : null,
    breakdownMaxDriftBpm: breakdownStartBpm !== null ? breakdownMaxDriftBpm : null,
    breakdownHoldRatio: breakdownTotalFrames > 0 ? breakdownHoldFrames / breakdownTotalFrames : null,
    maxFlashCount1sInternal,
    maxLumRiseEvents1sExternal,
    study01MaxSlatDeltaPx: study01.getMaxDeltaPx(),
    study02GrooveAvgFillPct: grooveMeanFill * 100,
    study02PeakDropAvgFillPct: peakDropAvgFill * 100,
    study02PeakDropMaxColPct: peakDropMaxCol * 100,
    nanInfCount,
    maxEnergyJump,
    maxLumJump,
    silenceDriftDelta: silenceDriftStart !== null ? silenceDriftEnd - silenceDriftStart : 0,
    silenceCalmIdleStart,
    silenceCalmIdleEnd,
    overlapAmbiguousTriggered,
    overlapAmbiguousFrames,
    overlapMinConfidence,
    overlapMaxCalmIdle,
    tempoJumpMaxPhaseExcess,
    tempoJumpFinalBpm,
    tempoJumpSettledErrBpm: track.tempoJump ? Math.abs(tempoJumpFinalBpm - track.tempoJump.toBpm) : 0,
    switchMaxEnergyJump,
    switchMaxLumJump,
    stallNanInfCount,
    stallMaxEnergyJump,
    stallMaxLumJump,
    stallMaxDtSec,
  };
}

// ---------------------------------------------------------------------------
// Isolated Percussion Attack / Release Step Response Test
// ---------------------------------------------------------------------------
function measurePercussionEnvelope(): {
  attack10to90Ms: number;
  releasePeakTo10Ms: number;
  peakValue: number;
  timeToPeakMs: number;
} {
  const ml = new MotionLayer();
  const spec = new Float32Array(MOTION_SPECTRUM_BINS);
  const wave = new Float32Array(MOTION_WAVEFORM_SAMPLES);
  const baseInput: MotionLayerInput = {
    rawSub: 0, rawKick: 0, rawMid: 0, rawAir: 0,
    kickOnset: 0, snareOnset: 0, hatOnset: 0,
    rawEnergy: 0, beatPhase: 0.5, bpm: 125, nextBeatMs: 240,
    beatConfidence: 0.9, holdingTempo: false, ambiguousTempo: false,
    musicalState: 'groove', structureConfidence: 0.8, tension: 0, dropTrigger: 0,
    isSilence: false, playing: true, source: 'device',
    spectrum: spec, waveform: wave, timestamp: 0,
  };

  // Settle to zero baseline
  for (let i = 0; i < 60; i++) {
    baseInput.timestamp = i * DT_MS;
    ml.update(DT_MS, baseInput);
  }

  // Feed a realistic 120ms kick impulse (kickOnset=1 on frame 0 + decaying rawKick)
  const samples: Array<{ tMs: number; v: number }> = [];
  const stepMs = 1.0; // fine 1ms resolution for accurate timing readout
  for (let i = 0; i <= 2500; i++) {
    const tMs = i * stepMs;
    const isHit = i === 0;
    baseInput.kickOnset = isHit ? 1 : 0;
    // Sustain kick target for ~110ms (typical punchy dance kick body)
    baseInput.rawKick = tMs < 110 ? 0.92 : 0;
    baseInput.timestamp = 1000 + tMs;
    const f = ml.update(stepMs, baseInput);
    samples.push({ tMs, v: f.kickPulse });
  }

  let peakVal = 0;
  let peakIdx = 0;
  for (let i = 0; i < samples.length; i++) {
    if (samples[i].v > peakVal) {
      peakVal = samples[i].v;
      peakIdx = i;
    }
  }
  const t10 = samples.find((s) => s.v >= peakVal * 0.1)?.tMs ?? 0;
  const t90 = samples.find((s) => s.v >= peakVal * 0.9)?.tMs ?? 0;
  let tRel10 = samples[samples.length - 1].tMs;
  for (let i = peakIdx; i < samples.length; i++) {
    if (samples[i].v <= peakVal * 0.1) {
      tRel10 = samples[i].tMs;
      break;
    }
  }

  return {
    attack10to90Ms: t90 - t10,
    releasePeakTo10Ms: tRel10 - samples[peakIdx].tMs,
    peakValue: peakVal,
    timeToPeakMs: samples[peakIdx].tMs,
  };
}

// ---------------------------------------------------------------------------
// Formatting & Execution
// ---------------------------------------------------------------------------
function fmt(n: number | null, digits = 1): string {
  if (n === null || !Number.isFinite(n)) return 'n/a';
  return n.toFixed(digits);
}

function main(): void {
  const house = synthesizeDanceTrack(makeDanceTrack(
    'house-125', 125, 16, 24, 30.0, 46,
    145, 48, 49.0, [196.0, 233.08, 293.66, 349.23], 0x12500001
  ));
  const techno = synthesizeDanceTrack(makeDanceTrack(
    'techno-134', 134, 14, 22, 28.0, 44,
    162, 52, 55.0, [110.0, 130.81, 164.81, 220.0], 0x13400002
  ));
  const rave = synthesizeDanceTrack(makeDanceTrack(
    'rave-142', 142, 12, 19, 25.0, 40,
    176, 56, 61.74, [246.94, 293.66, 369.99, 440.0], 0x14200003
  ));
  const stress = synthesizeStressTrack();

  const tracks = [house, techno, rave, stress];

  console.log('=== SONIC LAB DETERMINISTIC DSP & MOTION VERIFICATION (Node 22) ===');
  console.log(`Sample rate: ${SAMPLE_RATE} Hz | Frame step: ${DT_MS.toFixed(4)} ms (${SAMPLES_PER_FRAME} samples/frame) | FFT: ${FFT_SIZE} Hann (-92..-10 dB) | Kick window: ${KICK_WIN_SIZE}`);
  console.log(`Drop timestamps (snapped to exact beat): house-125=${house.dropTimeSec!.toFixed(2)}s, techno-134=${techno.dropTimeSec!.toFixed(2)}s, rave-142=${rave.dropTimeSec!.toFixed(2)}s`);
  console.log('');

  for (const path of ['device', 'mic'] as const) {
    console.log(`--- PATH: ${path.toUpperCase()} ---`);
    const allAbsErr: number[] = [];
    const allSignedErr: number[] = [];
    const allPeakAlign: number[] = [];
    let totalMissed = 0;
    let totalFalse = 0;
    let pathMaxFlashInt = 0;
    let pathMaxFlashExt = 0;
    let pathMaxS01 = 0;
    const pathGrooveFills: number[] = [];
    let pathPeakDropAvg = 0;
    let pathPeakDropCol = 0;

    for (const tr of tracks) {
      const m = runTrack(tr, path);
      allAbsErr.push(...m.beatAbsErrorsMs);
      allSignedErr.push(...m.beatSignedErrorsMs);
      allPeakAlign.push(...m.peakAlignMs);
      totalMissed += m.missedDrops;
      totalFalse += m.falseDrops;
      if (m.maxFlashCount1sInternal > pathMaxFlashInt) pathMaxFlashInt = m.maxFlashCount1sInternal;
      if (m.maxLumRiseEvents1sExternal > pathMaxFlashExt) pathMaxFlashExt = m.maxLumRiseEvents1sExternal;
      if (m.study01MaxSlatDeltaPx > pathMaxS01) pathMaxS01 = m.study01MaxSlatDeltaPx;
      if (!tr.isStress) {
        pathGrooveFills.push(m.study02GrooveAvgFillPct);
        if (m.study02PeakDropAvgFillPct > pathPeakDropAvg) pathPeakDropAvg = m.study02PeakDropAvgFillPct;
        if (m.study02PeakDropMaxColPct > pathPeakDropCol) pathPeakDropCol = m.study02PeakDropMaxColPct;
      }

      const medAbs = median(m.beatAbsErrorsMs);
      const worstAbs = maxAbs(m.beatAbsErrorsMs);
      const medSigned = median(m.beatSignedErrorsMs);
      const medPeak = median(m.peakAlignMs);

      console.log(`  [${m.trackId}] beats=${m.beatAbsErrorsMs.length}`);
      console.log(`    beat err (ms):  median|err|=${fmt(medAbs)} | worst|err|=${fmt(worstAbs)} | median(signed)=${fmt(medSigned)}`);
      console.log(`    pre-beat peak:  median=${fmt(medPeak)} ms (rel to true beat; 0=dead on)`);
      console.log(`    drops:          true=${m.trueDropTimeSec !== null ? m.trueDropTimeSec.toFixed(2) + 's' : 'none'} | detected=[${m.detectedDropTimes.map((x) => x.toFixed(2) + 's').join(', ')}] | missed=${m.missedDrops} | false=${m.falseDrops}${m.falseDropTimes.length ? ' (' + m.falseDropTimes.map((f) => `${f.timeSec.toFixed(2)}s:${f.note}`).join(', ') + ')' : ''}`);
      if (m.breakdownDriftBpm !== null) {
        console.log(`    breakdown hold: start=${fmt(m.breakdownStartBpm, 2)} BPM -> end=${fmt(m.breakdownEndBpm, 2)} BPM | drift=${fmt(m.breakdownDriftBpm, 2)} BPM (max=${fmt(m.breakdownMaxDriftBpm, 2)}) | holdingTempo=${fmt((m.breakdownHoldRatio ?? 0) * 100, 1)}%`);
      }
      console.log(`    flashes/1s:     internal(flashCount1s)=${m.maxFlashCount1sInternal} | external(lumRise>=0.16)=${m.maxLumRiseEvents1sExternal}`);
      console.log(`    study01/02:     s01MaxSlatDelta=${fmt(m.study01MaxSlatDeltaPx, 2)} px/f${!tr.isStress ? ` | s02GrooveAvg=${fmt(m.study02GrooveAvgFillPct, 1)}% | s02DropPeakAvg=${fmt(m.study02PeakDropAvgFillPct, 1)}% | s02DropPeakCol=${fmt(m.study02PeakDropMaxColPct, 1)}%` : ''}`);
      console.log(`    safety:         NaN/Inf=${m.nanInfCount} | maxEnergyJump=${fmt(m.maxEnergyJump, 4)} | maxLumJump=${fmt(m.maxLumJump, 4)}`);

      if (tr.isStress) {
        console.log(`    stress details:`);
        console.log(`      silence (15-21s):      driftDelta=${fmt(m.silenceDriftDelta, 3)} (>0 ok) | calmIdle ${fmt(m.silenceCalmIdleStart, 3)} -> ${fmt(m.silenceCalmIdleEnd, 3)}`);
        console.log(`      tempo jump (27-39s):   finalBpm=${fmt(m.tempoJumpFinalBpm, 2)} (target 138, err=${fmt(m.tempoJumpSettledErrBpm, 2)}) | maxPhaseExcess=${fmt(m.tempoJumpMaxPhaseExcess, 4)} cyc`);
        console.log(`      overlap (49-59s):      ambiguousTriggered=${m.overlapAmbiguousTriggered} (${m.overlapAmbiguousFrames} frames) | minConf=${fmt(m.overlapMinConfidence, 3)} | maxCalmIdle=${fmt(m.overlapMaxCalmIdle, 3)}`);
        console.log(`      input switch (59-67s): maxEnergyJump=${fmt(m.switchMaxEnergyJump, 4)} | maxLumJump=${fmt(m.switchMaxLumJump, 4)}`);
        console.log(`      stall/NaN/Inf (67-75s): NaN/Inf=${m.stallNanInfCount} | maxDtSec=${fmt(m.stallMaxDtSec, 4)} | maxEnergyJump=${fmt(m.stallMaxEnergyJump, 4)} | maxLumJump=${fmt(m.stallMaxLumJump, 4)}`);
      }
    }

    const overallGrooveFill =
      pathGrooveFills.reduce((a, b) => a + b, 0) / Math.max(1, pathGrooveFills.length);

    console.log(`  [OVERALL ${path.toUpperCase()}]`);
    console.log(`    beat err (ms):  median|err|=${fmt(median(allAbsErr))} | worst|err|=${fmt(maxAbs(allAbsErr))} | median(signed)=${fmt(median(allSignedErr))}`);
    console.log(`    pre-beat peak:  median=${fmt(median(allPeakAlign))} ms`);
    console.log(`    drops:          missed=${totalMissed} | false=${totalFalse}`);
    console.log(`    max flash/1s:   internal=${pathMaxFlashInt} | external=${pathMaxFlashExt}`);
    console.log(`    s01 max delta:  ${fmt(pathMaxS01, 2)} px/f (limit <= 4.00)`);
    console.log(`    s02 fills:      grooveAvg=${fmt(overallGrooveFill, 1)}% (target 40-55%) | peakDropAvg=${fmt(pathPeakDropAvg, 1)}% | peakDropMaxCol=${fmt(pathPeakDropCol, 1)}% (target 85-98%)`);
    console.log('');
  }

  // Percussion attack / release step response (isolated MotionLayer test)
  const env = measurePercussionEnvelope();
  console.log('--- CALM MOTION ENVELOPE CHECK (isolated MotionLayer kick step) ---');
  console.log(`  kickPulse 10%->90% attack: ${fmt(env.attack10to90Ms, 1)} ms | time-to-peak: ${fmt(env.timeToPeakMs, 1)} ms | peak: ${fmt(env.peakValue, 3)}`);
  console.log(`  kickPulse peak->10% release: ${fmt(env.releasePeakTo10Ms, 1)} ms`);
}

main();
