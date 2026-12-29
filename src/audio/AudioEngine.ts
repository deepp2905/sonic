import { DEMO_TRACKS, DemoPlayer, clampBpm, type GenrePreset } from './DemoPlayer';
import { SignalAnalyzer } from './SignalAnalyzer';
import { BeatClock } from './BeatClock';
import { SongStructure, type MusicalState } from './SongStructure';
import { GenreDetector } from './GenreDetector';
import { LiveLevels } from './LiveLevels';
import { MotionLayer, type MotionFrame, type MotionLayerInput } from '../motion/MotionLayer';

export type { GenrePreset, MusicalState, MotionFrame };
export type AudioSourceType = 'demo' | 'device' | 'mic';

export interface AudioTuning {
  bpm: number;
  sensitivity: number;
  attackMs: number;
  releaseMs: number;
  /** Visual/audio alignment latency compensation in ms (-120..+120) */
  latencyOffsetMs: number;
}

export interface GenrePresetConfig {
  id: GenrePreset;
  label: string;
  caption: string;
  tuning: AudioTuning;
}

export const GENRE_PRESETS: Record<GenrePreset, GenrePresetConfig> = {
  house: {
    id: 'house',
    label: 'HOUSE',
    caption: 'Funky House',
    tuning: {
      bpm: DEMO_TRACKS.house.bpm,
      sensitivity: 1.15,
      attackMs: 20,
      releaseMs: 260,
      latencyOffsetMs: 0,
    },
  },
  techno: {
    id: 'techno',
    label: 'TECHNO',
    caption: 'Robotic City',
    tuning: {
      bpm: DEMO_TRACKS.techno.bpm,
      sensitivity: 1.3,
      attackMs: 10,
      releaseMs: 140,
      latencyOffsetMs: 0,
    },
  },
  rave: {
    id: 'rave',
    label: 'RAVE',
    caption: 'Sky Trance',
    tuning: {
      bpm: DEMO_TRACKS.rave.bpm,
      sensitivity: 1.45,
      attackMs: 12,
      releaseMs: 210,
      latencyOffsetMs: 0,
    },
  },
};

const LAST_PRESET_KEY = 'sonic:last-preset';

/** Any preset but the one the last page load opened on, so reloading always changes the track */
function randomPreset(): GenrePreset {
  const ids = Object.keys(GENRE_PRESETS) as GenrePreset[];
  // Storage can be blocked, for example in private windows. Then any preset will do.
  let last: string | null = null;
  try {
    last = localStorage.getItem(LAST_PRESET_KEY);
  } catch {}
  const choices = ids.filter((id) => id !== last);
  const pick = choices[Math.floor(Math.random() * choices.length)];
  try {
    localStorage.setItem(LAST_PRESET_KEY, pick);
  } catch {}
  return pick;
}

/** Picked once per page load, because React may build the engine twice in development */
const OPENING_PRESET = randomPreset();

interface SystemDisplayMediaOptions extends DisplayMediaStreamOptions {
  systemAudio?: 'include' | 'exclude';
}

export interface AudioFrame {
  /** 20–85 Hz slow weight & spatial pressure */
  sub: number;
  /** 45–190 Hz rhythmic kick and bass energy (overlaps sub) */
  kick: number;
  /** 190–2600 Hz chord stabs / acid resonance */
  mid: number;
  /** 2.6–15.5 kHz hi-hat crispness & shimmer */
  air: number;
  /** Discrete kick transient pulse (0..1) with refractory gate */
  onset: number;
  /** Slow ~4-bar rolling macro energy envelope */
  energy: number;
  /** 0..1 sawtooth phase locked to BPM (latency compensated) */
  beatPhase: number;
  bpm: number;
  /** Predicted ms until next beat crossing */
  nextBeatMs: number;
  /** 0..1 BeatClock confidence */
  beatConfidence: number;
  /** True when holding tempo through a breakdown */
  holdingTempo: boolean;
  /** True when overlapping / clashing beats lower lock confidence */
  ambiguousTempo: boolean;
  /** Discrete snare onset pulse (0..1) */
  snareOnset: number;
  /** Discrete hi-hat onset pulse (0..1) */
  hatOnset: number;
  /** Pre-AGC song structure state */
  musicalState: MusicalState;
  /** 0..1 structure classifier confidence */
  structureConfidence: number;
  /** 0..1 rising build tension */
  tension: number;
  /** Fast 0..1 impulse when a confirmed drop hits */
  dropTrigger: number;
  playing: boolean;
  source: AudioSourceType;
  /** 64 logarithmically spaced normalized spectrum bins (0..1) */
  spectrum: Float32Array;
  /** 128 normalized time-domain waveform samples (-1..1) */
  waveform: Float32Array;
  timestamp: number;
}

export interface AudioEngineState {
  source: AudioSourceType;
  /** Whether visual/audio engine is actively running */
  playing: boolean;
  /** In 'demo' mode: false = silent-safe deterministic pulse, true = the genre's track plays aloud */
  demoAudible: boolean;
  /** Genre feel in use: the user's pick, or what AUTO last heard */
  preset: GenrePreset;
  /** True when the feel follows the music on live input */
  autoGenre: boolean;
  tuning: AudioTuning;
  /** Live BeatClock estimated BPM */
  detectedBpm: number;
  /** 0..1 BeatClock tempo/phase confidence */
  beatConfidence: number;
  /** True while holding tempo through a breakdown */
  holdingTempo: boolean;
  /** True while ambiguous / overlapping rhythms are detected */
  ambiguousTempo: boolean;
  /** Pre-AGC song structure classification */
  musicalState: MusicalState;
  /** 0..1 structure confidence */
  structureConfidence: number;
  error: string | null;
  /** True while the browser is waiting for the user to allow the microphone */
  awaitingMic: boolean;
  /** True once the mic has run for a few seconds without picking up any music */
  micHearsNothing: boolean;
}

type MotionListener = (frame: Readonly<MotionFrame>) => void;
type StateListener = (state: Readonly<AudioEngineState>) => void;

/** How long Gain looks back to find the level it swings around */
const GAIN_AVERAGE_MS = 900;
/** A new track must jump this much more than the drums already do, or every kick would count as one */
const CUT_OVER_USUAL = 1.35;
const USUAL_NOVELTY_MS = 8000;
const SPECTRUM_BINS = 64;
const WAVEFORM_SAMPLES = 128;

function describeMicError(err: unknown): string {
  const name = err instanceof Error ? err.name : '';
  if (name === 'NotAllowedError') {
    return 'Mic blocked. Allow it in site settings, then press MIC.';
  }
  if (name === 'NotFoundError') return 'No mic found. Connect one, then press MIC.';
  if (name === 'NotReadableError') {
    return 'Mic unavailable. Another app may be using it.';
  }
  return 'Could not start the mic. Press MIC to try again.';
}

/** The mic gets this long to pick up music before the hint appears */
const MIC_HINT_AFTER_MS = 3000;
/** Sound needed before the mic counts as hearing music */
const MIC_HEARD_MS = 1000;

