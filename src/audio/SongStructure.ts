/**
 * Pure-TS Song Structure Classifier (Pre-AGC only)
 *
 * Detects: `groove` | `breakdown` | `build` | `drop`
 * Strictly consumes pre-AGC linear levels from SignalAnalyzer so adaptive
 * display normalization (AGC) can NEVER mask breakdowns or fake drops.
 *
 * Anti-flicker guarantees:
 * - Rolling baseline freezes during silence, breakdowns, builds, and drops.
 * - Requires sustained confidence + minimum hold times per state.
 * - Enforces drop cooldown and track-cut suppression to reject false drops.
 */

import type { SignalFeatures, SignalSourceType } from './SignalAnalyzer';
import type { BeatClockState } from './BeatClock';
import { expAlpha, finiteClamp } from '../motion/SpringPrimitives';

export type MusicalState = 'groove' | 'breakdown' | 'build' | 'drop';

export interface SongStructureState {
  state: MusicalState;
  /** 0..1 confidence of current musical structure classification */
  confidence: number;
  /** 0..1 pre-AGC macro intensity relative to rolling track baseline */
  intensity: number;
  /** 0..1 rising build tension (useful for subtle visual risers before drop) */
  tension: number;
  /** Fast 0..1 impulse when a confirmed drop hits */
  dropTrigger: number;
  /** True when input is effectively silent */
  isSilence: boolean;
  /** Current pre-AGC low/rms ratios (diagnostic) */
  lowRatio: number;
  rmsRatio: number;
  highRatio: number;
  /** Remaining minimum hold time in ms */
  holdRemainingMs: number;
}

const MIN_HOLD_MS: Record<MusicalState, number> = {
  groove: 900,
  breakdown: 1800,
  build: 900,
  drop: 2400,
};

const DROP_COOLDOWN_MS = 4800;
const SILENCE_RMS_THRESHOLD = 0.014;

export class SongStructure {
  private currentState: MusicalState = 'groove';
  private candidateState: MusicalState = 'groove';
  private candidateDurationMs = 0;
  private stateAgeMs = 1500;
  private dropCooldownMs = 0;
  private cutSuppressMs = 0;
  private tensionMemory = 0;
  private silenceAgeMs = 0;
  private wasLongSilence = false;

  // Frozen rolling pre-AGC baselines (updated primarily during steady audible groove)
  private baselineRms = 0.24;
  private baselineLow = 0.26;
  private baselineMid = 0.16;
  private baselineHigh = 0.09;
  private baselineWarmupFrames = 0;

  // Pre-AGC fast & slow EMAs
  private rmsFast = 0.18;
  private rmsSlow = 0.18;
  private lowFast = 0.18;
  private lowSlow = 0.18;
  private midFast = 0.12;
  private highFast = 0.06;
  private highSlow = 0.06;

  private confidence = 0.72;
  private dropTrigger = 0;
  private tension = 0;

  public readonly state: SongStructureState = {
    state: 'groove',
    confidence: 0.72,
    intensity: 0.5,
    tension: 0,
    dropTrigger: 0,
    isSilence: false,
    lowRatio: 1,
    rmsRatio: 1,
    highRatio: 1,
    holdRemainingMs: 0,
  };

  public notifySourceSwitch(): void {
    // Calmly suppress false drops during source change without blanking/snapping
    this.cutSuppressMs = 2800;
    this.tensionMemory = 0;
    this.candidateState = 'groove';
    this.candidateDurationMs = 0;
    this.dropTrigger = 0;
    this.baselineWarmupFrames = 0;
    if (this.currentState === 'drop' || this.currentState === 'build') {
      this.currentState = 'groove';
      this.stateAgeMs = 0;
    }
  }

  public notifyTrackCut(): void {
    // Hard cut / new track: suppress false drops and re-warm baseline smoothly
    this.cutSuppressMs = 3000;
    this.tensionMemory = 0;
    this.candidateState = 'groove';
    this.candidateDurationMs = 0;
    this.dropTrigger = 0;
    this.baselineWarmupFrames = 0;
    this.currentState = 'groove';
    this.stateAgeMs = 0;
  }

