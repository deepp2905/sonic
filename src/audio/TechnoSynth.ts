/**
 * Procedural Deep Minimal House / Techno / Rave Web Audio Synthesizer
 * Default: 125 BPM Deep Minimal House — warm round sub, tight deep kick,
 * gently swung offbeat hi-hat, warm filtered minor-9th dub chord stabs.
 */

export type GenrePreset = 'house' | 'techno' | 'rave';

// Deep warm F-minor minimal house bassline (Hz)
const HOUSE_BASS_HZ = [
  43.65, // F1
  43.65,
  43.65,
  51.91, // G#1
  43.65,
  43.65,
  58.27, // A#1
  51.91,
  43.65,
  43.65,
  65.41, // C2
  58.27,
  43.65,
  51.91,
  48.99, // G1
  43.65,
];

// F minor 9 warm dub stab voicing
const DUB_CHORD_HZ = [174.61, 207.65, 261.63, 311.13, 392.0];

export class TechnoSynth {
  private readonly ctx: AudioContext;
  private readonly masterGain: GainNode;
  private readonly delayInput: GainNode;
  private readonly delayNode: DelayNode;
  private readonly delayFeedback: GainNode;
  private readonly delayFilter: BiquadFilterNode;
  private readonly noiseBuffer: AudioBuffer;

  private bpm: number;
  private preset: GenrePreset;
  private running = false;
  private timerId: number | null = null;
  private currentStep = 0;
  private nextNoteTime = 0;
  private startAudioTime = 0;

  private readonly lookaheadMs = 25;
  private readonly scheduleAheadSec = 0.11;

  constructor(
    ctx: AudioContext,
    destination: AudioNode,
    initialBpm = 125,
    initialPreset: GenrePreset = 'house'
  ) {
    this.ctx = ctx;
    this.bpm = clampBpm(initialBpm);
    this.preset = initialPreset;

    this.masterGain = ctx.createGain();
    this.masterGain.gain.value = 0.78;
    this.masterGain.connect(destination);

    // Warm dotted-8th dub delay send
    this.delayInput = ctx.createGain();
    this.delayInput.gain.value = 0.38;

    this.delayNode = ctx.createDelay(1.5);
    this.delayNode.delayTime.value = (60 / this.bpm) * 0.75;

    this.delayFilter = ctx.createBiquadFilter();
    this.delayFilter.type = 'lowpass';
    this.delayFilter.frequency.value = 980;
    this.delayFilter.Q.value = 1.2;

    this.delayFeedback = ctx.createGain();
    this.delayFeedback.gain.value = 0.44;

    this.delayInput.connect(this.delayNode);
    this.delayNode.connect(this.delayFilter);
    this.delayFilter.connect(this.delayFeedback);
    this.delayFeedback.connect(this.delayNode);
    this.delayFilter.connect(this.masterGain);

    this.noiseBuffer = this.createNoiseBuffer();
  }

