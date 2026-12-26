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

// F minor 9 warm dub stab voicing (House)
const DUB_CHORD_HZ = [174.61, 207.65, 261.63, 311.13, 392.0];

// Dark Berlin E-Phrygian warehouse techno bassline (Hz)
const TECHNO_BASS_HZ = [
  41.2, // E1
  41.2,
  43.65, // F1
  41.2,
  41.2,
  41.2,
  49.0, // G1
  43.65,
  41.2,
  41.2,
  43.65,
  41.2,
  55.0, // A1
  49.0,
  43.65,
  41.2,
];

// Cold dark warehouse minor-2nd stab voicing (Techno)
const TECHNO_STAB_HZ = [164.81, 174.61, 246.94, 329.63];

// 90s Acid / Euphoric Rave TB-303 bassline with octave jumps (Hz)
const RAVE_ACID_HZ = [
  55.0, // A1
  110.0, // A2
  55.0,
  65.41, // C2
  130.81, // C3
  55.0,
  73.42, // D2
  146.83, // D3
  55.0,
  110.0,
  82.41, // E2
  65.41,
  110.0,
  73.42,
  98.0, // G2
  55.0,
];

// Bright detuned euphoric rave chord stab (A minor 7 + octave)
const RAVE_CHORD_HZ = [220.0, 261.63, 329.63, 392.0, 440.0];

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
    const now = this.ctx.currentTime;
    const targetCutoff = preset === 'house' ? 920 : preset === 'techno' ? 1280 : 2100;
    const targetFeedback = preset === 'house' ? 0.44 : preset === 'techno' ? 0.52 : 0.40;
    const targetSend = preset === 'house' ? 0.38 : preset === 'techno' ? 0.34 : 0.44;
    this.delayFilter.frequency.setTargetAtTime(targetCutoff, now, 0.05);
    this.delayFeedback.gain.setTargetAtTime(targetFeedback, now, 0.05);
    this.delayInput.gain.setTargetAtTime(targetSend, now, 0.05);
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
      // Classic swung deep house groove, laser-straight warehouse techno, subtle rave swing
      const swingRatio =
        this.preset === 'house' ? 0.15 : this.preset === 'rave' ? 0.05 : 0;
      const swingOffset = this.currentStep % 2 === 1 ? stepDur * swingRatio : 0;

      this.scheduleStep(this.currentStep, this.nextNoteTime + swingOffset, stepDur);
      this.nextNoteTime += stepDur;
      this.currentStep = (this.currentStep + 1) % 64;
    }
  }

  private scheduleStep(step: number, time: number, stepDur: number): void {
    const stepInBar = step % 16;
    const barIndex = Math.floor(step / 16);

    if (this.preset === 'house') {
      // HOUSE: Warm 4/4 deep minimal groove + swung hats + minor-9th dub stabs
      if (stepInBar % 4 === 0) {
        this.triggerKick(time, 0.96);
      }
      if (stepInBar === 4 || stepInBar === 12) {
        this.triggerClap(time, 0.22);
      }
      if (
        stepInBar === 2 ||
        stepInBar === 3 ||
        stepInBar === 6 ||
        stepInBar === 10 ||
        stepInBar === 11 ||
        stepInBar === 14
      ) {
        const bassVel = stepInBar % 4 === 2 ? 0.90 : 0.62;
        this.triggerBass(time, HOUSE_BASS_HZ[stepInBar], stepDur * 1.4, bassVel, barIndex);
      }
      if (stepInBar % 4 === 2) {
        this.triggerHiHat(time, true, 0.26);
      } else if (stepInBar % 2 === 1) {
        this.triggerHiHat(time, false, 0.11);
      }
      if (
        (barIndex === 0 && stepInBar === 6) ||
        (barIndex === 1 && stepInBar === 14) ||
        (barIndex === 2 && stepInBar === 10) ||
        (barIndex === 3 && stepInBar === 6)
      ) {
        this.triggerDubStab(time, 860 + barIndex * 160);
      }
      return;
    }

    if (this.preset === 'techno') {
      // TECHNO: Heavy punchy kick + off-beat warehouse sub rumble + hypnotic 16th bass + metallic clangs
      if (stepInBar % 4 === 0) {
        this.triggerKick(time, 1.0);
      } else if (barIndex === 3 && stepInBar === 14) {
        this.triggerKick(time, 0.58);
      }
      if (stepInBar % 4 === 2) {
        this.triggerRumble(time, stepDur * 1.9, 0.72);
      }
      const isKickStep = stepInBar % 4 === 0;
      const bassVel = isKickStep ? 0.30 : stepInBar % 4 === 2 ? 0.90 : 0.68;
      this.triggerBass(time, TECHNO_BASS_HZ[stepInBar], stepDur * 0.85, bassVel, barIndex);

      if (stepInBar % 4 === 2) {
        this.triggerHiHat(time, true, 0.36);
      } else {
        this.triggerHiHat(time, false, stepInBar % 2 === 1 ? 0.18 : 0.12);
      }

      if (stepInBar === 3 || stepInBar === 11 || (barIndex >= 2 && stepInBar === 14)) {
        this.triggerMetallicPerc(time, stepInBar === 14 ? 0.24 : 0.18, barIndex);
      }

      if (
        (barIndex === 0 && stepInBar === 0) ||
        (barIndex === 1 && stepInBar === 10) ||
        (barIndex === 2 && stepInBar === 14) ||
        (barIndex === 3 && stepInBar === 6)
      ) {
        this.triggerTechnoStab(time, 1280 + barIndex * 210);
      }
      return;
    }

    // RAVE: Fast punchy kick + snappy breakbeat snare + TB-303 squelchy acid + bright euphoric stabs
    if (stepInBar % 4 === 0) {
      this.triggerKick(time, 1.0);
    } else if (barIndex === 3 && stepInBar === 14) {
      this.triggerKick(time, 0.62);
    }

    if (stepInBar === 4 || stepInBar === 12) {
      this.triggerSnare(time, 0.42);
    } else if (barIndex === 3 && (stepInBar === 14 || stepInBar === 15)) {
      this.triggerSnare(time, stepInBar === 15 ? 0.38 : 0.26);
    }

    const acidAccent = stepInBar === 2 || stepInBar === 6 || stepInBar === 10 || stepInBar === 13;
    const acidVel = stepInBar % 4 === 0 ? 0.42 : acidAccent ? 0.96 : 0.66;
    this.triggerAcidBass(time, RAVE_ACID_HZ[stepInBar], stepDur * 0.88, acidVel, acidAccent, barIndex);

    if (stepInBar % 4 === 2) {
      this.triggerHiHat(time, true, 0.38);
    } else {
      this.triggerHiHat(time, false, stepInBar % 2 === 1 ? 0.22 : 0.14);
    }

    if (stepInBar === 0 || stepInBar === 3 || stepInBar === 6 || stepInBar === 10 || stepInBar === 14) {
      this.triggerRaveStab(time, 1950 + barIndex * 240);
    }
  }

  private triggerKick(time: number, velocity: number): void {
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';

    const startHz = this.preset === 'house' ? 120 : this.preset === 'techno' ? 168 : 185;
    const bodyHz = this.preset === 'house' ? 43 : this.preset === 'techno' ? 46 : 52;
    const decaySec = this.preset === 'house' ? 0.28 : this.preset === 'techno' ? 0.23 : 0.21;

    osc.frequency.setValueAtTime(startHz, time);
    osc.frequency.exponentialRampToValueAtTime(bodyHz, time + 0.045);
    osc.frequency.exponentialRampToValueAtTime(36, time + decaySec);

    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(0.95 * velocity, time + 0.005);
    gain.gain.exponentialRampToValueAtTime(0.001, time + decaySec + 0.03);

    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(time);
    osc.stop(time + decaySec + 0.05);

    // Subtle transient click (warmer in house, sharper in techno/rave)
    const clickOsc = this.ctx.createOscillator();
    const clickGain = this.ctx.createGain();
    clickOsc.type = 'triangle';
    clickOsc.frequency.setValueAtTime(
      this.preset === 'house' ? 760 : this.preset === 'techno' ? 1480 : 1680,
      time
    );
    clickOsc.frequency.exponentialRampToValueAtTime(160, time + 0.014);

    const clickAmp = this.preset === 'house' ? 0.12 : this.preset === 'techno' ? 0.28 : 0.30;
    clickGain.gain.setValueAtTime(clickAmp * velocity, time);
    clickGain.gain.exponentialRampToValueAtTime(0.001, time + 0.016);

    clickOsc.connect(clickGain);
    clickGain.connect(this.masterGain);
    clickOsc.start(time);
    clickOsc.stop(time + 0.02);
  }

  private triggerClap(time: number, velocity: number): void {
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(1250, time);
    bp.Q.setValueAtTime(1.4, time);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(velocity, time + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.085);

    src.connect(bp);
    bp.connect(gain);
    gain.connect(this.masterGain);
    gain.connect(this.delayInput);

    src.start(time);
    src.stop(time + 0.1);
  }

  private triggerRumble(time: number, duration: number, velocity: number): void {
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(115, time);
    lp.Q.setValueAtTime(2.6, time);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(velocity, time + 0.028);
    gain.gain.exponentialRampToValueAtTime(0.001, time + duration);

    src.connect(lp);
    lp.connect(gain);
    gain.connect(this.masterGain);

    src.start(time);
    src.stop(time + duration + 0.03);
  }

  private triggerMetallicPerc(time: number, velocity: number, barIndex: number): void {
    const carrier = this.ctx.createOscillator();
    const mod = this.ctx.createOscillator();
    const modGain = this.ctx.createGain();
    const hp = this.ctx.createBiquadFilter();
    const gain = this.ctx.createGain();

    const baseHz = 540 + (barIndex % 2) * 110;
    carrier.type = 'square';
    carrier.frequency.setValueAtTime(baseHz, time);
    mod.type = 'triangle';
    mod.frequency.setValueAtTime(baseHz * 2.41, time);
    modGain.gain.setValueAtTime(420, time);

    hp.type = 'highpass';
    hp.frequency.setValueAtTime(1100, time);

    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(velocity, time + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.095);

    mod.connect(modGain);
    modGain.connect(carrier.frequency);
    carrier.connect(hp);
    hp.connect(gain);
    gain.connect(this.masterGain);
    gain.connect(this.delayInput);

    carrier.start(time);
    mod.start(time);
    carrier.stop(time + 0.11);
    mod.stop(time + 0.11);
  }

  private triggerSnare(time: number, velocity: number): void {
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const hp = this.ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(1400, time);

    const nGain = this.ctx.createGain();
    nGain.gain.setValueAtTime(0.0001, time);
    nGain.gain.linearRampToValueAtTime(velocity, time + 0.003);
    nGain.gain.exponentialRampToValueAtTime(0.001, time + 0.13);

    src.connect(hp);
    hp.connect(nGain);
    nGain.connect(this.masterGain);
    src.start(time);
    src.stop(time + 0.15);

    const body = this.ctx.createOscillator();
    const bGain = this.ctx.createGain();
    body.type = 'triangle';
    body.frequency.setValueAtTime(220, time);
    body.frequency.exponentialRampToValueAtTime(118, time + 0.06);
    bGain.gain.setValueAtTime(0.0001, time);
    bGain.gain.linearRampToValueAtTime(velocity * 0.65, time + 0.003);
    bGain.gain.exponentialRampToValueAtTime(0.001, time + 0.09);

    body.connect(bGain);
    bGain.connect(this.masterGain);
    body.start(time);
    body.stop(time + 0.1);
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

    // Warm round triangle for deep minimal house, gritty sawtooth for warehouse techno
    osc.type = this.preset === 'house' ? 'triangle' : 'sawtooth';
    osc.frequency.setValueAtTime(freq, time);

    const baseCutoff = (this.preset === 'house' ? 120 : 185) + barIndex * 32;
    filter.type = 'lowpass';
    filter.Q.setValueAtTime(this.preset === 'house' ? 2.2 : 5.4, time);
    filter.frequency.setValueAtTime(baseCutoff * 2.1, time);
    filter.frequency.exponentialRampToValueAtTime(baseCutoff, time + duration * 0.8);

    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(0.40 * velocity, time + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.001, time + duration);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);

    osc.start(time);
    osc.stop(time + duration + 0.02);
  }

  private triggerAcidBass(
    time: number,
    freq: number,
    duration: number,
    velocity: number,
    accent: boolean,
    barIndex: number
  ): void {
    const osc = this.ctx.createOscillator();
    const filter = this.ctx.createBiquadFilter();
    const gain = this.ctx.createGain();

    osc.type = accent ? 'sawtooth' : 'square';
    osc.frequency.setValueAtTime(freq, time);

    const baseCutoff = 260 + barIndex * 45;
    const peakCutoff = accent ? 1950 + barIndex * 180 : 880 + barIndex * 90;
    filter.type = 'lowpass';
    filter.Q.setValueAtTime(accent ? 9.5 : 6.2, time);
    filter.frequency.setValueAtTime(peakCutoff, time);
    filter.frequency.exponentialRampToValueAtTime(baseCutoff, time + duration * 0.85);

    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime((accent ? 0.36 : 0.28) * velocity, time + 0.008);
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
    bp.frequency.setValueAtTime(this.preset === 'house' ? 9600 : this.preset === 'techno' ? 11400 : 12200, time);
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
    filter.Q.setValueAtTime(3.6, time);
    filter.frequency.setValueAtTime(peakCutoff, time);
    filter.frequency.exponentialRampToValueAtTime(210, time + 0.30);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(0.11, time + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.34);

    filter.connect(gain);
    gain.connect(this.masterGain);
    gain.connect(this.delayInput);

    for (let i = 0; i < DUB_CHORD_HZ.length; i++) {
      const osc = this.ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(DUB_CHORD_HZ[i], time);
      osc.detune.setValueAtTime((i - 2) * 4.5, time);
      osc.connect(filter);
      osc.start(time);
      osc.stop(time + 0.36);
    }
  }

  private triggerTechnoStab(time: number, peakCutoff: number): void {
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.setValueAtTime(3.8, time);
    filter.frequency.setValueAtTime(peakCutoff, time);
    filter.frequency.exponentialRampToValueAtTime(360, time + 0.24);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(0.13, time + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.28);

    filter.connect(gain);
    gain.connect(this.masterGain);
    gain.connect(this.delayInput);

    for (let i = 0; i < TECHNO_STAB_HZ.length; i++) {
      const osc = this.ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(TECHNO_STAB_HZ[i], time);
      osc.detune.setValueAtTime((i - 1.5) * 9.0, time);
      osc.connect(filter);
      osc.start(time);
      osc.stop(time + 0.3);
    }
  }

  private triggerRaveStab(time: number, peakCutoff: number): void {
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.setValueAtTime(4.2, time);
    filter.frequency.setValueAtTime(peakCutoff, time);
    filter.frequency.exponentialRampToValueAtTime(420, time + 0.20);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(0.12, time + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.22);

    filter.connect(gain);
    gain.connect(this.masterGain);
    gain.connect(this.delayInput);

    for (let i = 0; i < RAVE_CHORD_HZ.length; i++) {
      const osc = this.ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(RAVE_CHORD_HZ[i], time);
      osc.detune.setValueAtTime((i - 2) * 14.0, time);
      osc.connect(filter);
      osc.start(time);
      osc.stop(time + 0.24);
    }
  }
}

export function clampBpm(bpm: number): number {
  return Math.max(110, Math.min(145, Math.round(bpm)));
}
