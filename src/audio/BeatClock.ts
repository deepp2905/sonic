/**
 * Pure-TS Beat Clock (No MIDI)
 *
 * Features:
 * - Kick onset detection driven by dedicated 512–1024 sample window flux
 * - Real-time BPM estimation via weighted IOI histogram across 90–165 BPM
 *   with octave folding and overlapping-track ambiguity detection
 * - Phase-Locked Loop (PLL) predicting upcoming beat timestamps & beat phase
 * - Breakdown tempo hold: preserves locked BPM & predicted phase when kicks pause
 * - Smooth tempo-jump phase blending (never jumps phase on tempo shift)
 * - Rhythm assist: when kicks alone are unclear (quiet rooms, laptop mics, syncopated drums),
 *   follows the repeat of the whole drum pattern from RhythmTracker across 82–180 BPM
 * - Tap Tempo, Resync (downbeat 0.0), and Latency Offset (-120ms to +120ms)
 */

import type { SignalFeatures, SignalSourceType } from './SignalAnalyzer';
import { RHYTHM_MAX_BPM, RHYTHM_MIN_BPM, RhythmTracker } from './RhythmTracker';
import { shortestPhaseDelta, wrapPhase01 } from '../motion/SpringPrimitives';

export interface BeatClockState {
  bpm: number;
  /** Latency-compensated visual beat phase in [0, 1) */
  beatPhase: number;
  /** Raw internal PLL beat phase in [0, 1) */
  rawPhase: number;
  /** Predicted ms until next beat crossing */
  nextBeatMs: number;
  /** Monotonic predicted beat index */
  beatIndex: number;
  /** 0..1 confidence in current tempo & phase lock */
  confidence: number;
  /** True when kicks are absent and clock is holding locked tempo through a breakdown */
  holdingTempo: boolean;
  /** True when two conflicting rhythms / overlapping tracks are detected */
  ambiguousTempo: boolean;
  /** Discrete kick onset impulse this frame (0 or 1) */
  kickOnset: number;
  /** Discrete snare onset impulse this frame (0 or 1) */
  snareOnset: number;
  /** Discrete hi-hat onset impulse this frame (0 or 1) */
  hatOnset: number;
  /** Predicted beat while the rhythm assist is keeping time and no kick was heard for it (0 or 1) */
  assistedBeat: number;
  /** Smoothed kicks-per-second rate relative to locked tempo (0..1.5) */
  kickRate: number;
  /** Latency offset in ms (-120..+120) */
  latencyOffsetMs: number;
}

/** Kick-interval histogram range */
const MIN_BPM = 90;
const MAX_BPM = 165;
const BPM_BINS = MAX_BPM - MIN_BPM + 1; // 76 integer BPM bins (90..165)
/** Rhythm strength needed to take over from unclear kicks, and to keep going once it has */
const ASSIST_START = 0.24;
const ASSIST_KEEP = 0.13;
/** Estimates (0.5 s apart) that must agree before the assist starts, or changes tempo */
const ASSIST_START_VOTES = 2;
const ASSIST_CHANGE_VOTES = 4;
const ASSIST_MAX_KICK_CONFIDENCE = 0.6;
const ASSIST_GIVE_UP = 6;
const KICK_GRID_WINDOW_MS = 65;
const MAX_ONSETS = 28;
const MAX_TAPS = 6;
const TAP_RESET_MS = 2200;

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return v < min ? min : v > max ? max : v;
}

export class BeatClock {
  private bpm = 125;
  private targetBpm = 125;
  private phase = 0; // [0, 1)
  private phaseBlendOffset = 0; // smooth circular offset decaying to 0
  private beatIndex = 0;
  private latencyOffsetMs = 0;

  private confidence = 0;
  private holdingTempo = false;
  private ambiguousTempo = false;

  // Kick onset detector state
  private onsetHistory: number[] = [];
  private avgKickFlux = 0.04;
  private peakKickFlux = 0.22;
  private peakKickEnergy = 0.22;
  private avgSnareFlux = 0.04;
  private avgHatFlux = 0.04;
  private lastKickOnsetMs = -10000;
  private lastSnareOnsetMs = -10000;
  private lastHatOnsetMs = -10000;

  // Tempo-jump confirmation counter
  private candidateBpm = 125;
  private candidateVotes = 0;

