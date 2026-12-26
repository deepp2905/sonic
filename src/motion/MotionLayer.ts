/**
 * Shared Authoritative Motion Layer (Calm Liquid Reference — Study 05 feel)
 *
 * Single source of truth between Audio/DSP and ALL 5 visual studies.
 * Studies must NEVER read raw audio values directly.
 *
 * Guarantees:
 * - Calm, always-moving, never sharp, never static (Study 05 reference).
 * - Pre-beat anticipation (~100 ms lead) on `beatPulse` only, so it peaks ON the predicted beat.
 * - `kickPulse`, `bassPunch`, `snarePulse` and `hatPulse` are clean hits: they swell on each
 *   detected transient and fall back near zero. Sustained loudness belongs to `subWeight`,
 *   `midBody`, `airShimmer` and `energy`.
 * - `driftTime` surges on each kick and settles before the next, averaging its normal pace.
 * - Energy, color, camera, scene & structure weights: velocity-preserving damped springs
 *   that can be interrupted at any frame without jumping or losing momentum.
 * - Always-advancing `driftTime` and `idleBreath` for slow alive drift during silence.
 * - Every input and every output is finite-checked (rejects NaN & Infinity) and clamped.
 * - Frame-rate independent with delta-time strictly capped at MAX_DT_SEC = 0.05s.
 * - Zero per-frame allocations (mutates pre-allocated buffers in place).
 */

import type { SignalSourceType } from '../audio/SignalAnalyzer';
import type { MusicalState } from '../audio/SongStructure';
import { DampedSpring, expAlpha, finiteClamp, wrapPhase01 } from './SpringPrimitives';

export const MAX_DT_SEC = 0.05;
export const MAX_DT_MS = MAX_DT_SEC * 1000;
export const MOTION_SPECTRUM_BINS = 64;
export const MOTION_WAVEFORM_SAMPLES = 128;

export interface MotionLayerInput {
  /** 0..1 strength of every drum hit (default 1) */
  hitGain?: number;
  rawSub: number;
  rawKick: number;
  rawMid: number;
  rawAir: number;
  kickOnset: number;
  snareOnset: number;
  hatOnset: number;
  rawEnergy: number;
  beatPhase: number;
  bpm: number;
  nextBeatMs: number;
  beatConfidence: number;
  holdingTempo: boolean;
  ambiguousTempo: boolean;
  musicalState: MusicalState;
  structureConfidence: number;
  tension: number;
  dropTrigger: number;
  isSilence: boolean;
  playing: boolean;
  source: SignalSourceType;
  spectrum: Float32Array;
  waveform: Float32Array;
  timestamp: number;
}

/**
 * Softness of every hit: 18 ms swells to a rounded peak ~40 ms after the drum, then falls back
 * near zero inside one beat. Lower snaps harder; higher starts to feel late.
 */
const HIT_ATTACK_MS = 18;
const KICK_HIT_DECAY_MS = 140;
const BASS_HIT_DECAY_MS = 180;
const SNARE_HIT_DECAY_MS = 130;
const HAT_HIT_DECAY_MS = 70;
const FLASH_HIT_DECAY_MS = 170;
/** Brief hits read as flicker at full size, so the shorter the drum, the smaller its largest hit. */
const SNARE_HIT_SIZE = 0.85;
const HAT_HIT_SIZE = 0.6;
/** Crowded hits shrink too: full size when this far apart (a 125 BPM kick)... */
const HIT_FULL_GAP_MS = 480;
/** ...easing down to `HIT_CROWDED_SIZE` of that when this close together. */
const HIT_CROWDED_GAP_MS = 200;
const HIT_CROWDED_SIZE = 0.5;
/** Large-area flashes stay under 3 per second (WCAG 2.3.1), however fast kicks arrive. */
const MIN_FLASH_GAP_MS = 345;
/** How long visuals keep treating the music as kick-driven after the last kick. */
const KICK_PRESENCE_FADE_MS = 1500;
/** Between kicks, `bassPunch` follows only bass rising above its own recent average. */
const BASS_AVERAGE_MS = 600;
const BASS_RISE_GAIN = 1.6;
const BASS_RISE_MAX = 0.5;

