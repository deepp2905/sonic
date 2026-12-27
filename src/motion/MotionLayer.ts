/**
 * Shared Authoritative Motion Layer (Calm Liquid Reference — Study 05 feel)
 *
 * Single source of truth between Audio/DSP and ALL 5 visual studies.
 * Studies must NEVER read raw audio values directly.
 *
 * Guarantees:
 * - Calm, always-moving, never sharp, never static (Study 05 reference).
 * - `kickPulse`, `bassPunch`, `snarePulse` and `hatPulse` ride the live loudness of their band, so
 *   every hit keeps its own size. A detected drum only adds a small accent on top.
 * - The predicted beat never moves anything by itself: it sets slow things such as travel speed.
 * - `hitPulse` is a clean one-shot per detected kick, for launching discrete events.
 * - `driftTime` surges as the bass rises and eases back, averaging its normal pace.
 * - Energy, color, camera, scene & structure weights: velocity-preserving damped springs
 *   that can be interrupted at any frame without jumping or losing momentum.
 * - Always-advancing `driftTime` and `idleBreath` for slow alive drift during silence.
 * - Every input and every output is finite-checked (rejects NaN & Infinity) and clamped.
 * - Frame-rate independent with delta-time strictly capped at MAX_DT_SEC = 0.05s.
 * - Zero per-frame allocations (mutates pre-allocated buffers in place).
 */

import type { SignalSourceType } from '../audio/SignalAnalyzer';
import type { MusicalState } from '../audio/SongStructure';
import type { GenrePreset } from '../audio/TechnoSynth';
import { DampedSpring, expAlpha, finiteClamp, wrapPhase01 } from './SpringPrimitives';

export const MAX_DT_SEC = 0.05;
export const MAX_DT_MS = MAX_DT_SEC * 1000;
export const MOTION_SPECTRUM_BINS = 64;
export const MOTION_WAVEFORM_SAMPLES = 128;

export interface MotionLayerInput {
  /** 0..1 strength of every drum hit (default 1) */
  hitGain?: number;
  /** Genre feel to move with (neutral when omitted) */
  genre?: GenrePreset;
  rawSub: number;
  rawKick: number;
  rawMid: number;
  rawAir: number;
  /** 0..1 loudness of each band right now, from `LiveLevels` */
  liveBass: number;
  liveMid: number;
  liveAir: number;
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
/** Every pulse is mostly live loudness; a detected drum adds the rest as an accent. */
const LIVE_SHARE = 0.85;
const HIT_SHARE = 0.25;
/** Above 1 keeps quiet parts low so loud ones stand out */
const LIVE_CONTRAST = 1.2;
/** `bassPunch` falls more slowly than `kickPulse`, giving big shapes some weight */
const BASS_FALL_MS = 85;
/** `push` compares the bass with its own average over about two seconds */
const PUSH_AVERAGE_MS = 2000;
/** How quickly `beatSwing` crosses over once a kick is heard */
const SWING_MS = 80;

/** How a genre changes the shared motion; the variants add their own shapes on top. */
interface GenreFeel {
  /** Rise of each hit in ms; higher is rounder */
  attackMs: number;
  /** Length and size of each hit */
  decay: number;
  size: number;
  /** Speed of the slow drift, and how much it stops and goes with the kick */
  pace: number;
  surge: number;
}

/** House rolls, techno locks to the grid, rave rushes. */
const GENRE_FEELS: Record<GenrePreset, GenreFeel> = {
  house: { attackMs: 26, decay: 1.2, size: 0.95, pace: 0.9, surge: 0.5 },
  techno: { attackMs: 20, decay: 0.85, size: 0.92, pace: 1, surge: 0.9 },
  rave: { attackMs: 20, decay: 0.95, size: 0.94, pace: 1.18, surge: 0.75 },
};
/** A genre change blends in over about two seconds instead of snapping. */
const GENRE_BLEND_MS = 800;
const BEAT_LOCK_MS = 400;

export interface MotionFrame {
  // Timing (strictly capped)
  dtSec: number;
  dtMs: number;
  elapsedSec: number;
  /** Continuously advancing drift clock (keeps slow alive motion in silence) */
  driftTime: number;
  /** Slow sinusoidal idle breathing scalar (0..1) */
  idleBreath: number;