  // Consecutive kicks landing at the same wrong phase (locked to the wrong part of the beat)
  private offPhaseVotes = 0;
  private lastOffPhaseErr = 0;

  // Rhythm assist
  private readonly rhythm = new RhythmTracker();
  private assisted = false;
  private assistVotes = 0;
  private assistCandidate = 0;
  private assistMisses = 0;

  // Pre-allocated histogram buffer (zero per-frame GC)
  private readonly bpmHistogram = new Float32Array(BPM_BINS);

  // Tap tempo timestamps
  private tapTimes: number[] = [];

  // Output state (pre-allocated, mutated in place)
  public readonly state: BeatClockState = {
    bpm: 125,
    beatPhase: 0,
    rawPhase: 0,
    nextBeatMs: 480,
    beatIndex: 0,
    confidence: 0,
    holdingTempo: false,
    ambiguousTempo: false,
    kickOnset: 0,
    snareOnset: 0,
    hatOnset: 0,
    assistedBeat: 0,
    kickRate: 0,
    latencyOffsetMs: 0,
  };

  constructor(initialBpm = 125) {
    this.bpm = clamp(initialBpm, MIN_BPM, MAX_BPM);
    this.targetBpm = this.bpm;
    this.candidateBpm = this.bpm;
    this.state.bpm = this.bpm;
  }

  public setManualBpm(bpm: number): void {
    const next = clamp(bpm, RHYTHM_MIN_BPM, RHYTHM_MAX_BPM);
    this.bpm = next;
    this.targetBpm = next;
    this.candidateBpm = next;
    this.candidateVotes = 0;
    this.state.bpm = this.bpm;
  }

  public setLatencyOffsetMs(ms: number): void {
    this.latencyOffsetMs = clamp(ms, -120, 120);
    this.state.latencyOffsetMs = this.latencyOffsetMs;
  }

  public getLatencyOffsetMs(): number {
    return this.latencyOffsetMs;
  }

  /**
   * Tap tempo: averages last 2–6 taps and aligns phase smoothly to downbeat 0.0.
   */
  public tapTempo(nowMs: number): number {
    if (this.tapTimes.length > 0 && nowMs - this.tapTimes[this.tapTimes.length - 1] > TAP_RESET_MS) {
      this.tapTimes.length = 0;
    }
    this.tapTimes.push(nowMs);
    if (this.tapTimes.length > MAX_TAPS) {
      this.tapTimes.shift();
    }

    if (this.tapTimes.length >= 2) {
      let sum = 0;
      let count = 0;
      for (let i = 1; i < this.tapTimes.length; i++) {
        const dt = this.tapTimes[i] - this.tapTimes[i - 1];
        if (dt >= 250 && dt <= 1200) {
          sum += dt;
          count++;
        }
      }
      if (count > 0) {
        const estBpm = clamp(60000 / (sum / count), RHYTHM_MIN_BPM, RHYTHM_MAX_BPM);
        this.blendTempoTo(estBpm, this.phase);
        this.bpm = estBpm;
        this.targetBpm = estBpm;
        this.confidence = Math.max(this.confidence, 0.88);
        this.holdingTempo = false;
      }
    }

    // Softly align phase toward downbeat 0.0 via circular blend
    this.phaseBlendOffset = shortestPhaseDelta(this.phase, 0);
    this.phase = 0;
    this.lastKickOnsetMs = nowMs;
    this.syncOutputState();
    return this.bpm;
  }

  /**
   * Hard/clean downbeat resync without snapping tempo.
   */
  public resync(nowMs: number): void {
    const err = shortestPhaseDelta(this.phase, 0);
    this.phaseBlendOffset = clamp(err, -0.5, 0.5);
    this.phase = 0;
    this.lastKickOnsetMs = nowMs;
    this.holdingTempo = false;
    this.syncOutputState();
  }

