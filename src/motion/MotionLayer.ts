/**
 * Shared Authoritative Motion Layer
 *
 * Single source of truth between Audio/DSP and ALL 5 visual studies.
 * Studies must NEVER read raw audio values directly.
 *
 * Guarantees:
 * - Fast percussion (kick, snare, hat): 1–2 frame attack, smooth exponential release.
 * - Energy, color, camera, scene & structure weights: velocity-preserving damped springs
 *   that can be interrupted at any frame without jumping or losing momentum.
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

  // Fast percussion (1–2 frame attack, smooth release)
  kickPulse: number;
  snarePulse: number;
  hatPulse: number;
  beatPulse: number;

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
  // Fast percussion targets/states (exponential 1–2 frame attack)
  private kickEnv = 0;
  private snareEnv = 0;
  private hatEnv = 0;
  private beatEnv = 0;
  private prevBeatPhase = 0;

  // Slow interruptible velocity-preserving springs
  // Note: tuned slightly overdamped/critically damped for fluid club-grade elegance
  private readonly energySpring = new DampedSpring(0.32, 16, 8.2, 0, 1);
  private readonly subSpring = new DampedSpring(0.28, 34, 11.2, 0, 1);
  private readonly midSpring = new DampedSpring(0.22, 42, 12.2, 0, 1);
  private readonly airSpring = new DampedSpring(0.18, 64, 15.0, 0, 1);
  private readonly colorSpring = new DampedSpring(0.15, 10, 6.4, 0, 1);
  private readonly camZoomSpring = new DampedSpring(0.0, 14, 7.6, 0, 1);
  private readonly camSwaySpring = new DampedSpring(0.0, 9, 6.0, -1, 1);
  private readonly tensionSpring = new DampedSpring(0.0, 18, 8.5, 0, 1);
  private readonly breakSpring = new DampedSpring(0.0, 12, 7.2, 0, 1);
  private readonly buildSpring = new DampedSpring(0.0, 15, 7.8, 0, 1);
  private readonly dropSpring = new DampedSpring(0.0, 26, 9.8, 0, 1);
  private readonly idleSpring = new DampedSpring(0.0, 8, 5.8, 0, 1);
  private readonly lumSpring = new DampedSpring(0.0, 38, 12.0, 0, 1);

  private elapsedSec = 0;
  private lastInputDrop = 0;
  private stallFrames = 0;
  private sourceCrossfadeTimer = 0;
  private prevEnergyOut = 0.32;
  private prevLumOut = 0;
  private prevColorOut = 0.15;

  public readonly frame: MotionFrame = {
    dtSec: 1 / 60,
    dtMs: 16.67,
    elapsedSec: 0,
    kickPulse: 0,
    snarePulse: 0,
    hatPulse: 0,
    beatPulse: 0,
    energy: 0.32,
    subWeight: 0.28,
    midBody: 0.22,
    airShimmer: 0.18,
    colorShift: 0.15,
    cameraZoom: 0,
    cameraSway: 0,
    sceneTension: 0,
    luminanceBoost: 0,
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
    this.sourceCrossfadeTimer = 0.28;
  }

  /**
   * Called on hard track cut — softens transient bursts briefly while
   * keeping springs smoothly coasting from their current value & velocity.
   */
  public notifyTrackCut(): void {
    this.sourceCrossfadeTimer = 0.24;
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
    const inSub = playing ? finiteClamp(input.rawSub, 0, 1, 0) : 0;
    const inKick = playing ? finiteClamp(input.rawKick, 0, 1, 0) : 0;
    const inMid = playing ? finiteClamp(input.rawMid, 0, 1, 0) : 0;
    const inAir = playing ? finiteClamp(input.rawAir, 0, 1, 0) : 0;
    const inEnergy = playing ? finiteClamp(input.rawEnergy, 0, 1, 0) : 0.06;
    const inKickOnset = playing ? finiteClamp(input.kickOnset, 0, 1, 0) : 0;
    const inSnareOnset = playing ? finiteClamp(input.snareOnset, 0, 1, 0) : 0;
    const inHatOnset = playing ? finiteClamp(input.hatOnset, 0, 1, 0) : 0;
    const inBeatPhase = wrapPhase01(input.beatPhase);
    const inBpm = finiteClamp(input.bpm, 90, 165, 125);
    const inNextBeatMs = finiteClamp(input.nextBeatMs, 0, 2000, 480);
    const inConf = playing ? finiteClamp(input.beatConfidence, 0, 1, 0) : 0;
    const inStructConf = playing ? finiteClamp(input.structureConfidence, 0, 1, 0) : 0;
    const inTension = playing ? finiteClamp(input.tension, 0, 1, 0) : 0;
    const inDrop = playing ? finiteClamp(input.dropTrigger, 0, 1, 0) : 0;

    // Soft crossfade envelope after source switch or hard cut (never snaps or blanks)
    let cutSoftener = 1.0;
    if (this.sourceCrossfadeTimer > 0) {
      this.sourceCrossfadeTimer = Math.max(0, this.sourceCrossfadeTimer - dtSec);
      const u = 1 - this.sourceCrossfadeTimer / 0.28;
      cutSoftener = 0.38 + 0.62 * finiteClamp(u, 0, 1, 1);
    }

    // 3. Fast percussion: 1–2 frame attack (tau 6–10ms), smooth release
    //    Reaches ~90%+ within 2 frames at 60fps (~33ms) while remaining frame-rate independent.
    const kickTarget = Math.max(inKick, inKickOnset > 0.5 ? 1.0 : 0) * cutSoftener;
    const snareTarget = Math.max(inMid * 0.45, inSnareOnset > 0.5 ? 1.0 : 0) * cutSoftener;
    const hatTarget = Math.max(inAir * 0.55, inHatOnset > 0.5 ? 1.0 : 0) * cutSoftener;

    const kTau = kickTarget > this.kickEnv ? 7.5 : 135;
    const sTau = snareTarget > this.snareEnv ? 8.5 : 115;
    const hTau = hatTarget > this.hatEnv ? 6.5 : 75;

    this.kickEnv += (kickTarget - this.kickEnv) * expAlpha(dtMs, kTau);
    this.snareEnv += (snareTarget - this.snareEnv) * expAlpha(dtMs, sTau);
    this.hatEnv += (hatTarget - this.hatEnv) * expAlpha(dtMs, hTau);

    // Predicted beat crossing pulse (keeps visual pulse locked smoothly through short gaps)
    const phaseWrapped = inBeatPhase < this.prevBeatPhase && this.prevBeatPhase - inBeatPhase > 0.5;
    this.prevBeatPhase = inBeatPhase;
    const predictedTarget =
      playing && !isSilence && inConf > 0.35 && phaseWrapped ? Math.max(0.65, inConf) : 0;
    const beatTarget = Math.max(this.kickEnv, predictedTarget);
    const bTau = beatTarget > this.beatEnv ? 7.0 : 145;
    this.beatEnv += (beatTarget - this.beatEnv) * expAlpha(dtMs, bTau);

    // 4. Calm idle target when paused, silent, or beat confidence is low/ambiguous
    const lowConfFactor =
      !playing || isSilence
        ? 1.0
        : input.ambiguousTempo
          ? 0.85
          : inConf < 0.38
            ? finiteClamp((0.38 - inConf) / 0.38, 0, 1, 0)
            : 0;
    const idleBreath = 0.5 + 0.5 * Math.sin(this.elapsedSec * 0.85);
    const calmIdle = this.idleSpring.step(lowConfFactor, dtSec);

    // 5. Slow interruptible velocity-preserving springs
    const isBreak = playing && input.musicalState === 'breakdown' ? 1 : 0;
    const isBuild = playing && input.musicalState === 'build' ? 1 : 0;
    const isDrop = playing && input.musicalState === 'drop' ? 1 : 0;

    // Subtle velocity impulse on fresh confirmed drop (never teleports!)
    if (inDrop > 0.65 && this.lastInputDrop <= 0.65) {
      this.camZoomSpring.impulse(1.8);
      this.energySpring.impulse(1.2);
      this.lumSpring.impulse(2.2);
    }
    this.lastInputDrop = inDrop;

    const idleEnergyFloor = 0.14 + idleBreath * 0.08;
    const targetEnergy = inEnergy * (1 - calmIdle * 0.45) + idleEnergyFloor * (calmIdle * 0.45);
    const targetSub = inSub * (1 - calmIdle * 0.35) + (0.08 + idleBreath * 0.06) * calmIdle;
    const targetMid = inMid * (1 - calmIdle * 0.3) + (0.06 + idleBreath * 0.05) * calmIdle;
    const targetAir = inAir * (1 - calmIdle * 0.25) + 0.04 * calmIdle;

    const breakMix = this.breakSpring.step(isBreak, dtSec);
    const buildMix = this.buildSpring.step(isBuild, dtSec);
    const dropMix = this.dropSpring.step(isDrop, dtSec);
    const sceneTension = this.tensionSpring.step(Math.max(inTension, buildMix * 0.7), dtSec);

    const energy = this.energySpring.step(targetEnergy, dtSec);
    const subWeight = this.subSpring.step(targetSub, dtSec);
    const midBody = this.midSpring.step(targetMid, dtSec);
    const airShimmer = this.airSpring.step(targetAir, dtSec);

    const targetColor = finiteClamp(energy * 0.55 + sceneTension * 0.25 + dropMix * 0.35 - breakMix * 0.2, 0, 1, 0);
    const targetZoom = finiteClamp(energy * 0.35 + dropMix * 0.45 + sceneTension * 0.2 - breakMix * 0.15, 0, 1, 0);
    const targetSway = Math.sin(this.elapsedSec * (0.42 + energy * 0.25)) * (0.28 + 0.42 * (1 - calmIdle * 0.5));
    const targetLum = finiteClamp(inDrop * 0.7 + dropMix * 0.28 + this.kickEnv * 0.18 * (1 - calmIdle * 0.7), 0, 1, 0);

    const colorShift = this.colorSpring.step(targetColor, dtSec);
    const cameraZoom = this.camZoomSpring.step(targetZoom, dtSec);
    const cameraSway = this.camSwaySpring.step(targetSway, dtSec);
    const luminanceBoost = this.lumSpring.step(targetLum, dtSec);

    // Slew-rate guards against sudden loudness spikes / extreme transients
    const maxEnergyStep = 1.9 * dtSec;
    const maxColorStep = 1.4 * dtSec;
    const maxLumStep = 3.6 * dtSec;
    const safeEnergy = slewClamp(this.prevEnergyOut, energy, maxEnergyStep);
    const safeColor = slewClamp(this.prevColorOut, colorShift, maxColorStep);
    const safeLum = slewClamp(this.prevLumOut, luminanceBoost * cutSoftener, maxLumStep);
    this.prevEnergyOut = safeEnergy;
    this.prevColorOut = safeColor;
    this.prevLumOut = safeLum;

    // 6. Sanitize & frame-rate-independently smooth spectrum[64] and waveform[128]
    const specOut = this.frame.spectrum;
    const specIn = input.spectrum;
    const sCount = Math.min(MOTION_SPECTRUM_BINS, specIn ? specIn.length : 0);
    for (let i = 0; i < MOTION_SPECTRUM_BINS; i++) {
      const raw = i < sCount && playing ? finiteClamp(specIn[i], 0, 1, 0) : 0;
      const idleWave = 0.03 + 0.03 * Math.sin(this.elapsedSec * 0.9 + i * 0.22);
      const target = Math.max(raw, idleWave * calmIdle);
      const tau = target > specOut[i] ? 16 : 115;
      specOut[i] = finiteClamp(specOut[i] + (target - specOut[i]) * expAlpha(dtMs, tau), 0, 1, 0);
    }

    const waveOut = this.frame.waveform;
    const waveIn = input.waveform;
    const wCount = Math.min(MOTION_WAVEFORM_SAMPLES, waveIn ? waveIn.length : 0);
    const wAlpha = expAlpha(dtMs, 14);
    for (let i = 0; i < MOTION_WAVEFORM_SAMPLES; i++) {
      const raw = i < wCount && playing ? finiteClamp(waveIn[i], -1, 1, 0) : 0;
      const idleW = Math.sin(this.elapsedSec * 1.4 + i * 0.12) * 0.06 * calmIdle;
      const target = raw * (1 - calmIdle * 0.35) + idleW;
      waveOut[i] = finiteClamp(waveOut[i] + (target - waveOut[i]) * wAlpha, -1, 1, 0);
    }

    // 7. Write final strictly-clamped, NaN-free output frame
    const f = this.frame;
    f.dtSec = dtSec;
    f.dtMs = dtMs;
    f.elapsedSec = this.elapsedSec;

    f.kickPulse = finiteClamp(this.kickEnv, 0, 1, 0);
    f.snarePulse = finiteClamp(this.snareEnv, 0, 1, 0);
    f.hatPulse = finiteClamp(this.hatEnv, 0, 1, 0);
    f.beatPulse = finiteClamp(this.beatEnv, 0, 1, 0);

    f.energy = finiteClamp(safeEnergy, 0, 1, 0);
    f.subWeight = finiteClamp(subWeight, 0, 1, 0);
    f.midBody = finiteClamp(midBody, 0, 1, 0);
    f.airShimmer = finiteClamp(airShimmer, 0, 1, 0);
    f.colorShift = finiteClamp(safeColor, 0, 1, 0);
    f.cameraZoom = finiteClamp(cameraZoom, 0, 1, 0);
    f.cameraSway = finiteClamp(cameraSway, -1, 1, 0);
    f.sceneTension = finiteClamp(sceneTension, 0, 1, 0);
    f.luminanceBoost = finiteClamp(safeLum, 0, 1, 0);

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