/** Mic auto-gain: raises quiet room music to a usable level without amplifying a silent room. */
const MIC_BASE_GAIN = 2.4;
const MIC_MAX_GAIN = 32;
const MIC_TARGET_RMS = 0.14;
const MIC_NOISE_RMS = 0.001;

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  /** Dedicated 1024-sample window analyser for low-latency kick transient detection */
  private kickAnalyser: AnalyserNode | null = null;
  /** Shorter window for the visible spectrum, so it moves with the sound instead of trailing it */
  private spectrumAnalyser: AnalyserNode | null = null;
  private demoPlayer: DemoPlayer | null = null;
  private demoDest: GainNode | null = null;

  // Live capture stream (used by 'device' and 'mic')
  private captureStream: MediaStream | null = null;
  private captureSourceNode: MediaStreamAudioSourceNode | null = null;
  private micGainNode: GainNode | null = null;

  // Analyser scratch buffers (allocated once)
  private freqBins: Uint8Array<ArrayBuffer> | null = null;
  private timeBins: Uint8Array<ArrayBuffer> | null = null;
  private spectrumBins: Uint8Array<ArrayBuffer> | null = null;
  private kickWindow: Float32Array<ArrayBuffer> | null = null;

  private preset: GenrePreset = OPENING_PRESET;

  // Pure-TS DSP & Motion modules (zero DOM/Web Audio globals)
  private readonly signalAnalyzer = new SignalAnalyzer();
  private readonly liveLevels = new LiveLevels();
  private readonly beatClock = new BeatClock(GENRE_PRESETS[this.preset].tuning.bpm);
  private readonly songStructure = new SongStructure();
  private readonly genreDetector = new GenreDetector();
  private readonly motionLayer = new MotionLayer();
  private readonly motionInput: MotionLayerInput;

  // State & tuning (Default: DEMO, already playing as a silent pulse)
  private source: AudioSourceType = 'demo';
  private playing = true;
  private demoAudible = false;
  private autoGenre = true;
  private readonly bandAverages = new Float32Array(4);
  private readonly spectrumAverages = new Float32Array(SPECTRUM_BINS);
  private error: string | null = null;
  private awaitingMic = false;
  private micHearsNothing = false;
  /** False from the moment the mic starts until it has clearly picked something up */
  private micHasHeard = false;
  private micListenMs = 0;
  private micSoundMs = 0;
  /** Bumped on every source change so a late permission answer cannot override a newer choice */
  private sourceRequest = 0;
  private tuning: AudioTuning = { ...GENRE_PRESETS[this.preset].tuning };

  // Smoothing & telemetry state
  private demoStartMs = performance.now();
  private lastTickMs = performance.now();
  private lastStateEmitMs = 0;
  private lastEmittedBpm = 125;
  private lastEmittedHold = false;
  private lastEmittedAmbig = false;
  private lastEmittedConf = 0;
  private lastEmittedStructure: MusicalState = 'groove';
  private lastCutNotifyMs = -10000;
  private avgNovelty = 0.14;
  /** Largest jump the current music makes by itself (its drums), fading over several seconds */
  private usualNovelty = 0;
  private rafId: number | null = null;

  // Adaptive per-band AGC / noise-floor trackers
  private peakSub = 0.35;
  private peakKick = 0.35;
  private peakMid = 0.35;
  private peakAir = 0.35;
  private peakSpec = 0.35;
  private floorSub = 0;
  private floorKick = 0;
  private floorMid = 0;
  private floorAir = 0;
  private micLevel = 0;
  private snarePulse = 0;
  private hatPulse = 0;

  private readonly motionListeners = new Set<MotionListener>();
  private readonly stateListeners = new Set<StateListener>();
  private readonly handleVisibilityChange = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      this.lastTickMs = performance.now();
      this.motionLayer.notifyStall();
    }
  };

  // Pre-allocated mutable frame — zero GC pressure in rAF
  private readonly frame: AudioFrame = {
    sub: 0,
    kick: 0,
    mid: 0,
    air: 0,
    onset: 0,
    energy: 0.34,
    beatPhase: 0,
    bpm: 125,
    nextBeatMs: 480,
    beatConfidence: 0.96,
    holdingTempo: false,
    ambiguousTempo: false,
    snareOnset: 0,
    hatOnset: 0,
    musicalState: 'groove',
    structureConfidence: 0.72,
    tension: 0,
    dropTrigger: 0,
    playing: true,
    source: 'demo',
    spectrum: new Float32Array(SPECTRUM_BINS),
    waveform: new Float32Array(WAVEFORM_SAMPLES),
    timestamp: 0,
  };

  constructor() {
    this.motionInput = {
      rawSub: 0,
      rawKick: 0,
      rawMid: 0,
      rawAir: 0,
      liveBass: 0,
      liveMid: 0,
      liveAir: 0,
      kickOnset: 0,
      snareOnset: 0,
      hatOnset: 0,
      rawEnergy: 0.34,
      beatPhase: 0,
      bpm: 125,
      nextBeatMs: 480,
      beatConfidence: 0.96,
      holdingTempo: false,
      ambiguousTempo: false,
      musicalState: 'groove',
      structureConfidence: 0.72,
      tension: 0,
      dropTrigger: 0,
      isSilence: false,
      playing: true,
      source: 'demo',
      spectrum: this.frame.spectrum,
      waveform: this.frame.waveform,
      timestamp: 0,
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.handleVisibilityChange);
    }
    this.startLoop();
  }

  public getMotionFrame(): Readonly<MotionFrame> {
    return this.motionLayer.frame;
  }

  public getState(): Readonly<AudioEngineState> {
    const bc = this.beatClock.state;
    const ss = this.songStructure.state;
    return {
      source: this.source,
      playing: this.playing,
      demoAudible: this.demoAudible,
      preset: this.preset,
      autoGenre: this.autoGenre,
      tuning: { ...this.tuning },
      detectedBpm: bc.bpm,
      beatConfidence: bc.confidence,
      holdingTempo: bc.holdingTempo,
      ambiguousTempo: bc.ambiguousTempo,
      musicalState: ss.state,
      structureConfidence: ss.confidence,
      error: this.error,
      awaitingMic: this.awaitingMic,
      micHearsNothing: this.micHearsNothing,
    };
  }

  public subscribeMotion(listener: MotionListener): () => void {
    this.motionListeners.add(listener);
    return () => {
      this.motionListeners.delete(listener);
    };
  }

  public subscribeState(listener: StateListener): () => void {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  private emitState(): void {
    const snapshot = this.getState();
    this.stateListeners.forEach((cb) => cb(snapshot));
  }

  private ensureAudioContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      // 20 ms buffers: smaller ones can fall behind real time and drop sound on some PCs
      this.ctx = new AudioCtx({ latencyHint: 'playback' });
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 4096;
      this.analyser.smoothingTimeConstant = 0.14;
      this.analyser.minDecibels = -92;
      this.analyser.maxDecibels = -10;

      // Secondary 1024-sample analyser strictly for low-latency kick transient window
      this.kickAnalyser = this.ctx.createAnalyser();
      this.kickAnalyser.fftSize = 1024;
      this.kickAnalyser.smoothingTimeConstant = 0.0;

      this.spectrumAnalyser = this.ctx.createAnalyser();
      this.spectrumAnalyser.fftSize = 2048;
      this.spectrumAnalyser.smoothingTimeConstant = 0;
      this.spectrumAnalyser.minDecibels = this.analyser.minDecibels;
      this.spectrumAnalyser.maxDecibels = this.analyser.maxDecibels;

      this.spectrumBins = new Uint8Array(new ArrayBuffer(this.spectrumAnalyser.frequencyBinCount));
      this.freqBins = new Uint8Array(new ArrayBuffer(this.analyser.frequencyBinCount));
      this.timeBins = new Uint8Array(new ArrayBuffer(this.analyser.fftSize));
      this.kickWindow = new Float32Array(new ArrayBuffer(this.kickAnalyser.fftSize * 4));
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  /**
   * Live input plays nothing, so it runs on a silent output. Tied to the speakers, a slow sound
   * driver would drop part of what the mic hears. Only the demo needs the real speakers.
   */
  private setSilentOutput(silent: boolean): void {
    const ctx = this.ctx as (AudioContext & { setSinkId?: (id: string | { type: 'none' }) => Promise<void> }) | null;
    // Not supported everywhere; the speakers then stay in use, which is silent for live input anyway
    ctx?.setSinkId?.(silent ? { type: 'none' } : '').catch(() => {});
  }

  private ensureDemoPlayer(): DemoPlayer {
    const ctx = this.ensureAudioContext();
    this.setSilentOutput(false);
    if (!this.demoPlayer && this.analyser) {
      this.demoDest = ctx.createGain();
      this.demoDest.gain.value = 1.0;
      this.demoDest.connect(this.analyser);
      if (this.kickAnalyser) {
        this.demoDest.connect(this.kickAnalyser);
      }
      if (this.spectrumAnalyser) this.demoDest.connect(this.spectrumAnalyser);
      this.demoDest.connect(ctx.destination);
      this.demoPlayer = new DemoPlayer(ctx, this.demoDest, this.tuning.bpm, this.preset, () => {
        this.error = 'Could not load the demo track. Press Space to try again.';
        this.demoAudible = false;
        this.demoStartMs = performance.now();
        this.emitState();
      });
    }
    return this.demoPlayer!;
  }

  private stopCaptureStream(): void {
    if (this.micGainNode) {
      try {
        this.micGainNode.disconnect();
      } catch {
        // Ignore
      }
      this.micGainNode = null;
    }
    if (this.captureSourceNode) {
      try {
        this.captureSourceNode.disconnect();
      } catch {
        // Ignore
      }
      this.captureSourceNode = null;
    }
    if (this.captureStream) {
      this.captureStream.getTracks().forEach((track) => {
        track.onended = null;
        track.stop();
      });
      this.captureStream = null;
    }
  }

  private resetAdaptiveTrackers(): void {
    // Softly keep existing peaks in a safe band rather than snapping hard
    this.peakSub = clamp(this.peakSub, 0.28, 0.85);
    this.peakKick = clamp(this.peakKick, 0.28, 0.85);
    this.peakMid = clamp(this.peakMid, 0.28, 0.85);
    this.peakAir = clamp(this.peakAir, 0.28, 0.85);
    this.peakSpec = clamp(this.peakSpec, 0.28, 0.85);
    this.floorSub *= 0.4;
    this.floorKick *= 0.4;
    this.floorMid *= 0.4;
    this.floorAir *= 0.4;
    this.snarePulse *= 0.5;
    this.hatPulse *= 0.5;
    this.avgNovelty = 0.14;
    this.signalAnalyzer.reset();
    this.beatClock.notifySourceSwitch();
    this.songStructure.notifySourceSwitch();
    this.genreDetector.reset();
    this.motionLayer.notifySourceSwitch();
    this.liveLevels.reset();
  }

  private stopActiveInputs(): void {
    if (this.demoPlayer) {
      this.demoPlayer.stop();
    }
    this.stopCaptureStream();
  }

  private resetMicListening(): void {
    this.micHearsNothing = false;
    this.micHasHeard = false;
    this.micListenMs = 0;
    this.micSoundMs = 0;
  }

  /**
   * Flags a mic that has picked up nothing since it started, until it hears about a second of
   * sound. A cough or a tap on the table is too short to count.
   */
  private trackMicListening(dtMs: number, isSilence: boolean): void {
    if (this.source !== 'mic' || this.micHasHeard) return;
    this.micListenMs += dtMs;
    this.micSoundMs = Math.max(0, this.micSoundMs + (isSilence ? -dtMs : dtMs));
    this.micHasHeard = this.micSoundMs >= MIC_HEARD_MS;
    const hearsNothing =
      !this.micHasHeard &&
      (this.micHearsNothing || (this.micListenMs >= MIC_HINT_AFTER_MS && this.micSoundMs < 250));
    if (hearsNothing !== this.micHearsNothing) {
      this.micHearsNothing = hearsNothing;
      this.emitState();
    }
  }

  public async setSource(nextSource: AudioSourceType): Promise<void> {
    const request = ++this.sourceRequest;
    this.awaitingMic = false;
    this.resetMicListening();
    if (nextSource === this.source && nextSource === 'demo') {
      this.playing = true;
      this.emitState();
      return;
    }

    this.error = null;
    this.stopActiveInputs();
    this.resetAdaptiveTrackers();

    if (nextSource === 'demo') {
      this.source = 'demo';
      this.playing = true;
      this.demoStartMs = performance.now();
      if (this.demoAudible) {
        const player = this.ensureDemoPlayer();
        player.setPreset(this.preset);
        player.setBpm(this.tuning.bpm);
        player.start();
      }
      this.emitState();
      return;
    }

    if (nextSource === 'device') {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
        this.error = 'System audio capture is unavailable in this browser.';
        this.source = 'demo';
        this.playing = true;
        this.emitState();
        return;
      }

      try {
        const displayOptions: SystemDisplayMediaOptions = {
          video: true,
          audio: {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          },
          systemAudio: 'include',
        };
        const stream = await navigator.mediaDevices.getDisplayMedia(displayOptions);

        // Verify audio track was shared
        const audioTracks = stream.getAudioTracks();
        if (audioTracks.length === 0) {
          stream.getTracks().forEach((t) => t.stop());
          this.error = "Check 'Share system audio' or 'Share tab audio' in the picker.";
          this.source = 'demo';
          this.playing = true;
          this.emitState();
          return;
        }

        // Disable unused video tracks without stopping them so Chromium keeps audio alive
        stream.getVideoTracks().forEach((track) => {
          track.enabled = false;
        });

        const ctx = this.ensureAudioContext();
        this.setSilentOutput(true);
        this.captureStream = stream;
        this.captureSourceNode = ctx.createMediaStreamSource(stream);
        if (this.analyser) {
          // Connect ONLY to AnalyserNodes — never to ctx.destination to avoid echo/feedback
          this.captureSourceNode.connect(this.analyser);
        }
        if (this.kickAnalyser) {
          this.captureSourceNode.connect(this.kickAnalyser);
        }
        if (this.spectrumAnalyser) this.captureSourceNode.connect(this.spectrumAnalyser);

        const handleEnded = () => {
          if (this.captureStream !== stream) return;
          this.stopCaptureStream();
          this.beatClock.notifySourceSwitch();
          this.songStructure.notifySourceSwitch();
          this.genreDetector.reset();
          this.signalAnalyzer.reset();
          this.source = 'demo';
          this.playing = true;
          this.demoAudible = false;
          this.demoStartMs = performance.now();
          this.emitState();
        };

        stream.getTracks().forEach((track) => {
          track.onended = handleEnded;
        });

        this.source = 'device';
        this.playing = true;
        this.error = null;
        this.emitState();
      } catch (err) {
        if (err instanceof Error && err.name === 'NotAllowedError') {
          this.error = 'Device audio sharing cancelled.';
        } else {
          this.error = "Check 'Share system audio' or 'Share tab audio' in the picker.";
        }
        this.source = 'demo';
        this.playing = true;
        this.emitState();
      }
      return;
    }

    if (nextSource === 'mic') {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        this.error = 'Microphone input is unavailable in this browser.';
        this.source = 'demo';
        this.playing = true;
        this.emitState();
        return;
      }

      // Safari only starts audio straight from the tap, so wake it before the permission prompt
      this.ensureAudioContext();
      this.awaitingMic = true;
      this.emitState();
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          },
        });
        if (request !== this.sourceRequest) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        this.awaitingMic = false;

        const ctx = this.ensureAudioContext();
        this.setSilentOutput(true);
        this.captureStream = stream;
        this.captureSourceNode = ctx.createMediaStreamSource(stream);
        this.micGainNode = ctx.createGain();
        this.micGainNode.gain.value = MIC_BASE_GAIN;
        this.micLevel = 0;
        this.captureSourceNode.connect(this.micGainNode);
        if (this.analyser) {
          // Connect ONLY to AnalyserNodes — never to ctx.destination
          this.micGainNode.connect(this.analyser);
        }
        if (this.kickAnalyser) {
          this.micGainNode.connect(this.kickAnalyser);
        }
        if (this.spectrumAnalyser) this.micGainNode.connect(this.spectrumAnalyser);

        stream.getAudioTracks().forEach((track) => {
          track.onended = () => {
            if (this.captureStream !== stream) return;
            this.stopCaptureStream();
            this.beatClock.notifySourceSwitch();
            this.songStructure.notifySourceSwitch();
            this.genreDetector.reset();
            this.signalAnalyzer.reset();
            this.source = 'demo';
            this.playing = true;
            this.demoAudible = false;
            this.emitState();
          };
        });

        this.source = 'mic';
        this.playing = true;
        this.error = null;
        this.emitState();
      } catch (err) {
        if (request !== this.sourceRequest) return;
        this.awaitingMic = false;
        this.error = describeMicError(err);
        this.source = 'demo';
        this.playing = true;
        this.emitState();
      }
    }
  }

  /**
   * Primary Play/Mute action (Spacebar & dock control):
   * - In 'demo' mode: plays the genre's track aloud, or goes back to the silent pulse.
   * - In 'device' / 'mic' mode: pauses/resumes live audio analysis.
   */
  public async togglePlayOrMute(): Promise<void> {
    this.error = null;
    if (this.source === 'demo') {
      if (!this.playing) {
        this.playing = true;
      }
      if (!this.demoAudible) {
        const player = this.ensureDemoPlayer();
        player.setPreset(this.preset);
        player.setBpm(this.tuning.bpm);
        player.start();
        this.demoAudible = true;
      } else {
        this.demoPlayer?.stop();
        this.demoAudible = false;
        this.demoStartMs = performance.now();
      }
      this.emitState();
      return;
    }

    // Live stream sources ('device' | 'mic')
    this.playing = !this.playing;
    if (this.playing) {
      this.ensureAudioContext();
    }
    this.emitState();
  }

  public setPlaying(nextPlaying: boolean): void {
    this.playing = nextPlaying;
    if (!nextPlaying) {
      this.demoPlayer?.stop();
    } else if (this.source === 'demo' && this.demoAudible) {
      const player = this.ensureDemoPlayer();
      player.setPreset(this.preset);
      player.setBpm(this.tuning.bpm);
      player.start();
    }
    this.emitState();
  }

  public setGenrePreset(preset: GenrePreset): void {
    this.autoGenre = false;
    this.applyGenre(preset);
  }

  /** Let live input pick the genre feel. The demo keeps the genre it is playing. */
  public enableAutoGenre(): void {
    if (this.autoGenre) return;
    this.autoGenre = true;
    this.genreDetector.reset();
    this.emitState();
  }

  /** Move to the genre AUTO heard, keeping any slider the user has changed */
  private followGenre(preset: GenrePreset): void {
    const from = GENRE_PRESETS[this.preset].tuning;
    const to = GENRE_PRESETS[preset].tuning;
    const t = this.tuning;
    this.preset = preset;
    t.sensitivity = clamp((t.sensitivity / from.sensitivity) * to.sensitivity, 0.4, 2.5);
    if (t.attackMs === from.attackMs) t.attackMs = to.attackMs;
    if (t.releaseMs === from.releaseMs) t.releaseMs = to.releaseMs;
    if (t.bpm === from.bpm) t.bpm = to.bpm;
    this.demoPlayer?.setPreset(preset);
    this.demoPlayer?.setBpm(t.bpm);
    this.emitState();
  }

  private applyGenre(preset: GenrePreset): void {
    const config = GENRE_PRESETS[preset];
    this.preset = preset;
    // Preserve hardware/output latency offset when switching genre feel
    const preservedLatency = this.tuning.latencyOffsetMs;
    this.tuning = { ...config.tuning, latencyOffsetMs: preservedLatency };
    // On live input the beat clock follows the music, not the genre
    if (this.source === 'demo') this.beatClock.setManualBpm(this.tuning.bpm);
    this.frame.bpm = this.beatClock.state.bpm;
    this.demoPlayer?.setPreset(preset);
    this.demoPlayer?.setBpm(this.tuning.bpm);
    this.emitState();
  }

  public setTuning(partial: Partial<AudioTuning>): void {
    if (typeof partial.bpm === 'number') {
      if (this.source === 'demo') {
        this.tuning.bpm = clampBpm(partial.bpm);
        this.beatClock.setManualBpm(this.tuning.bpm);
        this.demoPlayer?.setBpm(this.tuning.bpm);
      } else {
        // Live input: a hint for the detector. The demo keeps its own tempo.
        this.beatClock.setManualBpm(partial.bpm);
      }
    }
    if (typeof partial.sensitivity === 'number') {
      this.tuning.sensitivity = clamp(partial.sensitivity, 0.4, 2.5);
    }
    if (typeof partial.attackMs === 'number') {
      this.tuning.attackMs = clamp(partial.attackMs, 4, 60);
    }
    if (typeof partial.releaseMs === 'number') {
      this.tuning.releaseMs = clamp(partial.releaseMs, 60, 600);
    }
    if (typeof partial.latencyOffsetMs === 'number') {
      this.beatClock.setLatencyOffsetMs(partial.latencyOffsetMs);
      this.tuning.latencyOffsetMs = this.beatClock.getLatencyOffsetMs();
    }
    this.frame.bpm = this.beatClock.state.bpm;
    this.emitState();
  }

  /** Back to the current genre's values, with no latency offset. Live tempo tracking is left alone. */
  public resetTuning(): void {
    this.tuning.latencyOffsetMs = 0;
    this.beatClock.setLatencyOffsetMs(0);
    this.applyGenre(this.preset);
  }

  public tapTempo(): number {
    const now = performance.now();
    const bpm = this.beatClock.tapTempo(now);
    const clamped = clampBpm(bpm);
    if (this.source === 'demo') {
      this.tuning.bpm = clamped;
      this.demoPlayer?.setBpm(clamped);
    }
    this.frame.bpm = this.beatClock.state.bpm;
    this.frame.beatPhase = this.beatClock.state.beatPhase;
    this.frame.beatConfidence = this.beatClock.state.confidence;
    this.emitState();
    return bpm;
  }

  public resyncBeat(): void {
    this.beatClock.resync(performance.now());
    this.frame.beatPhase = this.beatClock.state.beatPhase;
    this.frame.nextBeatMs = this.beatClock.state.nextBeatMs;
    this.emitState();
  }

  public clearError(): void {
    if (this.error !== null) {
      this.error = null;
      this.emitState();
    }
  }

  public ensureRunning(): void {
    if (this.rafId === null) {
      this.lastTickMs = performance.now();
      this.startLoop();
    }
  }

  public stopLoop(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  public dispose(): void {
    this.stopLoop();
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    }
    this.stopActiveInputs();
    if (this.demoPlayer) {
      this.demoPlayer.dispose();
      this.demoPlayer = null;
    }
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
    this.motionListeners.clear();
    this.stateListeners.clear();
  }

  private startLoop(): void {
    const tick = (now: number) => {
      const dtMs = Math.min(50, Math.max(1, now - this.lastTickMs));
      this.lastTickMs = now;
      this.updateFrame(now, dtMs);
      this.pushMotionFrame(now, dtMs);
      this.motionListeners.forEach((cb) => cb(this.motionLayer.frame));
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private pushMotionFrame(now: number, dtMs: number): void {
    const bc = this.beatClock.state;
    const ss = this.songStructure.state;
    const mi = this.motionInput;
    mi.rawSub = this.frame.sub;
    mi.rawKick = this.frame.kick;
    mi.rawMid = this.frame.mid;
    mi.rawAir = this.frame.air;
    mi.hitGain = Math.min(1, this.tuning.sensitivity / GENRE_PRESETS[this.preset].tuning.sensitivity);
    mi.genre = this.preset;
    mi.liveBass = this.liveLevels.bass;
    mi.liveMid = this.liveLevels.mid;
    mi.liveAir = this.liveLevels.air;
    mi.kickOnset = bc.kickOnset;
    mi.snareOnset = bc.snareOnset;
    mi.hatOnset = bc.hatOnset;
    mi.rawEnergy = this.frame.energy;
    mi.beatPhase = bc.beatPhase;
    mi.bpm = bc.bpm;
    mi.nextBeatMs = bc.nextBeatMs;
    mi.beatConfidence = bc.confidence;
    mi.holdingTempo = bc.holdingTempo;
    mi.ambiguousTempo = bc.ambiguousTempo;
    mi.musicalState = ss.state;
    mi.structureConfidence = ss.confidence;
    mi.tension = ss.tension;
    mi.dropTrigger = ss.dropTrigger;
    mi.isSilence = ss.isSilence;
    mi.playing = this.playing;
    mi.source = this.source;
    mi.spectrum = this.frame.spectrum;
    mi.waveform = this.frame.waveform;
    mi.timestamp = now;
    this.motionLayer.update(dtMs, mi);
  }

  private updateFrame(now: number, dtMs: number): void {
    const { attackMs, releaseMs, bpm } = this.tuning;
    // Bands are levelled at the genre's own gain; the Gain slider then acts relative to it
    const sensitivity = GENRE_PRESETS[this.preset].tuning.sensitivity;
    const gain = this.tuning.sensitivity / sensitivity;
    const gainAlpha = 1 - Math.exp(-dtMs / GAIN_AVERAGE_MS);
    this.frame.bpm = bpm;
    this.frame.playing = this.playing;
    this.frame.source = this.source;
    this.frame.timestamp = now;

    if (!this.playing) {
      const decay = 1 - Math.exp(-dtMs / 180);
      this.liveLevels.steer(dtMs, 0, 0, 0);
      this.frame.sub *= 1 - decay;
      this.frame.kick *= 1 - decay;
      this.frame.mid *= 1 - decay;
      this.frame.air *= 1 - decay;
      this.frame.onset *= 1 - decay;
      this.frame.energy += (0.08 - this.frame.energy) * (1 - Math.exp(-dtMs / 650));
      for (let i = 0; i < SPECTRUM_BINS; i++) {
        this.frame.spectrum[i] *= 1 - decay;
      }
      for (let i = 0; i < WAVEFORM_SAMPLES; i++) {
        this.frame.waveform[i] *= 1 - decay;
      }
      return;
    }

    let rawSub = 0;
    let rawKick = 0;
    let rawMid = 0;
    let rawAir = 0;
    let beatPhase = this.frame.beatPhase;
    let scaledSub = 0;
    let scaledKick = 0;
    let scaledMid = 0;
    let scaledAir = 0;

    const useLiveAnalyser =
      (this.source === 'device' ||
        this.source === 'mic' ||
        (this.source === 'demo' && this.demoAudible && this.demoPlayer?.isSounding())) &&
      this.analyser &&
      this.freqBins &&
      this.timeBins &&
      this.ctx;

    if (!useLiveAnalyser) {
      // Silent deterministic pulse at the genre's tempo, also shown while its track downloads
      const elapsedSec = (now - this.demoStartMs) / 1000;
      const beatsPerSec = bpm / 60;
      const totalBeats = elapsedSec * beatsPerSec;
      beatPhase = totalBeats % 1;
      const step16 = Math.floor(totalBeats * 4) % 16;
      const stepPhase = (totalBeats * 4) % 1;
      const barPhase = (totalBeats / 16) % 1;

      // Restrained liquid macro phrasing
      const macroArc = 0.7 + 0.3 * Math.sin(totalBeats * (Math.PI / 16) - Math.PI * 0.25);

      // Kick punch — rounder in house, tighter snap in techno/rave
      const kickSharpness = this.preset === 'house' ? 6.2 : this.preset === 'techno' ? 9.2 : 7.6;
      const kickEnv = Math.exp(-beatPhase * kickSharpness);
      rawKick = clamp(kickEnv * (this.preset === 'house' ? 0.88 : this.preset === 'techno' ? 1.0 : 0.96) * macroArc, 0, 1);

      // Distinct bass feel: bouncy house sub vs heavy offbeat techno rumble vs snappy rave acid pulse
      const sidechain = 1 - Math.exp(-beatPhase * 3.8);
      if (this.preset === 'techno') {
        const rumble = step16 % 4 === 2 ? Math.exp(-stepPhase * 2.2) * 0.92 : 0.25;
        rawSub = clamp((0.36 * kickEnv + 0.72 * Math.max(rumble, sidechain * 0.45)) * macroArc, 0, 1);
      } else if (this.preset === 'rave') {
        const acidPulse = step16 % 2 === 0 ? Math.exp(-stepPhase * 3.1) * 0.75 : Math.exp(-stepPhase * 4.5) * 0.48;
        rawSub = clamp((0.38 * kickEnv + 0.56 * sidechain * acidPulse) * macroArc, 0, 1);
      } else {
        const subGroove = 0.52 + 0.48 * Math.sin(totalBeats * Math.PI * 2 + 0.65);
        rawSub = clamp((0.34 * kickEnv + 0.64 * sidechain * subGroove) * macroArc, 0, 1);
      }

      // Distinct mid hits per genre
      if (this.preset === 'techno') {
        const clangHit = step16 === 3 || step16 === 11 || step16 === 14 ? Math.exp(-stepPhase * 5.2) : 0.08;
        rawMid = clamp((clangHit * 0.78 + 0.16) * macroArc, 0, 1);
      } else if (this.preset === 'rave') {
        const raveHit =
          step16 === 0 || step16 === 3 || step16 === 6 || step16 === 10 || step16 === 14
            ? Math.exp(-stepPhase * 4.2)
            : step16 === 4 || step16 === 12
              ? Math.exp(-stepPhase * 5.0) * 0.85
              : 0.18;
        rawMid = clamp((raveHit * 0.88 + 0.18) * macroArc, 0, 1);
      } else {
        const stabHit =
          step16 === 6 || step16 === 14 || step16 === 10
            ? Math.exp(-stepPhase * 3.4)
            : 0.12;
        const warmSwell = 0.2 + 0.3 * (0.5 + 0.5 * Math.sin(barPhase * Math.PI * 2));
        rawMid = clamp((stabHit * 0.64 + warmSwell * 0.48) * macroArc, 0, 1);
      }

      // Distinct hi-hat air density per genre
      const offbeatHat = step16 % 4 === 2 ? Math.exp(-stepPhase * (this.preset === 'house' ? 5.6 : 4.4)) : 0;
      const ghostTick =
        this.preset === 'house'
          ? step16 % 2 === 1 ? Math.exp(-stepPhase * 9.8) * 0.24 : 0
          : this.preset === 'techno'
            ? Math.exp(-stepPhase * 7.8) * 0.36
            : Math.exp(-stepPhase * 6.5) * 0.46;
      rawAir = clamp((offbeatHat * (this.preset === 'house' ? 0.68 : 0.88) + ghostTick + 0.05) * macroArc, 0, 1);

      scaledSub = clamp(rawSub * sensitivity, 0, 1);
      scaledKick = clamp(rawKick * sensitivity, 0, 1);
      scaledMid = clamp(rawMid * sensitivity, 0, 1);
      scaledAir = clamp(rawAir * sensitivity, 0, 1);
      this.liveLevels.steer(dtMs, Math.max(rawKick, rawSub * 0.4), rawMid, rawAir);

      const spec = this.frame.spectrum;
      for (let i = 0; i < SPECTRUM_BINS; i++) {
        const u = i / (SPECTRUM_BINS - 1);
        const lowCurve = Math.exp(-Math.pow((u - 0.08) / 0.09, 2)) * rawSub;
        const kickCurve = Math.exp(-Math.pow((u - 0.19) / 0.11, 2)) * rawKick;
        const midCurve =
          Math.exp(-Math.pow((u - (0.44 + 0.09 * Math.sin(totalBeats * 0.45))) / 0.18, 2)) *
          rawMid;
        const airCurve = Math.exp(-Math.pow((u - 0.84) / 0.16, 2)) * rawAir;
        const ripple =
          0.07 * (0.5 + 0.5 * Math.sin(i * 0.62 + elapsedSec * 6.8)) * (rawMid + rawAir * 0.55);
        const targetBin = clamp(
          (lowCurve + kickCurve + midCurve + airCurve + ripple) * sensitivity,
          0,
          1
        );
        spec[i] = smoothAsymmetric(spec[i], applyGain(targetBin, gain, this.spectrumAverages, i, gainAlpha), dtMs, attackMs * 0.5, releaseMs * 0.5);
      }

      const wave = this.frame.waveform;
      const basePhase = elapsedSec * 16;
      for (let i = 0; i < WAVEFORM_SAMPLES; i++) {
        const x = (i / WAVEFORM_SAMPLES) * Math.PI * 2;
        const subWave = Math.sin(x * 2 + basePhase) * rawSub * 0.55;
        const kickWave = Math.sin(x * 4 + basePhase * 1.5) * rawKick * 0.44;
        const midWave = Math.sin(x * 10 - basePhase * 2.1) * rawMid * 0.25;
        const airWave = Math.sin(x * 27 + basePhase * 5.4) * rawAir * 0.11;
        wave[i] = clamp(subWave + kickWave + midWave + airWave, -1, 1);
      }

      // Update BeatClock deterministically in silent demo mode
      const bc = this.beatClock.update(
        now,
        dtMs,
        this.signalAnalyzer.features,
        true,
        bpm,
        beatPhase
      );
      beatPhase = bc.beatPhase;
      this.frame.bpm = bc.bpm;
      this.frame.nextBeatMs = bc.nextBeatMs;
      this.frame.beatConfidence = bc.confidence;
      this.frame.holdingTempo = bc.holdingTempo;
      this.frame.ambiguousTempo = bc.ambiguousTempo;

      if (bc.kickOnset > 0.5) {
        this.frame.onset = 1.0;
      } else {
        this.frame.onset *= Math.exp(-dtMs / 115);
        if (this.frame.onset < 0.002) this.frame.onset = 0;
      }
      if (bc.snareOnset > 0.5) {
        this.snarePulse = 1.0;
      } else {
        this.snarePulse *= Math.exp(-dtMs / 100);
      }
      if (bc.hatOnset > 0.5) {
        this.hatPulse = 1.0;
      } else {
        this.hatPulse *= Math.exp(-dtMs / 65);
      }
      this.frame.snareOnset = this.snarePulse;
      this.frame.hatOnset = this.hatPulse;

      const ss = this.songStructure.update(dtMs, this.signalAnalyzer.features, bc, true);
      this.frame.musicalState = ss.state;
      this.frame.structureConfidence = ss.confidence;
      this.frame.tension = ss.tension;
      this.frame.dropTrigger = ss.dropTrigger;
    } else if (this.analyser && this.kickAnalyser && this.freqBins && this.timeBins && this.kickWindow && this.ctx) {
      this.analyser.getByteFrequencyData(this.freqBins);
      this.analyser.getByteTimeDomainData(this.timeBins);
      this.kickAnalyser.getFloatTimeDomainData(this.kickWindow);
      const levelBins = this.spectrumBins ?? this.freqBins;
      this.spectrumAnalyser?.getByteFrequencyData(levelBins);

      const nyquist = this.ctx.sampleRate / 2;
      const isMic = this.source === 'mic';
      if (isMic) this.updateMicGain(dtMs);

      // Shared pure-TS signal analyzer (512–1024 sample kick window + pre-AGC levels)
      const feats = this.signalAnalyzer.analyze(
        this.freqBins,
        this.kickWindow,
        this.ctx.sampleRate,
        this.source
      );

      // Detect hard cuts / track changes cleanly without mistaking a drop for a cut
      const novAlpha = 1 - Math.exp(-dtMs / 1600);
      this.avgNovelty += (feats.spectralNovelty - this.avgNovelty) * novAlpha;
      // The demo changes track only when the genre is switched, so any cut heard in it is false
      const isHardTrackCut =
        this.source !== 'demo' &&
        now - this.lastCutNotifyMs > 2800 &&
        feats.spectralNovelty > Math.max(1.05, this.avgNovelty * 3.2, this.usualNovelty * CUT_OVER_USUAL) &&
        feats.centroidJump > 0.14 &&
        !this.songStructure.isExpectingDrop();
      this.usualNovelty = Math.max(feats.spectralNovelty, this.usualNovelty * Math.exp(-dtMs / USUAL_NOVELTY_MS));
      if (isHardTrackCut) {
        this.lastCutNotifyMs = now;
        this.beatClock.notifyTrackCut();
        this.songStructure.notifyTrackCut();
        this.motionLayer.notifyTrackCut();
      }

      // Pure-TS BeatClock (kick onset, IOI BPM histogram, PLL phase, breakdown hold)
      const bc = this.beatClock.update(
        now,
        dtMs,
        feats,
        false,
        bpm,
        beatPhase,
        this.source
      );

      // Pure-TS pre-AGC Song Structure classifier (breakdown / build / drop / groove)
      const ss = this.songStructure.update(dtMs, feats, bc, false, this.source);
      this.trackMicListening(dtMs, ss.isSilence);
      this.frame.musicalState = ss.state;
      this.frame.structureConfidence = ss.confidence;
      this.frame.tension = ss.tension;
      this.frame.dropTrigger = ss.dropTrigger;

      if (this.autoGenre && this.source !== 'demo') {
        const heard = this.genreDetector.update(dtMs, feats, bc, ss, this.source, this.preset);
        if (heard !== this.preset) this.followGenre(heard);
      }

      rawSub = feats.rawSub;
      rawKick = feats.rawKick;
      rawMid = feats.rawMid;
      rawAir = feats.rawAir;
      beatPhase = bc.beatPhase;

      this.frame.bpm = bc.bpm;
      this.frame.nextBeatMs = bc.nextBeatMs;
      this.frame.beatConfidence = bc.confidence;
      this.frame.holdingTempo = bc.holdingTempo;
      this.frame.ambiguousTempo = bc.ambiguousTempo;

      const micSilent = isMic && ss.isSilence;
      if (micSilent) {
        this.liveLevels.steer(dtMs, 0, 0, 0);
      } else {
        // Partly follows the sliders: a full 1:1 made techno snap and house drag
        this.liveLevels.update(
          dtMs,
          this.kickWindow,
          this.ctx.sampleRate,
          this.source,
          0.4 + (0.6 * attackMs) / 15,
          0.5 + (0.5 * releaseMs) / 200
        );
      }

      if (micSilent) {
        scaledSub = 0;
        scaledKick = 0;
        scaledMid = 0;
        scaledAir = 0;
        this.frame.onset *= Math.exp(-dtMs / 115);
        if (this.frame.onset < 0.002) this.frame.onset = 0;
      } else {
        if (this.source === 'demo' && this.demoPlayer) {
          scaledSub = clamp(rawSub * sensitivity, 0, 1);
          scaledKick = clamp(rawKick * sensitivity, 0, 1);
          scaledMid = clamp(rawMid * sensitivity, 0, 1);
          scaledAir = clamp(rawAir * sensitivity, 0, 1);
        } else {
          // Adaptive per-band AGC / noise-floor normalization for live device & mic audio
          const subNorm = this.updateAdaptiveBand(rawSub, dtMs, 'sub', isMic);
          const kickNorm = this.updateAdaptiveBand(rawKick, dtMs, 'kick', isMic);
          const midNorm = this.updateAdaptiveBand(rawMid, dtMs, 'mid', isMic);
          const airNorm = this.updateAdaptiveBand(rawAir, dtMs, 'air', isMic);

          const liveGain = isMic ? 1.55 : 1.25;
          const liveBassGain = isMic ? 1.85 : 1.35;
          scaledSub = softKnee(Math.pow(subNorm, 0.65) * sensitivity * liveBassGain);
          scaledKick = softKnee(Math.pow(kickNorm, 0.62) * sensitivity * liveBassGain);
          scaledMid = softKnee(Math.pow(midNorm, 0.75) * sensitivity * liveGain);
          scaledAir = softKnee(Math.pow(airNorm, 0.75) * sensitivity * liveGain);
        }

        if (bc.kickOnset > 0.5) {
          this.frame.onset = 1.0;
          scaledKick = clamp(scaledKick + (isMic ? 0.42 : 0.32), 0, 1);
          scaledSub = clamp(scaledSub + (isMic ? 0.28 : 0.18), 0, 1);
        } else if (bc.assistedBeat > 0.5) {
          // Beat kept by the rhythm assist but not heard as a kick: a softer hit than a real one
          this.frame.onset = Math.max(this.frame.onset, 0.72);
        } else {
          this.frame.onset *= Math.exp(-dtMs / 115);
          if (this.frame.onset < 0.002) this.frame.onset = 0;
        }
      }

      if (bc.snareOnset > 0.5) {
        this.snarePulse = 1.0;
      } else {
        this.snarePulse *= Math.exp(-dtMs / 100);
        if (this.snarePulse < 0.002) this.snarePulse = 0;
      }
      if (bc.hatOnset > 0.5) {
        this.hatPulse = 1.0;
      } else {
        this.hatPulse *= Math.exp(-dtMs / 65);
        if (this.hatPulse < 0.002) this.hatPulse = 0;
      }
      this.frame.snareOnset = this.snarePulse;
      this.frame.hatOnset = this.hatPulse;

      // Rolling spectrum peak tracker with perceptual pink-noise tilt
      const spec = this.frame.spectrum;
      const hzPerLevelBin = nyquist / levelBins.length;
      const minLog = Math.log(24);
      const maxLog = Math.log(Math.min(16000, nyquist));
      let frameMaxBin = 0;
      for (let i = 0; i < SPECTRUM_BINS; i++) {
        const u = i / (SPECTRUM_BINS - 1);
        const f0 = Math.exp(minLog + ((maxLog - minLog) * i) / SPECTRUM_BINS);
        const f1 = Math.exp(minLog + ((maxLog - minLog) * (i + 1)) / SPECTRUM_BINS);
        const tilt = (1.0 + u * 0.55) * (isMic && u < 0.30 ? 1.85 : 1.0);
        const tiltedBin = readBandEnergy(levelBins, f0, f1, hzPerLevelBin) * tilt;
        if (tiltedBin > frameMaxBin) frameMaxBin = tiltedBin;
      }

      const specPeakTau = frameMaxBin > this.peakSpec ? 110 : (isMic ? 2200 : 3200);
      this.peakSpec += (frameMaxBin - this.peakSpec) * (1 - Math.exp(-dtMs / specPeakTau));
      const minSpecPeak = isMic ? 0.12 : 0.18;
      if (this.peakSpec < minSpecPeak) this.peakSpec = minSpecPeak;

      for (let i = 0; i < SPECTRUM_BINS; i++) {
        const u = i / (SPECTRUM_BINS - 1);
        const f0 = Math.exp(minLog + ((maxLog - minLog) * i) / SPECTRUM_BINS);
        const f1 = Math.exp(minLog + ((maxLog - minLog) * (i + 1)) / SPECTRUM_BINS);
        const tilt = (1.0 + u * 0.55) * (isMic && u < 0.30 ? 1.85 : 1.0);
        const tiltedBin = readBandEnergy(levelBins, f0, f1, hzPerLevelBin) * tilt;
        const normalizedBin =
          this.source === 'demo' ? tiltedBin : tiltedBin / this.peakSpec;
        const specDrive = this.source === 'demo' ? 1.0 : (isMic ? 1.45 : 1.2);
        const shapedBin =
          this.source === 'demo' ? normalizedBin : Math.pow(clamp(normalizedBin, 0, 1.5), 0.78);
        const rawBin = micSilent ? 0 : clamp(shapedBin * sensitivity * specDrive, 0, 1);
        spec[i] = smoothAsymmetric(spec[i], applyGain(rawBin, gain, this.spectrumAverages, i, gainAlpha), dtMs, attackMs * 0.5, releaseMs * 0.5);
      }

      const wave = this.frame.waveform;
      const stride = Math.max(1, Math.floor(this.timeBins.length / WAVEFORM_SAMPLES));
      for (let i = 0; i < WAVEFORM_SAMPLES; i++) {
        wave[i] = (this.timeBins[i * stride] - 128) / 128;
      }
    }

    scaledSub = applyGain(scaledSub, gain, this.bandAverages, 0, gainAlpha);
    scaledKick = applyGain(scaledKick, gain, this.bandAverages, 1, gainAlpha);
    scaledMid = applyGain(scaledMid, gain, this.bandAverages, 2, gainAlpha);
    scaledAir = applyGain(scaledAir, gain, this.bandAverages, 3, gainAlpha);

    // Asymmetric attack/release smoothing
    this.frame.sub = smoothAsymmetric(
      this.frame.sub,
      scaledSub,
      dtMs,
      attackMs * 1.4,
      releaseMs * 1.25
    );
    this.frame.kick = smoothAsymmetric(this.frame.kick, scaledKick, dtMs, attackMs, releaseMs);
    this.frame.mid = smoothAsymmetric(
      this.frame.mid,
      scaledMid,
      dtMs,
      attackMs * 1.2,
      releaseMs * 1.1
    );
    this.frame.air = smoothAsymmetric(
      this.frame.air,
      scaledAir,
      dtMs,
      attackMs * 0.75,
      releaseMs * 0.75
    );

    const instantEnergy =
      scaledSub * 0.3 + scaledKick * 0.34 + scaledMid * 0.2 + scaledAir * 0.16;
    const energyTau = this.source === 'mic' ? 900 : 2000;
    const energyAlpha = 1 - Math.exp(-dtMs / energyTau);
    this.frame.energy += (instantEnergy - this.frame.energy) * energyAlpha;

    this.frame.beatPhase = beatPhase;

    // Throttle React state emissions for live BeatClock & Structure telemetry (<= 4 Hz)
    if (now - this.lastStateEmitMs >= 260) {
      const bc = this.beatClock.state;
      const ss = this.songStructure.state;
      const bpmChanged = Math.abs(bc.bpm - this.lastEmittedBpm) >= 0.4;
      const confChanged = Math.abs(bc.confidence - this.lastEmittedConf) >= 0.08;
      const flagsChanged =
        bc.holdingTempo !== this.lastEmittedHold ||
        bc.ambiguousTempo !== this.lastEmittedAmbig ||
        ss.state !== this.lastEmittedStructure;
      if (bpmChanged || confChanged || flagsChanged) {
        this.lastStateEmitMs = now;
        this.lastEmittedBpm = bc.bpm;
        this.lastEmittedConf = bc.confidence;
        this.lastEmittedHold = bc.holdingTempo;
        this.lastEmittedAmbig = bc.ambiguousTempo;
        this.lastEmittedStructure = ss.state;
        this.emitState();
      }
    }
  }

  /** Slowly steers mic gain toward a steady level; holds its setting when the room is silent. */
  private updateMicGain(dtMs: number): void {
    if (!this.micGainNode || !this.kickWindow || !this.ctx) return;
    const gain = this.micGainNode.gain.value;
    let sum = 0;
    for (let i = 0; i < this.kickWindow.length; i++) sum += this.kickWindow[i] * this.kickWindow[i];
    const inputRms = Math.sqrt(sum / this.kickWindow.length) / Math.max(0.1, gain);
    this.micLevel += (inputRms - this.micLevel) * (1 - Math.exp(-dtMs / 700));
    if (this.micLevel < MIC_NOISE_RMS) return;
    const target = clamp(MIC_TARGET_RMS / this.micLevel, 1, MIC_MAX_GAIN);
    // Back off quickly when loud, rise slowly when quiet, so beats never pump the gain
    this.micGainNode.gain.setTargetAtTime(target, this.ctx.currentTime, target < gain ? 0.4 : 1.2);
  }

  private updateAdaptiveBand(
    raw: number,
    dtMs: number,
    band: 'sub' | 'kick' | 'mid' | 'air',
    isMic = false
  ): number {
    let peak =
      band === 'sub'
        ? this.peakSub
        : band === 'kick'
          ? this.peakKick
          : band === 'mid'
            ? this.peakMid
            : this.peakAir;
    let floor =
      band === 'sub'
        ? this.floorSub
        : band === 'kick'
          ? this.floorKick
          : band === 'mid'
            ? this.floorMid
            : this.floorAir;

    const peakTau = raw > peak ? 90 : (isMic ? 2200 : 3400);
    peak += (raw - peak) * (1 - Math.exp(-dtMs / peakTau));
    const minPeak = isMic ? 0.09 : 0.14;
    if (peak < minPeak) peak = minPeak;

    const floorTau = raw < floor ? 250 : 5000;
    floor += (raw - floor) * (1 - Math.exp(-dtMs / floorTau));
    if (floor > 0.35) floor = 0.35;
    if (floor < 0) floor = 0;

    if (band === 'sub') {
      this.peakSub = peak;
      this.floorSub = floor;
    } else if (band === 'kick') {
      this.peakKick = peak;
      this.floorKick = floor;
    } else if (band === 'mid') {
      this.peakMid = peak;
      this.floorMid = floor;
    } else {
      this.peakAir = peak;
      this.floorAir = floor;
    }

    const base = floor * (isMic ? 0.72 : 0.55);
    return clamp((raw - base) / Math.max(isMic ? 0.08 : 0.14, peak - base), 0, 1);
  }
}

/**
 * Gain below 1 quietens. Above 1 it widens the swing around the recent average, so peaks grow and
 * dips deepen; plain multiplication would pin an already full signal at 1 and flatten it.
 */
function applyGain(
  value: number,
  gain: number,
  averages: Float32Array,
  index: number,
  alpha: number
): number {
  const average = averages[index] + (value - averages[index]) * alpha;
  averages[index] = average;
  return clamp(gain <= 1 ? value * gain : average + (value - average) * gain, 0, 1);
}

/**
 * Smooth soft-knee saturation prevents sudden loudness spikes (+18dB bursts)
 * from clipping harshly or causing single-frame brightness flashes.
 */
function softKnee(x: number): number {
  if (!Number.isFinite(x) || x <= 0) return 0;
  if (x <= 0.72) return x;
  const excess = x - 0.72;
  return clamp(0.72 + (excess / (0.28 + excess)) * 0.28, 0, 1);
}

function readBandEnergy(
  bins: Uint8Array,
  lowHz: number,
  highHz: number,
  hzPerBin: number
): number {
  const start = Math.max(0, Math.floor(lowHz / hzPerBin));
  const end = Math.min(bins.length - 1, Math.max(start, Math.ceil(highHz / hzPerBin)));
  let sum = 0;
  let peak = 0;
  const count = end - start + 1;
  for (let i = start; i <= end; i++) {
    const v = bins[i] / 255;
    sum += v;
    if (v > peak) peak = v;
  }
  const avg = count > 0 ? sum / count : 0;
  return avg * 0.65 + peak * 0.35;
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