  /**
   * Notify BeatClock of an input source switch (`demo` <-> `device` <-> `mic`).
   * Preserves current BPM, phase, and beatIndex so visuals NEVER snap or blank.
   */
  public notifySourceSwitch(): void {
    this.onsetHistory.length = 0;
    this.candidateVotes = 0;
    this.avgKickFlux = 0.04;
    this.peakKickFlux = Math.max(0.14, this.peakKickFlux * 0.5);
    this.peakKickEnergy = Math.max(0.12, this.peakKickEnergy * 0.5);
    this.avgSnareFlux = 0.04;
    this.avgHatFlux = 0.04;
    this.resetAssist();
    this.ambiguousTempo = false;
    this.holdingTempo = true;
    this.confidence = Math.min(this.confidence, 0.55);
  }

  /**
   * Notify BeatClock of a detected hard cut / track change discontinuity.
   */
  public notifyTrackCut(): void {
    this.onsetHistory.length = 0;
    this.candidateVotes = 0;
    this.peakKickFlux = Math.max(0.14, this.peakKickFlux * 0.45);
    this.peakKickEnergy = Math.max(0.12, this.peakKickEnergy * 0.45);
    this.resetAssist();
    this.ambiguousTempo = false;
    this.holdingTempo = true;
    this.confidence *= 0.45;
  }

  private resetAssist(): void {
    this.rhythm.reset();
    this.assisted = false;
    this.assistVotes = 0;
    this.assistMisses = 0;
  }

  /** Let the whole drum pattern keep time when kicks alone cannot. */
  private updateAssist(): void {
    const { strength } = this.rhythm.estimate;
    let { bpm, phase } = this.rhythm.estimate;
    if (this.assisted) {
      // Half and double time are the same groove: stay in the octave the visuals already follow
      const ratio = bpm / this.targetBpm;
      if (Math.abs(ratio - 0.5) < 0.02) {
        bpm *= 2;
        phase = wrapPhase01(phase * 2);
      } else if (Math.abs(ratio - 2) < 0.08) {
        bpm *= 0.5;
        phase *= 0.5;
        if (Math.abs(shortestPhaseDelta(this.phase, phase)) > 0.25) phase = wrapPhase01(phase + 0.5);
      }
    }
    if (!this.assisted) {
      const wanted = strength >= ASSIST_START && this.confidence < ASSIST_MAX_KICK_CONFIDENCE;
      const agrees = Math.abs(bpm - this.assistCandidate) < 3;
      this.assistCandidate = bpm;
      this.assistVotes = !wanted ? 0 : agrees ? this.assistVotes + 1 : 1;
      if (this.assistVotes < ASSIST_START_VOTES) return;
      this.assistVotes = 0;
      this.assisted = true;
      this.assistMisses = 0;
      this.blendTempoTo(bpm, phase);
    } else if (
      strength < ASSIST_KEEP ||
      (strength < ASSIST_START && Math.abs(bpm - this.targetBpm) > 4)
    ) {
      // Pattern thinned out, or a weak guess at another tempo: coast on the last tempo for ~3 s, then hand back to the kicks
      this.confidence *= 0.9;
      if (++this.assistMisses >= ASSIST_GIVE_UP) {
        this.assisted = false;
        this.assistVotes = 0;
        this.onsetHistory.length = 0;
      }
      return;
    } else {
      this.assistMisses = 0;
      if (Math.abs(bpm - this.targetBpm) > 4) {
        this.assistVotes = Math.abs(bpm - this.assistCandidate) < 3 ? this.assistVotes + 1 : 1;
        this.assistCandidate = bpm;
        if (this.assistVotes < ASSIST_CHANGE_VOTES) return;
        this.assistVotes = 0;
        this.blendTempoTo(bpm, phase);
      } else {
        this.assistVotes = 0;
        this.targetBpm += (bpm - this.targetBpm) * 0.35;
        const err = shortestPhaseDelta(this.phase, phase);
        if (Math.abs(err) > 0.2) this.blendTempoTo(this.targetBpm, phase);
        else this.phase = wrapPhase01(this.phase + err * 0.35);
      }
    }
    this.confidence += (clamp(strength * 2.2, 0, 0.92) - this.confidence) * 0.5;
    this.ambiguousTempo = false;
  }

  /**
   * Blend tempo smoothly while absorbing any phase difference via shortest circular angle.
   */
  private blendTempoTo(nextBpm: number, targetPhase: number): void {
    this.targetBpm = clamp(nextBpm, RHYTHM_MIN_BPM, RHYTHM_MAX_BPM);
    const oldDisplayPhase = wrapPhase01(this.phase + this.phaseBlendOffset);
    const delta = shortestPhaseDelta(targetPhase, oldDisplayPhase);
    this.phaseBlendOffset = clamp(delta, -0.5, 0.5);
    this.phase = wrapPhase01(targetPhase);
  }