export interface MotionFrame {
  // Timing (strictly capped)
  dtSec: number;
  dtMs: number;
  elapsedSec: number;
  /** Continuously advancing drift clock (keeps slow alive motion in silence) */
  driftTime: number;
  /** Slow sinusoidal idle breathing scalar (0..1) */
  idleBreath: number;

  // Calm liquid percussion (snappy responsive attack/release, pre-beat anticipation)
  bassPunch: number;
  kickPulse: number;
  snarePulse: number;
  hatPulse: number;
  /** Rate-limited kick flash, safe for lighting large areas */
  flashPulse: number;
  /** 0..1 how kick-driven the music is right now; 0 when there is no kick to follow */
  kickPresence: number;
  beatPulse: number;
  /** 0..1 smooth anticipation ramp rising ~100ms before the predicted beat */
  anticipation: number;
  /** 0..1 smooth mix toward resting default states during mic silence */
  micSilenceMix: number;

  // Interruptible velocity-preserving macro channels (DampedSpring outputs)
  energy: number;
  subWeight: number;
  midBody: number;
  airShimmer: number;
  colorShift: number;
  cameraZoom: number;
  cameraSway: number;
  sceneTension: number;
  luminanceBoost: number;
  /** Number of significant rising luminance events in the rolling 1000ms window (<= 3) */
  flashCount1s: number;
  /** True while the WCAG 2.3.1 rolling 3-flash/sec governor is actively capping luminance */
  flashGoverned: boolean;

  // Smooth structure blend weights (0..1)
  breakdownMix: number;
  buildMix: number;
  dropMix: number;
  calmIdle: number;

  // Clamped BeatClock & SongStructure readouts
  bpm: number;
  beatPhase: number;
  nextBeatMs: number;
  beatConfidence: number;
  holdingTempo: boolean;
  ambiguousTempo: boolean;
  musicalState: MusicalState;
  structureConfidence: number;

  // Sanitized pre-allocated spectral/waveform buffers
  spectrum: Float32Array;
  waveform: Float32Array;

  playing: boolean;
  source: SignalSourceType;
  timestamp: number;
}

/** One-shot envelope: swells to a rounded peak when triggered, then decays to zero. */
class HitEnvelope {
  public value = 0;
  private source = 0;
  private msSinceHit = 1000;
  private averageGapMs = HIT_FULL_GAP_MS;
  /** Restores the height lost to rounding, so a full hit still peaks at 1 */
  private readonly makeup: number;

  constructor(
    private readonly attackMs: number,
    private readonly decayMs: number,
    /** Peak of a hit with plenty of room around it */
    private readonly size = 1
  ) {
    const peakMs = ((attackMs * decayMs) / (decayMs - attackMs)) * Math.log(decayMs / attackMs);
    this.makeup = Math.exp(peakMs / decayMs);
  }

  public trigger(peak: number): void {
    this.averageGapMs += (this.msSinceHit - this.averageGapMs) * 0.4;
    const room = Math.min(this.msSinceHit, this.averageGapMs);
    this.msSinceHit = 0;
    const spread = finiteClamp((room - HIT_CROWDED_GAP_MS) / (HIT_FULL_GAP_MS - HIT_CROWDED_GAP_MS), 0, 1, 1);
    const size = this.size * (HIT_CROWDED_SIZE + (1 - HIT_CROWDED_SIZE) * spread);
    this.source = Math.max(this.source, peak * size * this.makeup);
  }

  public step(dtMs: number): number {
    this.msSinceHit = Math.min(1000, this.msSinceHit + dtMs);
    this.value += (this.source - this.value) * expAlpha(dtMs, this.attackMs);
    this.source *= Math.exp(-dtMs / this.decayMs);
    return this.value;
  }
}

