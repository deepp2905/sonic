import { TechnoSynth, clampBpm, type GenrePreset } from './TechnoSynth';

export type { GenrePreset };
export type AudioSourceType = 'demo' | 'device' | 'mic';

export interface AudioTuning {
  bpm: number;
  sensitivity: number;
  attackMs: number;
  releaseMs: number;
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
    caption: 'Deep Minimal',
    tuning: {
      bpm: 125,
      sensitivity: 0.95,
      attackMs: 20,
      releaseMs: 260,
    },
  },
  techno: {
    id: 'techno',
    label: 'TECHNO',
    caption: 'Warehouse',
    tuning: {
      bpm: 134,
      sensitivity: 1.15,
      attackMs: 10,
      releaseMs: 140,
    },
  },
  rave: {
    id: 'rave',
    label: 'RAVE',
    caption: 'Peak Energy',
    tuning: {
      bpm: 142,
      sensitivity: 1.35,
      attackMs: 12,
      releaseMs: 210,
    },
  },
};

interface SystemDisplayMediaOptions extends DisplayMediaStreamOptions {
  systemAudio?: 'include' | 'exclude';
}

export interface AudioFrame {
  /** 20–60 Hz slow weight & spatial pressure */
  sub: number;
  /** 60–120 Hz rhythmic kick energy */
  kick: number;
  /** 250–2000 Hz chord stabs / acid resonance */
  mid: number;
  /** 6–14 kHz hi-hat crispness & shimmer */
  air: number;
  /** Discrete kick transient pulse (0..1) with refractory gate */
  onset: number;
  /** Slow ~4-bar rolling macro energy envelope */
  energy: number;
  /** 0..1 sawtooth phase locked to BPM */
  beatPhase: number;
  bpm: number;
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
  /** In 'demo' mode: false = silent-safe deterministic pulse, true = live audible synth */
  demoAudible: boolean;
  preset: GenrePreset;
  tuning: AudioTuning;
  error: string | null;
}

type FrameListener = (frame: Readonly<AudioFrame>) => void;
type StateListener = (state: Readonly<AudioEngineState>) => void;