  /**
   * Advance the BeatClock for one visual frame (`dtMs` already capped to <= 50ms).
   */
  public update(
    nowMs: number,
    dtMs: number,
    features: Readonly<SignalFeatures>,
    isDemoSilent = false,
    demoBpm = 125,
    demoPhase = 0,
    source: SignalSourceType = 'device'
  ): Readonly<BeatClockState> {
    const safeDtMs = clamp(dtMs, 0.5, 50);
    const dtSec = safeDtMs * 0.001;
    const s = this.state;

    s.kickOnset = 0;
    s.snareOnset = 0;
    s.hatOnset = 0;
    s.assistedBeat = 0;

    // ------------------------------------------------------------------
    // Silent Demo Mode: lock cleanly to deterministic demo synth grid
    // ------------------------------------------------------------------
    if (isDemoSilent) {
      const targetDemoBpm = clamp(demoBpm, MIN_BPM, MAX_BPM);
      if (Math.abs(targetDemoBpm - this.targetBpm) > 0.25) {
        this.blendTempoTo(targetDemoBpm, demoPhase);
      } else {
        const prevPhase = this.phase;
        this.phase = wrapPhase01(demoPhase);
        if (this.phase < prevPhase && prevPhase - this.phase > 0.5) {
          this.beatIndex++;
          s.kickOnset = 1;
          this.lastKickOnsetMs = nowMs;
        }
      }
      this.bpm += (this.targetBpm - this.bpm) * (1 - Math.exp(-safeDtMs / 180));
      this.phaseBlendOffset *= Math.exp(-safeDtMs / 180);
      this.confidence = 0.96;
      this.holdingTempo = false;
      this.ambiguousTempo = false;
      s.kickRate = 1.0;

      // Also emit clean offbeat snare/hat triggers in silent demo mode
      if (this.phase >= 0.48 && this.phase < 0.56 && nowMs - this.lastHatOnsetMs > 180) {
        s.hatOnset = 1;
        this.lastHatOnsetMs = nowMs;
      }
      this.syncOutputState();
      return s;
    }

    // ------------------------------------------------------------------
    // Live DSP Mode (Demo Audible Synth / Device / Mic)
    // ------------------------------------------------------------------
    const beatPeriodMs = 60000 / Math.max(RHYTHM_MIN_BPM, this.bpm);

    // 1. Advance continuous predicted oscillator
    const prevPhase = this.phase;
    this.bpm += (this.targetBpm - this.bpm) * (1 - Math.exp(-safeDtMs / 240));
    this.phase = wrapPhase01(this.phase + dtSec * (this.bpm / 60));
    if (this.phase < prevPhase) {
      this.beatIndex++;
      if (this.assisted && this.assistMisses === 0 && nowMs - this.lastKickOnsetMs > beatPeriodMs * 0.3) {
        s.assistedBeat = 1;
      }
    }

    // Decay smooth phase blend offset (~420ms time constant — zero jarring jump)
    this.phaseBlendOffset *= Math.exp(-safeDtMs / 145);
    if (Math.abs(this.phaseBlendOffset) < 0.0008) {
      this.phaseBlendOffset = 0;
    }

    // 2. Adaptive thresholds for kick, snare, and hi-hat transients
    const kFlux = features.kickWindowFlux;
    const kEnergy = features.kickWindowEnergy;
    const snFlux = features.snareFlux;
    const htFlux = features.hatFlux;

    // Slow upward baseline tracking, faster downward tracking so beats don't swallow threshold
    const kAlpha = 1 - Math.exp(-safeDtMs / (kFlux > this.avgKickFlux ? 950 : 320));
    this.avgKickFlux += (kFlux - this.avgKickFlux) * kAlpha;

    // Scale-invariant peak trackers reject weak sidechain sub rebounds & chord stabs
    const silenceThresh = source === 'mic' ? 0.026 : 0.014;
    const isAudible = features.preAgcRms > silenceThresh;
    if (isAudible) {
      const pfAlpha = 1 - Math.exp(-safeDtMs / (kFlux > this.peakKickFlux ? 65 : 4200));
      this.peakKickFlux = Math.max(0.14, this.peakKickFlux + (kFlux - this.peakKickFlux) * pfAlpha);
      const peAlpha = 1 - Math.exp(-safeDtMs / (kEnergy > this.peakKickEnergy ? 75 : 4500));
      this.peakKickEnergy = Math.max(0.12, this.peakKickEnergy + (kEnergy - this.peakKickEnergy) * peAlpha);
    }

    const freshRhythm = this.rhythm.push(
      safeDtMs,
      isAudible ? kFlux : 0,
      isAudible ? snFlux : 0,
      isAudible ? htFlux : 0
    );

    const sAlpha = 1 - Math.exp(-safeDtMs / (snFlux > this.avgSnareFlux ? 700 : 280));
    this.avgSnareFlux += (snFlux - this.avgSnareFlux) * sAlpha;

    const hAlpha = 1 - Math.exp(-safeDtMs / (htFlux > this.avgHatFlux ? 600 : 240));
    this.avgHatFlux += (htFlux - this.avgHatFlux) * hAlpha;

    const kickRefractoryMs = Math.min(330, Math.max(240, beatPeriodMs * 0.66));
    const kickThreshold = Math.max(0.08, this.avgKickFlux * 1.55, this.peakKickFlux * 0.28);
    const energyThreshold = Math.max(0.065, this.peakKickEnergy * 0.44);

    const isNormalKick =
      nowMs - this.lastKickOnsetMs >= kickRefractoryMs &&
      kFlux > kickThreshold &&
      kEnergy > energyThreshold;
    const isStrongOverride =
      nowMs - this.lastKickOnsetMs >= 165 &&
      kFlux > Math.max(0.22, this.peakKickFlux * 0.54) &&
      kEnergy > Math.max(0.22, this.peakKickEnergy * 0.64);

    // While the drum pattern is locked, bass notes and voices between beats are not kicks.
    // Below 110 BPM the half beat counts too, since half-time tracks often kick there.
    let onGrid = true;
    if (this.assisted && this.assistMisses === 0 && this.confidence > 0.5) {
      const grid = this.bpm < 110 ? 2 : 1;
      const off = Math.abs(shortestPhaseDelta(wrapPhase01(this.phase * grid), 0));
      onGrid = off * (beatPeriodMs / grid) < KICK_GRID_WINDOW_MS;
    }

    if (isAudible && onGrid && (isNormalKick || isStrongOverride)) {
      s.kickOnset = 1;
      this.lastKickOnsetMs = nowMs;
      this.registerKickOnset(nowMs);
    }

    if (
      isAudible &&
      nowMs - this.lastSnareOnsetMs >= 165 &&
      snFlux > Math.max(0.075, this.avgSnareFlux * 1.68) &&
      features.preAgcMid > 0.04
    ) {
      s.snareOnset = 1;
      this.lastSnareOnsetMs = nowMs;
    }

    if (
      isAudible &&
      nowMs - this.lastHatOnsetMs >= 95 &&
      htFlux > Math.max(0.05, this.avgHatFlux * 1.55) &&
      features.preAgcHigh > 0.025
    ) {
      s.hatOnset = 1;
      this.lastHatOnsetMs = nowMs;
    }

    if (freshRhythm && isAudible) this.updateAssist();

    // 3. Silence / Breakdown tempo-hold handling
    const timeSinceKickMs = nowMs - this.lastKickOnsetMs;
    const recentWindowMs = Math.max(1800, beatPeriodMs * 4.0);
    let recentCount = 0;
    for (let i = this.onsetHistory.length - 1; i >= 0; i--) {
      if (nowMs - this.onsetHistory[i] <= recentWindowMs) {
        recentCount++;
      } else {
        break;
      }
    }
    const expectedBeats = recentWindowMs / beatPeriodMs;
    s.kickRate = clamp(recentCount / Math.max(1, expectedBeats), 0, 1.5);

    if (!isAudible) {
      // Silence: hold tempo peacefully, decay confidence steadily toward 0
      this.holdingTempo = true;
      this.ambiguousTempo = false;
      this.confidence *= Math.exp(-safeDtMs / 950);
    } else if (this.assisted) {
      this.holdingTempo = this.assistMisses > 0;
    } else if (timeSinceKickMs > beatPeriodMs * 1.85) {
      // Breakdown (audio present, kicks paused): HOLD BPM & predicted phase!
      this.holdingTempo = true;
      this.confidence = Math.max(0.18, this.confidence * Math.exp(-safeDtMs / 4800));
    } else {
      this.holdingTempo = false;
      if (this.ambiguousTempo) {
        // Overlapping tracks / clashing beats -> ease confidence below lock threshold
        this.confidence += (0.24 - this.confidence) * (1 - Math.exp(-safeDtMs / 420));
      }
    }

    this.syncOutputState();
    return s;
  }