export class MotionLayer {
  // Responsive percussion followers (two-stage cascade eliminates 1-frame snaps)
  private readonly kickHit = new HitEnvelope(HIT_ATTACK_MS, KICK_HIT_DECAY_MS);
  private readonly bassHit = new HitEnvelope(HIT_ATTACK_MS, BASS_HIT_DECAY_MS);
  private bassAverage = 0;
  private bassRise = 0;
  private readonly snareHit = new HitEnvelope(HIT_ATTACK_MS, SNARE_HIT_DECAY_MS, SNARE_HIT_SIZE);
  private readonly hatHit = new HitEnvelope(HIT_ATTACK_MS, HAT_HIT_DECAY_MS, HAT_HIT_SIZE);
  private readonly flashHit = new HitEnvelope(HIT_ATTACK_MS, FLASH_HIT_DECAY_MS);
  private msSinceFlash = 1000;
  private kickPresence = 0;
  private beatStage1 = 0;
  private beatEnv = 0;
  private anticipationEnv = 0;

  // Interruptible velocity-preserving springs tuned for lively response
  private readonly energySpring = new DampedSpring(0.32, 24, 9.2, 0, 1);
  private readonly subSpring = new DampedSpring(0.28, 34, 10.5, 0, 1);
  private readonly midSpring = new DampedSpring(0.22, 34, 10.8, 0, 1);
  private readonly airSpring = new DampedSpring(0.18, 42, 11.8, 0, 1);
  private readonly colorSpring = new DampedSpring(0.15, 16, 7.2, 0, 1);
  private readonly camZoomSpring = new DampedSpring(0.0, 10, 6.8, 0, 1);
  private readonly camSwaySpring = new DampedSpring(0.0, 6.5, 5.2, -1, 1);
  private readonly tensionSpring = new DampedSpring(0.0, 12, 7.4, 0, 1);
  private readonly breakSpring = new DampedSpring(0.0, 9, 6.4, 0, 1);
  private readonly buildSpring = new DampedSpring(0.0, 11, 7.0, 0, 1);
  private readonly dropSpring = new DampedSpring(0.0, 16, 8.2, 0, 1);
  private readonly idleSpring = new DampedSpring(0.0, 6, 5.2, 0, 1);
  private readonly micSilenceSpring = new DampedSpring(0.0, 9.5, 6.2, 0, 1);
  private readonly lumSpring = new DampedSpring(0.0, 18, 9.0, 0, 1);

  private elapsedSec = 0;
  private driftTime = 0;
  private lastInputDrop = 0;
  private stallFrames = 0;
  private sourceCrossfadeTimer = 0;
  private prevEnergyOut = 0.32;
  private prevLumOut = 0;
  private prevColorOut = 0.15;

  // Rolling 1000ms WCAG 2.3.1 flash limiter (<= 3 full-screen luminance rises/sec)
  private readonly flashTimestamps = new Float64Array(8);
  private flashWriteIdx = 0;
  private lumTrough = 0;
  private lumPeak = 0;
  private inLumRise = false;
  private flashCount1s = 0;
  private flashGoverned = false;

  public readonly frame: MotionFrame = {
    dtSec: 1 / 60,
    dtMs: 16.67,
    elapsedSec: 0,
    driftTime: 0,
    idleBreath: 0.5,
    bassPunch: 0,
    kickPulse: 0,
    snarePulse: 0,
    hatPulse: 0,
    flashPulse: 0,
    kickPresence: 0,
    beatPulse: 0,
    anticipation: 0,
    micSilenceMix: 0,
    energy: 0.32,
    subWeight: 0.28,
    midBody: 0.22,
    airShimmer: 0.18,
    colorShift: 0.15,
    cameraZoom: 0,
    cameraSway: 0,
    sceneTension: 0,
    luminanceBoost: 0,
    flashCount1s: 0,
    flashGoverned: false,
    breakdownMix: 0,
    buildMix: 0,
    dropMix: 0,
    calmIdle: 0,
    bpm: 125,
    beatPhase: 0,
    nextBeatMs: 480,
    beatConfidence: 0.9,
    holdingTempo: false,
    ambiguousTempo: false,
    musicalState: 'groove',
    structureConfidence: 0.72,
    spectrum: new Float32Array(MOTION_SPECTRUM_BINS),
    waveform: new Float32Array(MOTION_WAVEFORM_SAMPLES),
    playing: true,
    source: 'demo',
    timestamp: 0,
  };