const SPECTRUM_BINS = 64;
const WAVEFORM_SAMPLES = 128;

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private synth: TechnoSynth | null = null;
  private synthDest: GainNode | null = null;

  // Live capture stream (used by 'device' and 'mic')
  private captureStream: MediaStream | null = null;
  private captureSourceNode: MediaStreamAudioSourceNode | null = null;

  // Analyser scratch buffers (allocated once)
  private freqBins: Uint8Array<ArrayBuffer> | null = null;
  private timeBins: Uint8Array<ArrayBuffer> | null = null;

  // State & tuning (Default: DEMO, already playing silent-safe 125 BPM Deep Minimal House)
  private source: AudioSourceType = 'demo';
  private playing = true;
  private demoAudible = false;
  private preset: GenrePreset = 'house';
  private error: string | null = null;
  private tuning: AudioTuning = { ...GENRE_PRESETS.house.tuning };

  // Smoothing & onset state
  private prevRawKick = 0;
  private lastOnsetMs = -1000;
  private demoStartMs = performance.now();
  private lastTickMs = performance.now();
  private rafId: number | null = null;

  private readonly frameListeners = new Set<FrameListener>();
  private readonly stateListeners = new Set<StateListener>();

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
    playing: true,
    source: 'demo',
    spectrum: new Float32Array(SPECTRUM_BINS),
    waveform: new Float32Array(WAVEFORM_SAMPLES),
    timestamp: 0,
  };

  constructor() {
    this.startLoop();
  }

  public getFrame(): Readonly<AudioFrame> {
    return this.frame;
  }

  public getState(): Readonly<AudioEngineState> {
    return {
      source: this.source,
      playing: this.playing,
      demoAudible: this.demoAudible,
      preset: this.preset,
      tuning: { ...this.tuning },
      error: this.error,
    };
  }

  public subscribe(listener: FrameListener): () => void {
    this.frameListeners.add(listener);
    return () => {
      this.frameListeners.delete(listener);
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
      this.ctx = new AudioCtx();
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 2048;
      this.analyser.smoothingTimeConstant = 0.22;
      this.analyser.minDecibels = -88;
      this.analyser.maxDecibels = -12;

      this.freqBins = new Uint8Array(new ArrayBuffer(this.analyser.frequencyBinCount));
      this.timeBins = new Uint8Array(new ArrayBuffer(this.analyser.fftSize));
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  private ensureSynth(): TechnoSynth {
    const ctx = this.ensureAudioContext();
    if (!this.synth && this.analyser) {
      this.synthDest = ctx.createGain();
      this.synthDest.gain.value = 1.0;
      this.synthDest.connect(this.analyser);
      this.synthDest.connect(ctx.destination);
      this.synth = new TechnoSynth(ctx, this.synthDest, this.tuning.bpm, this.preset);
    }
    return this.synth!;
  }

  private stopCaptureStream(): void {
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

  private stopActiveInputs(): void {
    if (this.synth) {
      this.synth.stop();
    }
    this.stopCaptureStream();
  }

  public async setSource(nextSource: AudioSourceType): Promise<void> {
    if (nextSource === this.source && nextSource === 'demo') {
      this.playing = true;
      this.emitState();
      return;
    }

    this.error = null;
    this.stopActiveInputs();

    if (nextSource === 'demo') {
      this.source = 'demo';
      this.playing = true;
      this.demoStartMs = performance.now();
      if (this.demoAudible) {
        const synth = this.ensureSynth();
        synth.setPreset(this.preset);
        synth.setBpm(this.tuning.bpm);
        synth.start();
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
        this.captureStream = stream;
        this.captureSourceNode = ctx.createMediaStreamSource(stream);
        if (this.analyser) {
          // Connect ONLY to AnalyserNode — never to ctx.destination to avoid echo/feedback
          this.captureSourceNode.connect(this.analyser);
        }

        const handleEnded = () => {
          if (this.captureStream !== stream) return;
          this.stopCaptureStream();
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

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          },
        });

        const ctx = this.ensureAudioContext();
        this.captureStream = stream;
        this.captureSourceNode = ctx.createMediaStreamSource(stream);
        if (this.analyser) {
          // Connect ONLY to AnalyserNode — never to ctx.destination
          this.captureSourceNode.connect(this.analyser);
        }

        stream.getAudioTracks().forEach((track) => {
          track.onended = () => {
            if (this.captureStream !== stream) return;
            this.stopCaptureStream();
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
        this.error =
          err instanceof Error && err.name === 'NotAllowedError'
            ? 'Microphone permission denied. Staying on Demo pulse.'
            : 'Unable to access microphone. Staying on Demo pulse.';
        this.source = 'demo';
        this.playing = true;
        this.emitState();
      }
    }
  }

  /**
   * Primary Play/Mute action (Spacebar & dock control):
   * - In 'demo' mode: toggles live audible procedural House/Techno synth vs silent-safe pulse.
   * - In 'device' / 'mic' mode: pauses/resumes live audio analysis.
   */
  public async togglePlayOrMute(): Promise<void> {
    this.error = null;
    if (this.source === 'demo') {
      if (!this.playing) {
        this.playing = true;
      }
      if (!this.demoAudible) {
        const synth = this.ensureSynth();
        synth.setPreset(this.preset);
        synth.setBpm(this.tuning.bpm);
        synth.start();
        this.demoAudible = true;
      } else {
        this.synth?.stop();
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
      this.synth?.stop();
    } else if (this.source === 'demo' && this.demoAudible) {
      const synth = this.ensureSynth();
      synth.setPreset(this.preset);
      synth.setBpm(this.tuning.bpm);
      synth.start();
    }
    this.emitState();
  }

  public setGenrePreset(preset: GenrePreset): void {
    const config = GENRE_PRESETS[preset];
    this.preset = preset;
    this.tuning = { ...config.tuning };
    this.frame.bpm = this.tuning.bpm;
    this.synth?.setPreset(preset);
    this.synth?.setBpm(this.tuning.bpm);
    this.emitState();
  }

  public setTuning(partial: Partial<AudioTuning>): void {
    if (typeof partial.bpm === 'number') {
      this.tuning.bpm = clampBpm(partial.bpm);
      this.synth?.setBpm(this.tuning.bpm);
    }
    if (typeof partial.sensitivity === 'number') {
      this.tuning.sensitivity = clamp(partial.sensitivity, 0.4, 2.0);
    }
    if (typeof partial.attackMs === 'number') {
      this.tuning.attackMs = clamp(partial.attackMs, 4, 60);
    }
    if (typeof partial.releaseMs === 'number') {
      this.tuning.releaseMs = clamp(partial.releaseMs, 60, 600);
    }
    this.frame.bpm = this.tuning.bpm;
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
    this.stopActiveInputs();
    if (this.synth) {
      this.synth.dispose();
      this.synth = null;
    }
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
    this.frameListeners.clear();
    this.stateListeners.clear();
  }

  private startLoop(): void {
    const tick = (now: number) => {
      const dtMs = Math.min(50, Math.max(1, now - this.lastTickMs));
      this.lastTickMs = now;
      this.updateFrame(now, dtMs);
      this.frameListeners.forEach((cb) => cb(this.frame));
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private updateFrame(now: number, dtMs: number): void {
    const { sensitivity, attackMs, releaseMs, bpm } = this.tuning;
    this.frame.bpm = bpm;
    this.frame.playing = this.playing;
    this.frame.source = this.source;
    this.frame.timestamp = now;

    if (!this.playing) {
      const decay = 1 - Math.exp(-dtMs / 180);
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

    const useLiveAnalyser =
      (this.source === 'device' ||
        this.source === 'mic' ||
        (this.source === 'demo' && this.demoAudible)) &&
      this.analyser &&
      this.freqBins &&
      this.timeBins &&
      this.ctx;

    if (!useLiveAnalyser) {
      // Silent-safe deterministic 125 BPM Deep Minimal House pulse (adapts to preset)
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
      const kickSharpness = this.preset === 'house' ? 6.2 : this.preset === 'techno' ? 9.0 : 7.8;
      const kickEnv = Math.exp(-beatPhase * kickSharpness);
      rawKick = clamp(kickEnv * 0.92 * macroArc, 0, 1);

      // Warm rolling sidechained sub
      const sidechain = 1 - Math.exp(-beatPhase * 3.8);
      const subGroove = 0.52 + 0.48 * Math.sin(totalBeats * Math.PI * 2 + 0.65);
      rawSub = clamp((0.34 * kickEnv + 0.64 * sidechain * subGroove) * macroArc, 0, 1);

      // Minor-9th warm dub chord stabs
      const stabHit =
        step16 === 6 || step16 === 14 || step16 === 10
          ? Math.exp(-stepPhase * 3.4)
          : 0.12;
      const warmSwell = 0.2 + 0.3 * (0.5 + 0.5 * Math.sin(barPhase * Math.PI * 2));
      rawMid = clamp((stabHit * 0.64 + warmSwell * 0.48) * macroArc, 0, 1);

      // Gently swung offbeat hi-hat air
      const offbeatHat = step16 % 4 === 2 ? Math.exp(-stepPhase * 5.6) : 0;
      const ghostTick = step16 % 2 === 1 ? Math.exp(-stepPhase * 9.8) * 0.26 : 0;
      rawAir = clamp((offbeatHat * 0.72 + ghostTick + 0.05) * macroArc, 0, 1);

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
        spec[i] = smoothAsymmetric(spec[i], targetBin, dtMs, attackMs, releaseMs);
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
    } else if (this.analyser && this.freqBins && this.timeBins && this.ctx) {
      this.analyser.getByteFrequencyData(this.freqBins);
      this.analyser.getByteTimeDomainData(this.timeBins);

      const nyquist = this.ctx.sampleRate / 2;
      const hzPerBin = nyquist / this.freqBins.length;

      rawSub = readBandEnergy(this.freqBins, 20, 60, hzPerBin);
      rawKick = readBandEnergy(this.freqBins, 60, 120, hzPerBin);
      rawMid = readBandEnergy(this.freqBins, 250, 2000, hzPerBin);
      rawAir = readBandEnergy(this.freqBins, 6000, 14000, hzPerBin);

      if (this.source === 'demo' && this.synth) {
        beatPhase = this.synth.getBeatPhase();
      } else {
        const elapsedSec = (now - this.demoStartMs) / 1000;
        beatPhase = (elapsedSec * (bpm / 60)) % 1;
      }

      const spec = this.frame.spectrum;
      const minLog = Math.log(24);
      const maxLog = Math.log(Math.min(16000, nyquist));
      for (let i = 0; i < SPECTRUM_BINS; i++) {
        const f0 = Math.exp(minLog + ((maxLog - minLog) * i) / SPECTRUM_BINS);
        const f1 = Math.exp(minLog + ((maxLog - minLog) * (i + 1)) / SPECTRUM_BINS);
        const rawBin = clamp(readBandEnergy(this.freqBins, f0, f1, hzPerBin) * sensitivity, 0, 1);
        spec[i] = smoothAsymmetric(spec[i], rawBin, dtMs, attackMs, releaseMs);
      }

      const wave = this.frame.waveform;
      const stride = Math.max(1, Math.floor(this.timeBins.length / WAVEFORM_SAMPLES));
      for (let i = 0; i < WAVEFORM_SAMPLES; i++) {
        wave[i] = (this.timeBins[i * stride] - 128) / 128;
      }
    }

    const scaledSub = clamp(rawSub * sensitivity, 0, 1);
    const scaledKick = clamp(rawKick * sensitivity, 0, 1);
    const scaledMid = clamp(rawMid * sensitivity, 0, 1);
    const scaledAir = clamp(rawAir * sensitivity, 0, 1);

    // Kick onset detector with 150ms refractory period
    const kickFlux = scaledKick - this.prevRawKick;
    this.prevRawKick = scaledKick;
    const refractoryPassed = now - this.lastOnsetMs > 150;
    if (refractoryPassed && scaledKick > 0.42 && kickFlux > 0.08) {
      this.frame.onset = 1.0;
      this.lastOnsetMs = now;
    } else {
      this.frame.onset *= Math.exp(-dtMs / 115);
      if (this.frame.onset < 0.002) this.frame.onset = 0;
    }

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
      scaledSub * 0.3 + scaledKick * 0.32 + scaledMid * 0.24 + scaledAir * 0.14;
    const energyAlpha = 1 - Math.exp(-dtMs / 2400);
    this.frame.energy += (instantEnergy - this.frame.energy) * energyAlpha;

    this.frame.beatPhase = beatPhase;
  }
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
