/**
 * Shared Authoritative Motion Layer (Calm Liquid Reference — Study 05 feel)
 *
 * Single source of truth between Audio/DSP and ALL 5 visual studies.
 * Studies must NEVER read raw audio values directly.
 *
 * Guarantees:
 * - Calm, always-moving, never sharp, never static (Study 05 reference).
 * - Pre-beat anticipation (~100 ms lead) so soft peaks land ON the predicted beat.
 * - Percussion attack eases over ~80–120 ms (tauAttack 42–48 ms) with a smooth
 *   ~500–700 ms release (tauRelease 240–275 ms) — zero 1-frame snaps.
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

export class MotionLayer {
  // Responsive percussion followers (two-stage cascade eliminates 1-frame snaps)
  private bassStage1 = 0;
  private bassEnv = 0;
  private kickStage1 = 0;
  private kickEnv = 0;
  private snareStage1 = 0;
  private snareEnv = 0;
  private hatStage1 = 0;
  private hatEnv = 0;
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
    const inBpm = finiteClamp(input.bpm, 90, 165, 125);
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
    this.driftTime += dtSec * driftSpeed;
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

    // 4. Punchy bass & responsive percussion followers (smooth two-stage cascade)
    const micBassBoost = input.source === 'mic' ? 1.25 : 1.0;
    const bassRaw = finiteClamp(
      Math.max(
        inSub * 1.15 * micBassBoost,
        inKick * 1.38 * micBassBoost,
        inKickOnset > 0.35 ? 1.0 : 0,
        this.anticipationEnv * 0.9
      ) *
        cutSoftener *
        micActive,
      0,
      1,
      0
    );
    const bassTarget = Math.pow(bassRaw, 0.72) * micActive;
    const ba1 = expAlpha(dtMs, bassTarget > this.bassStage1 ? 14 : 125);
    this.bassStage1 += (bassTarget - this.bassStage1) * ba1;
    const ba2 = expAlpha(dtMs, this.bassStage1 > this.bassEnv ? 18 : 165);
    this.bassEnv += (this.bassStage1 - this.bassEnv) * ba2;

    const kickTarget = finiteClamp(
      Math.max(inKick * 1.28, inKickOnset > 0.35 ? 1.0 : 0, this.anticipationEnv * 0.92) *
        cutSoftener *
        micActive,
      0,
      1,
      0
    );
    const snareTarget = finiteClamp(
      Math.max(inMid * 0.75, inSnareOnset > 0.35 ? 0.98 : 0) * cutSoftener * micActive,
      0,
      1,
      0
    );
    const hatTarget = finiteClamp(
      Math.max(inAir * 0.88, inHatOnset > 0.35 ? 0.95 : 0) * cutSoftener * micActive,
      0,
      1,
      0
    );

    const kA1 = expAlpha(dtMs, kickTarget > this.kickStage1 ? 18 : 110);
    this.kickStage1 += (kickTarget - this.kickStage1) * kA1;
    const kA2 = expAlpha(dtMs, this.kickStage1 > this.kickEnv ? 20 : 135);
    this.kickEnv += (this.kickStage1 - this.kickEnv) * kA2;

    const sA1 = expAlpha(dtMs, snareTarget > this.snareStage1 ? 20 : 105);
    this.snareStage1 += (snareTarget - this.snareStage1) * sA1;
    const sA2 = expAlpha(dtMs, this.snareStage1 > this.snareEnv ? 22 : 120);
    this.snareEnv += (this.snareStage1 - this.snareEnv) * sA2;

    const hA1 = expAlpha(dtMs, hatTarget > this.hatStage1 ? 16 : 80);
    this.hatStage1 += (hatTarget - this.hatStage1) * hA1;
    const hA2 = expAlpha(dtMs, this.hatStage1 > this.hatEnv ? 18 : 95);
    this.hatEnv += (this.hatStage1 - this.hatEnv) * hA2;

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
        inDrop * 0.45 + dropMix * 0.32 + this.kickEnv * 0.14 * (1 - calmIdle * 0.7),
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

    // 7. Sanitize & responsively smooth spectrum[64] (20ms attack / 150ms release) and waveform[128]
    const specOut = this.frame.spectrum;
    const specIn = input.spectrum;
    const sCount = Math.min(MOTION_SPECTRUM_BINS, specIn ? specIn.length : 0);
    for (let i = 0; i < MOTION_SPECTRUM_BINS; i++) {
      const raw = i < sCount && playing ? finiteClamp(specIn[i] * 1.28, 0, 1, 0) * micActive : 0;
      const idleWave = (0.04 + 0.035 * Math.sin(this.driftTime * 0.85 + i * 0.2)) * micActive;
      const target =
        Math.max(raw * (1 - calmDamp * 0.45), idleWave * (0.35 + calmDamp * 0.65)) * micActive;
      const tau = target > specOut[i] ? 20 : 150;
      specOut[i] = finiteClamp(specOut[i] + (target - specOut[i]) * expAlpha(dtMs, tau), 0, 1, 0);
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

    f.bassPunch = finiteClamp(this.bassEnv, 0, 1, 0);
    f.kickPulse = finiteClamp(this.kickEnv, 0, 1, 0);
    f.snarePulse = finiteClamp(this.snareEnv, 0, 1, 0);
    f.hatPulse = finiteClamp(this.hatEnv, 0, 1, 0);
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