  private registerKickOnset(nowMs: number): void {
    // The assist owns tempo and phase while active; irregular kicks must not pull it around
    if (this.assisted) return;
    this.onsetHistory.push(nowMs);
    // Keep only last 28 onsets and discard anything older than 12 seconds
    while (
      this.onsetHistory.length > MAX_ONSETS ||
      (this.onsetHistory.length > 0 && nowMs - this.onsetHistory[0] > 12000)
    ) {
      this.onsetHistory.shift();
    }

    if (this.onsetHistory.length < 3) {
      // Early lock-in: nudge phase gently toward zero without snapping wildly
      const err = shortestPhaseDelta(this.phase, 0);
      if (Math.abs(err) < 0.35) {
        this.phase = wrapPhase01(this.phase + err * 0.45);
      }
      return;
    }

    // ------------------------------------------------------------------
    // Weighted IOI Histogram (90..165 BPM) with octave folding
    // ------------------------------------------------------------------
    const hist = this.bpmHistogram;
    hist.fill(0);

    const n = this.onsetHistory.length;
    const addVote = (bpmEst: number, weight: number) => {
      if (bpmEst < MIN_BPM || bpmEst > MAX_BPM) return;
      const center = Math.round(bpmEst);
      for (let off = -2; off <= 2; off++) {
        const b = center + off;
        if (b < MIN_BPM || b > MAX_BPM) continue;
        const dist = b - bpmEst;
        hist[b - MIN_BPM] += weight * Math.exp(-(dist * dist) / 1.25);
      }
    };

    for (let i = n - 1; i >= Math.max(0, n - 14); i--) {
      const recency = Math.exp(-(n - 1 - i) * 0.14);

      if (i - 1 >= 0) {
        const ioi1 = this.onsetHistory[i] - this.onsetHistory[i - 1];
        if (ioi1 >= 165 && ioi1 <= 1650) {
          let bpmEst = 60000 / ioi1;
          while (bpmEst < MIN_BPM) bpmEst *= 2;
          while (bpmEst > MAX_BPM) bpmEst *= 0.5;
          addVote(bpmEst, recency * 0.80);
        }
      }

      if (i - 2 >= 0) {
        const ioi2 = this.onsetHistory[i] - this.onsetHistory[i - 2];
        if (ioi2 >= 650 && ioi2 <= 1450) {
          addVote(120000 / ioi2, recency * 0.78);
        }
      }

      if (i - 4 >= 0) {
        const ioi4 = this.onsetHistory[i] - this.onsetHistory[i - 4];
        if (ioi4 >= 1350 && ioi4 <= 2750) {
          addVote(240000 / ioi4, recency * 0.68);
        }
      }
    }

    // Find top peak and best competing non-adjacent peak (> 6 BPM away)
    let bestBpm = this.targetBpm;
    let bestScore = -1;
    for (let idx = 0; idx < BPM_BINS; idx++) {
      const b = MIN_BPM + idx;
      // Gentle house/techno/rave prior (favors 118–146 BPM on ties)
      const prior = 1.0 + 0.08 * Math.exp(-Math.pow((b - 130) / 18, 2));
      // Continuity bias prevents micro-jitter around current locked tempo
      const cont =
        this.confidence > 0.45 && Math.abs(b - this.targetBpm) <= 2.5 ? 1.08 : 1.0;
      const score = hist[idx] * prior * cont;
      if (score > bestScore) {
        bestScore = score;
        bestBpm = b;
      }
    }

    let secondScore = 0;
    for (let idx = 0; idx < BPM_BINS; idx++) {
      const b = MIN_BPM + idx;
      if (Math.abs(b - bestBpm) <= 6) continue;
      if (hist[idx] > secondScore) secondScore = hist[idx];
    }

    // Peak clarity detects overlapping clashing tracks (bimodal / flat histogram)
    const clarity = bestScore > 0.01 ? clamp((bestScore - secondScore) / bestScore, 0, 1) : 0;
    const isBimodal = n >= 6 && secondScore > bestScore * 0.62 && bestScore > 1.2;
    this.ambiguousTempo = isBimodal;

    // ------------------------------------------------------------------
    // Tempo jump confirmation & smooth phase blending
    // ------------------------------------------------------------------
    const bpmDiffPct = Math.abs(bestBpm - this.targetBpm) / Math.max(MIN_BPM, this.targetBpm);
    if (isBimodal) {
      // Do NOT chase either clashing tempo wildly
      this.candidateVotes = 0;
    } else if (bpmDiffPct <= 0.04) {
      // Same tempo cluster: refine target gently + run PLL phase lock
      this.candidateVotes = 0;
      // Histogram bins are 1 BPM wide: inside that resolution, let the phase trim refine tempo
      if (Math.abs(bestBpm - this.targetBpm) > 1.5) {
        this.targetBpm += (bestBpm - this.targetBpm) * 0.22;
      }

      const phaseErr = shortestPhaseDelta(this.phase, 0);
      if (Math.abs(phaseErr) < 0.24) {
        // Strong fast phase alignment during lock-in, gentler once locked
        const gain = this.confidence > 0.65 ? 0.24 : 0.46;
        this.phase = wrapPhase01(this.phase + phaseErr * gain);
        // Integral tempo micro-trim keeps predicted grid dead-on
        this.targetBpm = clamp(this.targetBpm + phaseErr * 1.1, MIN_BPM, MAX_BPM);
        this.offPhaseVotes = 0;
      } else {
        // Right tempo, wrong phase: once 3 kicks agree, blend onto them instead of waiting
        const agrees = Math.abs(shortestPhaseDelta(this.lastOffPhaseErr, phaseErr)) < 0.1;
        this.offPhaseVotes = agrees ? this.offPhaseVotes + 1 : 1;
        this.lastOffPhaseErr = phaseErr;
        if (this.offPhaseVotes >= 3) {
          this.blendTempoTo(this.targetBpm, 0);
          this.offPhaseVotes = 0;
        }
      }

      const phaseAgree = clamp(1 - Math.abs(phaseErr) / 0.28, 0, 1);
      const targetConf = clamp(clarity * 0.62 + phaseAgree * 0.38, 0, 1);
      this.confidence += (targetConf - this.confidence) * 0.32;
    } else {
      // Distinct candidate tempo (>4% jump): require 3 consistent votes before switching
      if (Math.abs(bestBpm - this.candidateBpm) <= 3.0) {
        this.candidateVotes++;
      } else {
        this.candidateBpm = bestBpm;
        this.candidateVotes = 1;
      }
      if (this.candidateVotes >= 3 && clarity > 0.32) {
        // Blend phase continuously via shortest circular angle (never jump!)
        this.blendTempoTo(this.candidateBpm, 0);
        this.candidateVotes = 0;
        this.confidence = Math.max(0.42, this.confidence * 0.72);
      } else {
        this.confidence = Math.max(0.2, this.confidence * 0.9);
      }
    }
  }

  private syncOutputState(): void {
    const s = this.state;
    const beatPeriodMs = 60000 / Math.max(RHYTHM_MIN_BPM, this.bpm);
    const displayPhase = wrapPhase01(this.phase + this.phaseBlendOffset);
    const compensated = wrapPhase01(displayPhase + this.latencyOffsetMs / beatPeriodMs);

    s.bpm = this.bpm;
    s.rawPhase = this.phase;
    s.beatPhase = compensated;
    s.nextBeatMs = (1 - compensated) * beatPeriodMs;
    s.beatIndex = this.beatIndex;
    s.confidence = clamp(this.confidence, 0, 1);
    s.holdingTempo = this.holdingTempo;
    s.ambiguousTempo = this.ambiguousTempo;
    s.latencyOffsetMs = this.latencyOffsetMs;
  }
}