  // Live percussion (quick rise, smooth fall)
  bassPunch: number;
  kickPulse: number;
  snarePulse: number;
  hatPulse: number;
  /** Rate-limited kick flash, safe for lighting large areas */
  flashPulse: number;
  /** 0..1 how kick-driven the music is right now; 0 when there is no kick to follow */
  kickPresence: number;
  /** 0..1 clean one-shot per detected kick, always the same shape; for launching events */
  hitPulse: number;
  /** Softer, longer companion to `kickPulse` */
  beatPulse: number;
  /** About -0.5..1 live bass above or below its own average; averages 0, so it can drive speed */
  push: number;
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

  // Smooth genre blend weights (0..1, summing to 1)
  houseMix: number;
  technoMix: number;
  raveMix: number;
  /** -1..1 smooth swing that crosses to the other side on every kick heard; 0 without one */
  beatSwing: number;
  /** 0..1 steady version of `kickPresence`: eases on and off instead of refreshing on each kick */
  beatLock: number;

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

function liveLevel(level: number, playing: boolean): number {
  return playing ? Math.pow(finiteClamp(level, 0, 1, 0), LIVE_CONTRAST) : 0;
}

/** One-shot envelope: swells to a rounded peak when triggered, then decays to zero. */
class HitEnvelope {
  public value = 0;
  private source = 0;
  private msSinceHit = 1000;
  private averageGapMs = HIT_FULL_GAP_MS;
  /** Restores the height lost to rounding, so a full hit still peaks at 1 */
  private makeup = 1;
  private attackMs: number;
  private decayMs: number;
  private feelSize = 1;

  constructor(
    private readonly baseAttackMs: number,
    private readonly baseDecayMs: number,
    /** Peak of a hit with plenty of room around it */
    private readonly size = 1
  ) {
    this.attackMs = baseAttackMs;
    this.decayMs = baseDecayMs;
    this.updateMakeup();
  }

  /** Adjusts attack, length and size without disturbing a hit in progress */
  public shape(attackScale: number, decayScale: number, size: number): void {
    this.attackMs = this.baseAttackMs * attackScale;
    this.decayMs = this.baseDecayMs * decayScale;
    this.feelSize = size;
    this.updateMakeup();
  }

  private updateMakeup(): void {
    const { attackMs, decayMs } = this;
    const peakMs = ((attackMs * decayMs) / (decayMs - attackMs)) * Math.log(decayMs / attackMs);
    this.makeup = Math.exp(peakMs / decayMs);
  }