  /**
   * True when the track is currently inside or just leaving a breakdown/build
   * so incoming bass impact is treated as a drop rather than a hard track cut.
   */
  public isExpectingDrop(): boolean {
    return (
      this.currentState === 'breakdown' ||
      this.currentState === 'build' ||
      this.tensionMemory > 0.25
    );
  }

  public update(
    dtMs: number,
    features: Readonly<SignalFeatures>,
    beat: Readonly<BeatClockState>,
    isDemoSilent = false,
    source: SignalSourceType = 'device'
  ): Readonly<SongStructureState> {
    const safeDtMs = finiteClamp(dtMs, 0.5, 50, 16.67);
    const s = this.state;

    // Decay transient drop pulse smoothly
    this.dropTrigger *= Math.exp(-safeDtMs / 420);
    if (this.dropTrigger < 0.002) this.dropTrigger = 0;

    if (this.dropCooldownMs > 0) this.dropCooldownMs = Math.max(0, this.dropCooldownMs - safeDtMs);
    if (this.cutSuppressMs > 0) this.cutSuppressMs = Math.max(0, this.cutSuppressMs - safeDtMs);
    this.stateAgeMs += safeDtMs;

    // Silent demo mode stays cleanly in groove with gentle breathing
    if (isDemoSilent) {
      this.currentState = 'groove';
      this.candidateState = 'groove';
      this.candidateDurationMs = 0;
      this.tension *= Math.exp(-safeDtMs / 400);
      this.tensionMemory = 0;
      s.state = 'groove';
      s.confidence = 0.92;
      s.intensity = 0.56;
      s.tension = this.tension;
      s.dropTrigger = 0;
      s.isSilence = false;
      s.lowRatio = 1;
      s.rmsRatio = 1;
      s.highRatio = 1;
      s.holdRemainingMs = 0;
      return s;
    }

    const rms = finiteClamp(features.preAgcRms, 0, 2, 0);
    const low = finiteClamp(features.preAgcLow, 0, 2, 0);
    const mid = finiteClamp(features.preAgcMid, 0, 2, 0);
    const high = finiteClamp(features.preAgcHigh, 0, 2, 0);
    const flux = finiteClamp(features.preAgcFlux, 0, 2, 0);

    const silenceThresh = source === 'mic' ? 0.026 : SILENCE_RMS_THRESHOLD;
    const isSilence = rms < silenceThresh;
    if (isSilence) {
      this.silenceAgeMs += safeDtMs;
      if (this.silenceAgeMs >= 800) {
        this.wasLongSilence = true;
      }
    } else {
      if (this.wasLongSilence) {
        // Exiting sustained silence into audio (e.g., sudden loudness spike):
        // suppress false drops and clear stale tension, while brief 1-beat breath gaps pass through.
        this.wasLongSilence = false;
        this.cutSuppressMs = Math.max(this.cutSuppressMs, 2400);
        this.tensionMemory = 0;
        this.tension = 0;
        this.candidateState = 'groove';
        this.candidateDurationMs = 0;
        this.dropTrigger = 0;
      }
      this.silenceAgeMs = 0;
    }

    // Update fast & slow EMAs strictly from pre-AGC signals
    const fastA = expAlpha(safeDtMs, 180);
    const lowFastA = expAlpha(safeDtMs, 140);
    const slowA = expAlpha(safeDtMs, 950);

    this.rmsFast += (rms - this.rmsFast) * fastA;
    this.rmsSlow += (rms - this.rmsSlow) * slowA;
    this.lowFast += (low - this.lowFast) * lowFastA;
    this.lowSlow += (low - this.lowSlow) * slowA;
    this.midFast += (mid - this.midFast) * fastA;
    this.highFast += (high - this.highFast) * fastA;
    this.highSlow += (high - this.highSlow) * slowA;

    // ------------------------------------------------------------------
    // Rolling Baseline (frozen during silence, breakdown, build, and drop!)
    // ------------------------------------------------------------------
    const canUpdateBaseline =
      !isSilence &&
      this.currentState === 'groove' &&
      this.cutSuppressMs < 1800 &&
      (this.baselineWarmupFrames < 60 ||
        (beat.confidence >= 0.35 && this.lowFast > this.baselineLow * 0.55));

    if (canUpdateBaseline) {
      this.baselineWarmupFrames++;
      // Fast warm-up during first ~1s after start or track cut, very slow afterward
      const bTau = this.baselineWarmupFrames < 65 ? 900 : 12000;
      const bA = expAlpha(safeDtMs, bTau);
      this.baselineRms += (Math.max(0.08, this.rmsFast) - this.baselineRms) * bA;
      this.baselineLow += (Math.max(0.08, this.lowFast) - this.baselineLow) * bA;
      this.baselineMid += (Math.max(0.05, this.midFast) - this.baselineMid) * bA;
      this.baselineHigh += (Math.max(0.03, this.highFast) - this.baselineHigh) * bA;
    }

    const lowRatio = this.lowFast / Math.max(0.07, this.baselineLow);
    const rmsRatio = this.rmsFast / Math.max(0.07, this.baselineRms);
    const highRatio = this.highFast / Math.max(0.035, this.baselineHigh);

    const rmsSlope = (this.rmsFast - this.rmsSlow) / Math.max(0.06, this.baselineRms);
    const lowJump = (this.lowFast - this.lowSlow) / Math.max(0.06, this.baselineLow);
    const highSlope = (this.highFast - this.highSlow) / Math.max(0.03, this.baselineHigh);

    // Silence handling: ease out of build/drop without firing false events
    if (isSilence && this.silenceAgeMs > 450) {
      this.tension *= Math.exp(-safeDtMs / 350);
      this.tensionMemory *= Math.exp(-safeDtMs / 900);
      if (this.currentState !== 'groove' && this.stateAgeMs >= MIN_HOLD_MS[this.currentState]) {
        this.currentState = 'groove';
        this.stateAgeMs = 0;
      }
      this.confidence += (0.25 - this.confidence) * expAlpha(safeDtMs, 350);
      this.syncState(lowRatio, rmsRatio, highRatio, true);
      return s;
    }

    // ------------------------------------------------------------------
    // Score each musical state from pre-AGC features
    // ------------------------------------------------------------------
    const lowWithheld = lowRatio < 0.56;
    const kicksSparse = beat.kickRate < 0.46 || beat.holdingTempo;

    // Breakdown: energy or low-end clearly removed while audio is still present
    let breakScore = 0;
    if (!isSilence && (lowRatio < 0.46 || (lowWithheld && kicksSparse))) {
      breakScore = finiteClamp(
        (0.68 - lowRatio) * 1.45 + (kicksSparse ? 0.28 : 0) + (rmsRatio < 0.72 ? 0.16 : 0),
        0,
        1
      );
    }

    // Build: rising high-freq/RMS tension while low-end is still below full groove
    let buildScore = 0;
    const risingEnergy = rmsSlope > 0.1 || highSlope > 0.18 || flux > 0.035;
    if (!isSilence && risingEnergy && lowRatio < 0.96 && (this.currentState === 'breakdown' || this.currentState === 'build' || highRatio > 1.15 || lowRatio < 0.74)) {
      buildScore = finiteClamp(
        Math.max(0, rmsSlope * 1.35) +
          Math.max(0, highSlope * 1.2) +
          (highRatio > 1.08 ? (highRatio - 1.08) * 0.65 : 0) +
          (this.currentState === 'breakdown' ? 0.22 : 0),
        0,
        1
      );
    }

    // Update tension memory (persists ~2.8s after leaving breakdown/build so drop registers cleanly)
    if (this.currentState === 'breakdown' || this.currentState === 'build' || breakScore > 0.55 || buildScore > 0.55) {
      const targetTension = finiteClamp(Math.max(buildScore, this.currentState === 'breakdown' ? 0.35 : 0), 0, 1);
      this.tension += (targetTension - this.tension) * expAlpha(safeDtMs, 260);
      this.tensionMemory = Math.max(this.tensionMemory, this.currentState === 'build' ? 1.0 : 0.72);
    } else {
      this.tension *= Math.exp(-safeDtMs / 480);
      this.tensionMemory *= Math.exp(-safeDtMs / 2400);
    }

    // Drop: sudden pre-AGC low-end return & RMS surge after breakdown/build tension
    let dropScore = 0;
    const canDrop =
      this.dropCooldownMs <= 0 &&
      this.cutSuppressMs <= 0 &&
      this.tensionMemory >= 0.28 &&
      this.currentState !== 'drop';

    if (canDrop && lowRatio >= 0.9 && rmsRatio >= 0.82 && (lowJump > 0.18 || beat.kickOnset > 0.5 || flux > 0.04)) {
      dropScore = finiteClamp(
        (lowRatio - 0.72) * 0.95 +
          Math.max(0, lowJump) * 1.1 +
          (this.tensionMemory * 0.32) +
          (beat.kickOnset > 0.5 ? 0.22 : 0),
        0,
        1
      );
    }

    // Decide desired next state
    let desired: MusicalState = this.currentState;
    let desiredConf = 0.72;

    if (dropScore >= 0.64) {
      desired = 'drop';
      desiredConf = dropScore;
    } else if (this.currentState === 'drop') {
      // Hold drop firmly until minimum hold completes, then settle to groove
      if (this.stateAgeMs >= MIN_HOLD_MS.drop) {
        desired = breakScore >= 0.58 ? 'breakdown' : 'groove';
        desiredConf = breakScore >= 0.58 ? breakScore : 0.78;
      } else {
        desired = 'drop';
        desiredConf = Math.max(0.7, this.confidence);
      }
    } else if (buildScore >= 0.56) {
      desired = 'build';
      desiredConf = buildScore;
    } else if (breakScore >= 0.52) {
      desired = 'breakdown';
      desiredConf = breakScore;
    } else {
      desired = 'groove';
      desiredConf = finiteClamp(0.55 + Math.min(0.4, beat.confidence * 0.4), 0.35, 0.95);
    }

    // Hysteresis + Minimum Hold Time (prevents rapid flickering)
    const minHold = MIN_HOLD_MS[this.currentState];
    // Allow early exit from breakdown/build ONLY into a confirmed drop
    const urgentDrop = desired === 'drop' && (this.currentState === 'breakdown' || (this.currentState === 'build' && this.stateAgeMs >= 450));
    const holdSatisfied = this.stateAgeMs >= minHold || urgentDrop;

    const requiredConfirmMs =
      desired === 'drop'
        ? 95
        : desired === 'build'
          ? 240
          : desired === 'breakdown'
            ? 340
            : 450;

    if (desired !== this.currentState && holdSatisfied) {
      if (desired === this.candidateState) {
        this.candidateDurationMs += safeDtMs;
      } else {
        this.candidateState = desired;
        this.candidateDurationMs = safeDtMs;
      }

      if (this.candidateDurationMs >= requiredConfirmMs && desiredConf >= 0.5) {
        this.currentState = desired;
        this.stateAgeMs = 0;
        this.candidateDurationMs = 0;
        this.confidence = desiredConf;

        if (desired === 'drop') {
          this.dropTrigger = 1.0;
          this.dropCooldownMs = DROP_COOLDOWN_MS;
          this.tensionMemory = 0;
        }
      }
    } else {
      this.candidateState = this.currentState;
      this.candidateDurationMs = 0;
      this.confidence += (desiredConf - this.confidence) * expAlpha(safeDtMs, 260);
    }

    this.syncState(lowRatio, rmsRatio, highRatio, false);
    return s;
  }

  private syncState(lowRatio: number, rmsRatio: number, highRatio: number, isSilence: boolean): void {
    const s = this.state;
    const minHold = MIN_HOLD_MS[this.currentState];
    s.state = this.currentState;
    s.confidence = finiteClamp(this.confidence, 0, 1, 0.5);
    s.intensity = finiteClamp((rmsRatio * 0.55 + lowRatio * 0.45) * 0.56, 0, 1, 0.4);
    s.tension = finiteClamp(this.tension, 0, 1, 0);
    s.dropTrigger = finiteClamp(this.dropTrigger, 0, 1, 0);
    s.isSilence = isSilence;
    s.lowRatio = finiteClamp(lowRatio, 0, 4, 1);
    s.rmsRatio = finiteClamp(rmsRatio, 0, 4, 1);
    s.highRatio = finiteClamp(highRatio, 0, 4, 1);
    s.holdRemainingMs = Math.max(0, minHold - this.stateAgeMs);
  }
}