  private createNoiseBuffer(): AudioBuffer {
    const length = Math.floor(this.ctx.sampleRate * 0.35);
    const buffer = this.ctx.createBuffer(1, length, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let seed = 0x51a7c3;
    for (let i = 0; i < length; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      data[i] = (seed / 0xffffffff) * 2 - 1;
    }
    return buffer;
  }

  public start(): void {
    if (this.running) return;
    this.running = true;
    this.currentStep = 0;
    this.nextNoteTime = this.ctx.currentTime + 0.04;
    this.startAudioTime = this.nextNoteTime;

    this.timerId = window.setInterval(() => {
      this.scheduler();
    }, this.lookaheadMs);
  }

  public stop(): void {
    this.running = false;
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
  }

  public setBpm(bpm: number): void {
    this.bpm = clampBpm(bpm);
    const dottedEighth = (60 / this.bpm) * 0.75;
    this.delayNode.delayTime.setTargetAtTime(dottedEighth, this.ctx.currentTime, 0.03);
  }

  public setPreset(preset: GenrePreset): void {
    this.preset = preset;
    const targetCutoff = preset === 'house' ? 920 : preset === 'techno' ? 1350 : 1700;
    this.delayFilter.frequency.setTargetAtTime(targetCutoff, this.ctx.currentTime, 0.05);
  }

  public getBpm(): number {
    return this.bpm;
  }

  public isRunning(): boolean {
    return this.running;
  }

  public getBeatPhase(): number {
    if (!this.running) return 0;
    const elapsed = Math.max(0, this.ctx.currentTime - this.startAudioTime);
    const beatDur = 60 / this.bpm;
    return (elapsed % beatDur) / beatDur;
  }

  public dispose(): void {
    this.stop();
    try {
      this.masterGain.disconnect();
      this.delayInput.disconnect();
      this.delayNode.disconnect();
      this.delayFilter.disconnect();
      this.delayFeedback.disconnect();
    } catch {
      // Ignore already disconnected nodes
    }
  }

  private scheduler(): void {
    if (!this.running) return;
    const stepDur = 60 / this.bpm / 4;
    while (this.nextNoteTime < this.ctx.currentTime + this.scheduleAheadSec) {
      // Subtle house swing on odd 16th steps (0 on techno, gentle on house/rave)
      const swingRatio =
        this.preset === 'house' ? 0.14 : this.preset === 'rave' ? 0.06 : 0;
      const swingOffset = this.currentStep % 2 === 1 ? stepDur * swingRatio : 0;

      this.scheduleStep(this.currentStep, this.nextNoteTime + swingOffset, stepDur);
      this.nextNoteTime += stepDur;
      this.currentStep = (this.currentStep + 1) % 64;
    }
  }

  private scheduleStep(step: number, time: number, stepDur: number): void {
    const stepInBar = step % 16;
    const barIndex = Math.floor(step / 16);

    // 1. Tight deep 4-on-the-floor kick
    if (stepInBar % 4 === 0) {
      this.triggerKick(time, 1.0);
    } else if (this.preset !== 'house' && barIndex === 3 && stepInBar === 14) {
      this.triggerKick(time, 0.45);
    }

    // 2. Warm round rolling sub-bass (ducks smoothly on beat steps)
    const isKickStep = stepInBar % 4 === 0;
    const bassFreq = HOUSE_BASS_HZ[stepInBar];
    const playBass =
      this.preset === 'house'
        ? stepInBar === 2 ||
          stepInBar === 3 ||
          stepInBar === 6 ||
          stepInBar === 10 ||
          stepInBar === 11 ||
          stepInBar === 14
        : true;
    if (playBass) {
      const bassVel = isKickStep ? 0.34 : stepInBar % 4 === 2 ? 0.88 : 0.64;
      this.triggerBass(time, bassFreq, stepDur * (this.preset === 'house' ? 1.35 : 0.9), bassVel, barIndex);
    }

    // 3. Swung offbeat hi-hat + whisper 16th ghost ticks
    if (stepInBar % 4 === 2) {
      this.triggerHiHat(time, true, this.preset === 'house' ? 0.24 : 0.32);
    } else if (stepInBar % 2 === 1) {
      this.triggerHiHat(time, false, this.preset === 'house' ? 0.11 : 0.15);
    }

    // 4. Warm filtered minor-9th dub chord stabs
    const triggerStab =
      (barIndex === 0 && stepInBar === 6) ||
      (barIndex === 1 && stepInBar === 14) ||
      (barIndex === 2 && stepInBar === 10) ||
      (barIndex === 3 && stepInBar === 6);
    if (triggerStab) {
      const basePeak = this.preset === 'house' ? 880 : this.preset === 'techno' ? 1320 : 1780;
      const cutoffMod = basePeak + barIndex * 180;
      this.triggerDubStab(time, cutoffMod);
    }
  }

  private triggerKick(time: number, velocity: number): void {
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';

    const startHz = this.preset === 'house' ? 124 : this.preset === 'techno' ? 152 : 164;
    const bodyHz = this.preset === 'house' ? 44 : 48;
    const decaySec = this.preset === 'house' ? 0.27 : this.preset === 'techno' ? 0.22 : 0.25;

    osc.frequency.setValueAtTime(startHz, time);
    osc.frequency.exponentialRampToValueAtTime(bodyHz, time + 0.045);
    osc.frequency.exponentialRampToValueAtTime(36, time + decaySec);

    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(0.92 * velocity, time + 0.005);
    gain.gain.exponentialRampToValueAtTime(0.001, time + decaySec + 0.03);

    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(time);
    osc.stop(time + decaySec + 0.05);

    // Subtle transient click (warmer in house, sharper in techno)
    const clickOsc = this.ctx.createOscillator();
    const clickGain = this.ctx.createGain();
    clickOsc.type = 'triangle';
    clickOsc.frequency.setValueAtTime(this.preset === 'house' ? 820 : 1320, time);
    clickOsc.frequency.exponentialRampToValueAtTime(160, time + 0.014);

    const clickAmp = this.preset === 'house' ? 0.14 : 0.24;
    clickGain.gain.setValueAtTime(clickAmp * velocity, time);
    clickGain.gain.exponentialRampToValueAtTime(0.001, time + 0.016);

    clickOsc.connect(clickGain);
    clickGain.connect(this.masterGain);
    clickOsc.start(time);
    clickOsc.stop(time + 0.02);
  }

  private triggerBass(
    time: number,
    freq: number,
    duration: number,
    velocity: number,
    barIndex: number
  ): void {
    const osc = this.ctx.createOscillator();
    const filter = this.ctx.createBiquadFilter();
    const gain = this.ctx.createGain();

    // Warm round triangle for deep minimal house, sawtooth for warehouse techno/rave
    osc.type = this.preset === 'house' ? 'triangle' : 'sawtooth';
    osc.frequency.setValueAtTime(freq, time);

    const baseCutoff =
      (this.preset === 'house' ? 125 : this.preset === 'techno' ? 175 : 215) + barIndex * 30;
    filter.type = 'lowpass';
    filter.Q.setValueAtTime(this.preset === 'house' ? 2.4 : 4.5, time);
    filter.frequency.setValueAtTime(baseCutoff * 2.0, time);
    filter.frequency.exponentialRampToValueAtTime(baseCutoff, time + duration * 0.8);

    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(0.38 * velocity, time + 0.014);
    gain.gain.exponentialRampToValueAtTime(0.001, time + duration);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);

    osc.start(time);
    osc.stop(time + duration + 0.02);
  }