  public trigger(peak: number): void {
    this.averageGapMs += (this.msSinceHit - this.averageGapMs) * 0.4;
    const room = Math.min(this.msSinceHit, this.averageGapMs);
    this.msSinceHit = 0;
    const spread = finiteClamp((room - HIT_CROWDED_GAP_MS) / (HIT_FULL_GAP_MS - HIT_CROWDED_GAP_MS), 0, 1, 1);
    const size = this.size * this.feelSize * (HIT_CROWDED_SIZE + (1 - HIT_CROWDED_SIZE) * spread);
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
  private bassEnv = 0;
  private pushAverage = 0.3;
  private readonly snareHit = new HitEnvelope(HIT_ATTACK_MS, SNARE_HIT_DECAY_MS, SNARE_HIT_SIZE);
  private readonly hatHit = new HitEnvelope(HIT_ATTACK_MS, HAT_HIT_DECAY_MS, HAT_HIT_SIZE);
  private readonly flashHit = new HitEnvelope(HIT_ATTACK_MS, FLASH_HIT_DECAY_MS);
  private msSinceFlash = 1000;
  private kickPresence = 0;
  private beatEnv = 0;
  private houseMix = 0;
  private technoMix = 0;
  private raveMix = 0;
  private pace = 1;
  private surgeDepth = 1;
  private swingSide = 1;
  private beatSwing = 0;
  private beatLock = 0;

  // Interruptible velocity-preserving springs tuned for lively response
  private readonly energySpring = new DampedSpring(0.32, 24, 9.2, 0, 1);
  private readonly subSpring = new DampedSpring(0.28, 100, 18, 0, 1);
  private readonly midSpring = new DampedSpring(0.22, 160, 23, 0, 1);
  private readonly airSpring = new DampedSpring(0.18, 220, 27, 0, 1);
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
    hitPulse: 0,
    beatPulse: 0,
    push: 0,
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
    houseMix: 0,
    technoMix: 0,
    raveMix: 0,
    beatSwing: 0,
    beatLock: 0,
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

  /** Eases toward the chosen genre and reshapes the shared hits and drift to match */
  private blendGenre(dtMs: number, genre: GenrePreset | undefined): void {
    const house = genre === 'house' ? 1 : 0;
    const techno = genre === 'techno' ? 1 : 0;
    const rave = genre === 'rave' ? 1 : 0;
    const gap =
      Math.abs(house - this.houseMix) + Math.abs(techno - this.technoMix) + Math.abs(rave - this.raveMix);
    if (gap === 0) return;
    const a = gap < 0.004 ? 1 : expAlpha(dtMs, GENRE_BLEND_MS);
    this.houseMix += (house - this.houseMix) * a;
    this.technoMix += (techno - this.technoMix) * a;
    this.raveMix += (rave - this.raveMix) * a;

    const attackMs = this.mixFeel('attackMs', HIT_ATTACK_MS);
    const decay = this.mixFeel('decay', 1);
    const size = this.mixFeel('size', 1);
    this.pace = this.mixFeel('pace', 1);
    this.surgeDepth = this.mixFeel('surge', 1);
    const attack = attackMs / HIT_ATTACK_MS;
    this.kickHit.shape(attack, decay, size);
    this.bassHit.shape(attack, decay, size);
    this.snareHit.shape(attack, decay, size);
    this.hatHit.shape(attack, decay, size);
  }

  private mixFeel(key: keyof GenreFeel, neutral: number): number {
    const rest = 1 - this.houseMix - this.technoMix - this.raveMix;
    return (
      neutral * rest +
      GENRE_FEELS.house[key] * this.houseMix +
      GENRE_FEELS.techno[key] * this.technoMix +
      GENRE_FEELS.rave[key] * this.raveMix
    );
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

    this.blendGenre(dtMs, input.genre);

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
    if (inKickOnset > 0.35) {
      this.kickPresence = 1;
      this.swingSide = -this.swingSide;
    }
    const surge = Math.max(0.3, 1 + this.surgeDepth * this.frame.push * 1.5);
    this.driftTime += dtSec * driftSpeed * surge * this.pace;
    const idleBreath = 0.5 + 0.5 * Math.sin(this.driftTime * 0.92);

    // 3. Swing from side to side, one side per kick
    const lockTarget = this.kickPresence > 0.3 ? micActive : 0;
    this.beatLock += (lockTarget - this.beatLock) * expAlpha(dtMs, BEAT_LOCK_MS);
    this.beatSwing += (this.swingSide * this.beatLock - this.beatSwing) * expAlpha(dtMs, SWING_MS);

    const hitLevel = cutSoftener * finiteClamp(input.hitGain ?? 1, 0, 1, 1);

    // 4. Live loudness first, with an accent for each detected drum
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
    const liveGain = LIVE_SHARE * hitLevel * this.mixFeel('size', 1);
    const liveBass = liveLevel(input.liveBass, playing) * micActive * liveGain;
    const snarePulse = Math.min(1, liveLevel(input.liveMid, playing) * micActive * liveGain * SNARE_HIT_SIZE + this.snareHit.step(dtMs) * HIT_SHARE);
    const hatPulse = Math.min(1, liveLevel(input.liveAir, playing) * micActive * liveGain * HAT_HIT_SIZE + this.hatHit.step(dtMs) * HIT_SHARE);
    // The accent grows with the sound, so a quiet drum stays small
    const accent = HIT_SHARE * (0.4 + 0.6 * liveBass);
    const kickPulse = Math.min(1, liveBass + this.kickHit.step(dtMs) * accent);

    // The same bass with a slower fall, for big shapes
    this.bassEnv = Math.max(liveBass, this.bassEnv + (liveBass - this.bassEnv) * expAlpha(dtMs, BASS_FALL_MS));
    const bassPunch = Math.min(1, this.bassEnv + this.bassHit.step(dtMs) * accent);

    this.pushAverage += (kickPulse - this.pushAverage) * expAlpha(dtMs, PUSH_AVERAGE_MS);
    const push = kickPulse - this.pushAverage;
    this.beatEnv += (kickPulse - this.beatEnv) * expAlpha(dtMs, kickPulse > this.beatEnv ? 25 : 200);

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
    f.hitPulse = finiteClamp(this.kickHit.value, 0, 1, 0);
    f.beatPulse = finiteClamp(this.beatEnv, 0, 1, 0);
    f.push = finiteClamp(push, -0.5, 1, 0);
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

    f.houseMix = this.houseMix;
    f.technoMix = this.technoMix;
    f.raveMix = this.raveMix;
    f.beatSwing = finiteClamp(this.beatSwing, -1, 1, 0);
    f.beatLock = finiteClamp(this.beatLock, 0, 1, 0);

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