  /**
   * Called after tab becomes visible or following a severe frame stall.
   * Caps next few deltas cleanly without wiping current position or velocity.
   */
  public notifyStall(): void {
    this.stallFrames = 2;
  }

  /**
   * Called on input switch — keeps current MotionFrame position and velocity
   * intact and briefly softens attack gain so source switches never snap or flash.
   */
  public notifySourceSwitch(): void {
    this.stallFrames = 1;
    this.sourceCrossfadeTimer = 0.36;
  }

  /**
   * Called on hard track cut — softens transient bursts briefly while
   * keeping springs smoothly coasting from their current value & velocity.
   */
  public notifyTrackCut(): void {
    this.sourceCrossfadeTimer = 0.32;
  }

  public update(rawDtMs: number, input: Readonly<MotionLayerInput>): Readonly<MotionFrame> {
    // 1. Cap delta time strictly (stall / hidden-tab protection)
    let dtMs = finiteClamp(rawDtMs, 0.5, MAX_DT_MS, 16.67);
    if (this.stallFrames > 0) {
      dtMs = Math.min(dtMs, 16.67);
      this.stallFrames--;
    }
    const dtSec = dtMs * 0.001;
    this.elapsedSec += dtSec;

    // 2. Sanitize & clamp ALL incoming values (reject NaN & Infinity)
    const playing = Boolean(input.playing);
    const isSilence = Boolean(input.isSilence);
    const micSilenceTarget = input.source === 'mic' && (!playing || isSilence) ? 1.0 : 0.0;
    const micSilenceMix = this.micSilenceSpring.step(micSilenceTarget, dtSec);
    const micActive = 1 - micSilenceMix;

    const inSub = playing ? finiteClamp(input.rawSub, 0, 1, 0) * micActive : 0;
    const inKick = playing ? finiteClamp(input.rawKick, 0, 1, 0) * micActive : 0;
    const inMid = playing ? finiteClamp(input.rawMid, 0, 1, 0) * micActive : 0;
    const inAir = playing ? finiteClamp(input.rawAir, 0, 1, 0) * micActive : 0;
    const inEnergy = playing ? finiteClamp(input.rawEnergy, 0, 1, 0) * micActive : 0.06 * micActive;
    const inKickOnset = playing ? finiteClamp(input.kickOnset, 0, 1, 0) * micActive : 0;
    const inSnareOnset = playing ? finiteClamp(input.snareOnset, 0, 1, 0) * micActive : 0;
    const inHatOnset = playing ? finiteClamp(input.hatOnset, 0, 1, 0) * micActive : 0;
    const inBeatPhase = wrapPhase01(input.beatPhase);
    const inBpm = finiteClamp(input.bpm, 82, 180, 125);
    const inNextBeatMs = finiteClamp(input.nextBeatMs, 0, 2000, 480);
    const inConf = playing ? finiteClamp(input.beatConfidence, 0, 1, 0) : 0;
    const inStructConf = playing ? finiteClamp(input.structureConfidence, 0, 1, 0) : 0;
    const inTension = playing ? finiteClamp(input.tension, 0, 1, 0) * micActive : 0;
    const inDrop = playing ? finiteClamp(input.dropTrigger, 0, 1, 0) * micActive : 0;

    // Soft crossfade envelope after source switch or hard cut (never snaps or blanks)
    let cutSoftener = 1.0;
    if (this.sourceCrossfadeTimer > 0) {
      this.sourceCrossfadeTimer = Math.max(0, this.sourceCrossfadeTimer - dtSec);
      const u = 1 - this.sourceCrossfadeTimer / 0.36;
      cutSoftener = 0.42 + 0.58 * finiteClamp(u, 0, 1, 1);
    }

    // Always-moving slow drift clock & breathing cycle (stays alive even in non-mic silence)
    const driftSpeed = playing && !isSilence ? 0.48 + this.prevEnergyOut * 0.62 : 0.35;
    this.kickPresence *= Math.exp(-dtMs / KICK_PRESENCE_FADE_MS);
    if (inKickOnset > 0.35) this.kickPresence = 1;
    const surge = 1 + this.kickPresence * (this.kickHit.value * 1.4 - 0.55);
    this.driftTime += dtSec * driftSpeed * surge;
    const idleBreath = 0.5 + 0.5 * Math.sin(this.driftTime * 0.92);

    // 3. Pre-beat anticipation: start rising ~160 ms before the predicted beat
    //    and crest ~45 ms ahead so the two-stage eased beatPulse peaks ON the beat.
    const LEAD_MS = 160;
    const CREST_MS = 45;
    let rawAntic = 0;
    if (playing && !isSilence && !input.ambiguousTempo && inConf >= 0.35) {
      const confGain = 0.55 + 0.45 * inConf;
      if (inNextBeatMs <= LEAD_MS && inNextBeatMs > CREST_MS) {
        const u = finiteClamp(1 - (inNextBeatMs - CREST_MS) / (LEAD_MS - CREST_MS), 0, 1, 0);
        // Smoothstep ramp (zero slope at entry and crest)
        rawAntic = u * u * (3 - 2 * u) * confGain;
      } else if (inNextBeatMs <= CREST_MS) {
        const u = finiteClamp(inNextBeatMs / CREST_MS, 0, 1, 0);
        rawAntic = (0.72 + 0.28 * u) * confGain;
      }
    }
    const aTau = rawAntic * micActive > this.anticipationEnv ? 28 : 150;
    this.anticipationEnv += (rawAntic * cutSoftener * micActive - this.anticipationEnv) * expAlpha(dtMs, aTau);

    const hitLevel = cutSoftener * finiteClamp(input.hitGain ?? 1, 0, 1, 1);

    // 4. Clean hits for each drum, plus a smooth two-stage follower for the predicted beat
    if (inKickOnset > 0.35) {
      this.kickHit.trigger(inKickOnset * hitLevel);
      this.bassHit.trigger(inKickOnset * hitLevel);
    }
    this.msSinceFlash += dtMs;
    if (inKickOnset > 0.35 && this.msSinceFlash >= MIN_FLASH_GAP_MS) {
      this.flashHit.trigger(inKickOnset * hitLevel);
      this.msSinceFlash = 0;
    }
    const flashPulse = this.flashHit.step(dtMs);
    if (inSnareOnset > 0.35) this.snareHit.trigger(inSnareOnset * hitLevel);
    if (inHatOnset > 0.35) this.hatHit.trigger(inHatOnset * hitLevel);
    const snarePulse = this.snareHit.step(dtMs);
    const hatPulse = this.hatHit.step(dtMs);
    const kickPulse = this.kickHit.step(dtMs);

    // Bass notes between kicks (or music with no kick) still register, but held bass does not
    const bassLevel = Math.max(inSub, inKick);
    this.bassAverage += (bassLevel - this.bassAverage) * expAlpha(dtMs, BASS_AVERAGE_MS);
    const bassRiseTarget =
      finiteClamp((bassLevel - this.bassAverage) * BASS_RISE_GAIN, 0, BASS_RISE_MAX, 0) * cutSoftener;
    this.bassRise +=
      (bassRiseTarget - this.bassRise) * expAlpha(dtMs, bassRiseTarget > this.bassRise ? 14 : 90);
    const bassPunch = Math.max(this.bassHit.step(dtMs), this.bassRise);

    const beatTarget =
      Math.max(
        this.anticipationEnv * 0.96,
        inKickOnset > 0.5 ? (inConf < 0.35 ? 0.92 : 0.74) : 0
      ) *
      cutSoftener *
      micActive;
    const bA1 = expAlpha(dtMs, beatTarget > this.beatStage1 ? 16 : 115);
    this.beatStage1 += (beatTarget - this.beatStage1) * bA1;
    const bA2 = expAlpha(dtMs, this.beatStage1 > this.beatEnv ? 18 : 130);
    this.beatEnv += (this.beatStage1 - this.beatEnv) * bA2;

    // 5. Calm idle target when paused, silent, or beat confidence is low/ambiguous
    const lowConfFactor =
      !playing || isSilence
        ? 1.0
        : input.musicalState === 'drop'
          ? 0.0
          : input.ambiguousTempo
            ? 0.85
            : input.holdingTempo
              ? Math.min(0.22, inConf < 0.38 ? finiteClamp((0.38 - inConf) / 0.38, 0, 1, 0) : 0)
              : inConf < 0.38
                ? finiteClamp((0.38 - inConf) / 0.38, 0, 1, 0)
                : 0;
    const calmIdle = this.idleSpring.step(lowConfFactor, dtSec);
    // Keep live audible mic input lively even when beat confidence is low (speech, acoustic, pre-lock)
    const calmDamp = input.source === 'mic' ? calmIdle * 0.12 : calmIdle;

    // 6. Interruptible velocity-preserving springs
    const isBreak = playing && input.musicalState === 'breakdown' ? micActive : 0;
    const isBuild = playing && input.musicalState === 'build' ? micActive : 0;
    const isDrop = playing && input.musicalState === 'drop' ? micActive : 0;

    // Subtle smooth velocity lift on fresh confirmed drop (never teleports or spikes)
    if (inDrop > 0.65 && this.lastInputDrop <= 0.65) {
      this.camZoomSpring.impulse(0.65);
      this.energySpring.impulse(0.45);
      this.lumSpring.impulse(0.55);
    }
    this.lastInputDrop = inDrop;

    const idleEnergyFloor = (0.14 + idleBreath * 0.08) * micActive;
    const targetEnergy =
      (inEnergy * (1 - calmDamp * 0.48) + idleEnergyFloor * (calmDamp * 0.48)) * micActive;
    const targetSub =
      (inSub * (1 - calmDamp * 0.38) + (0.08 + idleBreath * 0.06) * calmDamp) * micActive;
    const targetMid =
      (inMid * (1 - calmDamp * 0.35) + (0.06 + idleBreath * 0.05) * calmDamp) * micActive;
    const targetAir =
      (inAir * (1 - calmDamp * 0.32) + (0.04 + idleBreath * 0.03) * calmDamp) * micActive;

    const breakMix = this.breakSpring.step(isBreak, dtSec);
    const buildMix = this.buildSpring.step(isBuild, dtSec);
    const dropMix = this.dropSpring.step(isDrop, dtSec);
    const sceneTension = this.tensionSpring.step(Math.max(inTension, buildMix * 0.7) * micActive, dtSec);

    const energy = this.energySpring.step(targetEnergy, dtSec);
    const subWeight = this.subSpring.step(targetSub, dtSec);
    const midBody = this.midSpring.step(targetMid, dtSec);
    const airShimmer = this.airSpring.step(targetAir, dtSec);

    const targetColor =
      finiteClamp(energy * 0.55 + sceneTension * 0.25 + dropMix * 0.35 - breakMix * 0.2, 0, 1, 0) *
      micActive;
    const targetZoom =
      finiteClamp(energy * 0.35 + dropMix * 0.45 + sceneTension * 0.2 - breakMix * 0.15, 0, 1, 0) *
      micActive;
    const targetSway =
      Math.sin(this.driftTime * (0.48 + energy * 0.22)) *
      (0.3 + 0.38 * (1 - calmIdle * 0.4)) *
      micActive;
    const targetLum =
      finiteClamp(
        inDrop * 0.45 + dropMix * 0.32 + kickPulse * 0.14 * (1 - calmIdle * 0.7),
        0,
        1,
        0
      ) * micActive;

    const colorShift = this.colorSpring.step(targetColor, dtSec);
    const cameraZoom = this.camZoomSpring.step(targetZoom, dtSec);
    const cameraSway = this.camSwaySpring.step(targetSway, dtSec);
    const luminanceBoost = this.lumSpring.step(targetLum, dtSec);

    // Gentle slew-rate guards against sudden loudness spikes / extreme transients
    const safeEnergy = slewClamp(this.prevEnergyOut, energy, 1.15 * dtSec);
    const safeColor = slewClamp(this.prevColorOut, colorShift, 0.9 * dtSec);
    let safeLum = slewClamp(this.prevLumOut, luminanceBoost * cutSoftener, 1.45 * dtSec);

    // Rolling 1000ms <= 3 full-screen flashes/sec governor (WCAG 2.3.1)
    const nowMs = this.elapsedSec * 1000;
    let activeFlashes = 0;
    for (let i = 0; i < this.flashTimestamps.length; i++) {
      const ts = this.flashTimestamps[i];
      if (ts > 0 && nowMs - ts <= 1000) {
        activeFlashes++;
      } else if (ts > 0) {
        this.flashTimestamps[i] = 0;
      }
    }

    let governed = false;
    if (safeLum < this.lumTrough) {
      this.lumTrough = safeLum;
    }
    if (safeLum > this.lumPeak) {
      this.lumPeak = safeLum;
    }
    if (!this.inLumRise && safeLum - this.lumTrough >= 0.16) {
      if (activeFlashes >= 3) {
        governed = true;
        safeLum = Math.min(safeLum, this.lumTrough + 0.10);
        this.lumPeak = safeLum;
      } else {
        this.flashTimestamps[this.flashWriteIdx] = nowMs;
        this.flashWriteIdx = (this.flashWriteIdx + 1) % this.flashTimestamps.length;
        activeFlashes++;
        this.inLumRise = true;
        this.lumPeak = safeLum;
      }
    } else if (this.inLumRise && safeLum < this.lumPeak - 0.08) {
      this.inLumRise = false;
      this.lumTrough = safeLum;
      this.lumPeak = safeLum;
    } else if (activeFlashes >= 3 && safeLum > this.lumTrough + 0.10) {
      governed = true;
      safeLum = Math.min(safeLum, this.lumTrough + 0.10);
    }

    this.flashCount1s = Math.min(3, activeFlashes);
    this.flashGoverned = governed;
    this.prevEnergyOut = safeEnergy;
    this.prevColorOut = safeColor;
    this.prevLumOut = safeLum;

    // 7. Sanitize spectrum[64] and waveform[128]. The engine's Attack/Release already smooths the
    //    spectrum, so only a brief de-step is applied here.
    const specOut = this.frame.spectrum;
    const specIn = input.spectrum;
    const sCount = Math.min(MOTION_SPECTRUM_BINS, specIn ? specIn.length : 0);
    for (let i = 0; i < MOTION_SPECTRUM_BINS; i++) {
      const raw = i < sCount && playing ? finiteClamp(specIn[i], 0, 1, 0) * micActive : 0;
      const idleWave = (0.04 + 0.035 * Math.sin(this.driftTime * 0.85 + i * 0.2)) * micActive;
      const target =
        Math.max(raw * (1 - calmDamp * 0.45), idleWave * (0.35 + calmDamp * 0.65)) * micActive;
      specOut[i] = finiteClamp(specOut[i] + (target - specOut[i]) * expAlpha(dtMs, 8), 0, 1, 0);
    }

    const waveOut = this.frame.waveform;
    const waveIn = input.waveform;
    const wCount = Math.min(MOTION_WAVEFORM_SAMPLES, waveIn ? waveIn.length : 0);
    const wAlpha = expAlpha(dtMs, 30);
    for (let i = 0; i < MOTION_WAVEFORM_SAMPLES; i++) {
      const raw = i < wCount && playing ? finiteClamp(waveIn[i], -1, 1, 0) * micActive : 0;
      const idleW =
        Math.sin(this.driftTime * 1.15 + i * 0.12) * 0.07 * Math.max(0.25, calmDamp) * micActive;
      const target = (raw * (1 - calmDamp * 0.45) + idleW) * micActive;
      waveOut[i] = finiteClamp(waveOut[i] + (target - waveOut[i]) * wAlpha, -1, 1, 0);
    }

    // 8. Write final strictly-clamped, NaN-free output frame
    const f = this.frame;
    f.dtSec = dtSec;
    f.dtMs = dtMs;
    f.elapsedSec = this.elapsedSec;
    f.driftTime = this.driftTime;
    f.idleBreath = finiteClamp(idleBreath, 0, 1, 0.5);

    f.bassPunch = finiteClamp(bassPunch, 0, 1, 0);
    f.kickPulse = finiteClamp(kickPulse, 0, 1, 0);
    f.snarePulse = finiteClamp(snarePulse, 0, 1, 0);
    f.hatPulse = finiteClamp(hatPulse, 0, 1, 0);
    f.flashPulse = finiteClamp(flashPulse, 0, 1, 0);
    f.kickPresence = finiteClamp(this.kickPresence, 0, 1, 0);
    f.beatPulse = finiteClamp(this.beatEnv, 0, 1, 0);
    f.anticipation = finiteClamp(this.anticipationEnv, 0, 1, 0);
    f.micSilenceMix = finiteClamp(micSilenceMix, 0, 1, 0);

    f.energy = finiteClamp(safeEnergy, 0, 1, 0);
    f.subWeight = finiteClamp(subWeight, 0, 1, 0);
    f.midBody = finiteClamp(midBody, 0, 1, 0);
    f.airShimmer = finiteClamp(airShimmer, 0, 1, 0);
    f.colorShift = finiteClamp(safeColor, 0, 1, 0);
    f.cameraZoom = finiteClamp(cameraZoom, 0, 1, 0);
    f.cameraSway = finiteClamp(cameraSway, -1, 1, 0);
    f.sceneTension = finiteClamp(sceneTension, 0, 1, 0);
    f.luminanceBoost = finiteClamp(safeLum, 0, 1, 0);
    f.flashCount1s = this.flashCount1s;
    f.flashGoverned = this.flashGoverned;

    f.breakdownMix = finiteClamp(breakMix, 0, 1, 0);
    f.buildMix = finiteClamp(buildMix, 0, 1, 0);
    f.dropMix = finiteClamp(dropMix, 0, 1, 0);
    f.calmIdle = finiteClamp(calmIdle, 0, 1, 0);

    f.bpm = inBpm;
    f.beatPhase = inBeatPhase;
    f.nextBeatMs = inNextBeatMs;
    f.beatConfidence = inConf;
    f.holdingTempo = Boolean(input.holdingTempo);
    f.ambiguousTempo = Boolean(input.ambiguousTempo);
    f.musicalState = input.musicalState;
    f.structureConfidence = inStructConf;

    f.playing = playing;
    f.source = input.source;
    f.timestamp = Number.isFinite(input.timestamp) ? input.timestamp : 0;

    return f;
  }
}

function slewClamp(prev: number, next: number, maxDelta: number): number {
  const diff = next - prev;
  if (diff > maxDelta) return prev + maxDelta;
  if (diff < -maxDelta) return prev - maxDelta;
  return next;
}