  private triggerHiHat(time: number, open: boolean, velocity: number): void {
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const hp = this.ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(open ? 7400 : 9000, time);

    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(this.preset === 'house' ? 9800 : 11200, time);
    bp.Q.setValueAtTime(1.1, time);

    const gain = this.ctx.createGain();
    const decay = open ? (this.preset === 'house' ? 0.11 : 0.14) : 0.032;
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(velocity, time + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.001, time + decay);

    src.connect(hp);
    hp.connect(bp);
    bp.connect(gain);
    gain.connect(this.masterGain);

    src.start(time);
    src.stop(time + decay + 0.02);
  }

  private triggerDubStab(time: number, peakCutoff: number): void {
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.setValueAtTime(this.preset === 'house' ? 3.8 : 5.6, time);
    filter.frequency.setValueAtTime(peakCutoff, time);
    filter.frequency.exponentialRampToValueAtTime(220, time + 0.28);

    const gain = this.ctx.createGain();
    const amp = this.preset === 'house' ? 0.1 : 0.12;
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(amp, time + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.32);

    filter.connect(gain);
    gain.connect(this.masterGain);
    gain.connect(this.delayInput);

    for (let i = 0; i < DUB_CHORD_HZ.length; i++) {
      const osc = this.ctx.createOscillator();
      osc.type = this.preset === 'house' ? 'triangle' : i % 2 === 0 ? 'sawtooth' : 'triangle';
      osc.frequency.setValueAtTime(DUB_CHORD_HZ[i], time);
      osc.detune.setValueAtTime((i - 2) * 5.0, time);
      osc.connect(filter);
      osc.start(time);
      osc.stop(time + 0.34);
    }
  }
}

export function clampBpm(bpm: number): number {
  return Math.max(110, Math.min(145, Math.round(bpm)));
}
