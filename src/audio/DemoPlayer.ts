/**
 * Plays the recorded demo tracks, one per genre, as seamless loops.
 * All three are CC0 (public domain); see the Demo Tracks section of the README for sources.
 */

export type GenrePreset = 'house' | 'techno' | 'rave';

interface DemoTrack {
  url: string;
  bpm: number;
  bars: number;
}

/** Each file is cut to whole bars, starting on a kick */
export const DEMO_TRACKS: Record<GenrePreset, DemoTrack> = {
  house: { url: '/audio/house.mp3', bpm: 128, bars: 24 },
  techno: { url: '/audio/techno.mp3', bpm: 130, bars: 32 },
  rave: { url: '/audio/rave.mp3', bpm: 140, bars: 68 },
};

/** Files repeat this much of the loop at both ends, so MP3 padding never leaves a gap at the seam */
const LOOP_PAD_SEC = 0.1;
const FADE_SEC = 0.03;

interface Voice {
  source: AudioBufferSourceNode;
  gain: GainNode;
}

export class DemoPlayer {
  private readonly buffers = new Map<GenrePreset, Promise<AudioBuffer>>();
  private voice: Voice | null = null;
  private running = false;
  /** Bumped on every start, stop and track change, so a slow download cannot play a stale track */
  private request = 0;
  /** Where the track is, in seconds of the file, as of `markedAt` on the audio clock */
  private position = LOOP_PAD_SEC;
  private markedAt = 0;

  constructor(
    private readonly ctx: AudioContext,
    private readonly destination: AudioNode,
    private bpm: number,
    private preset: GenrePreset,
    private readonly onLoadError: () => void
  ) {}

  public start(): void {
    if (this.running) return;
    this.running = true;
    void this.playCurrent();
  }

  /** Pauses: the next start picks up from here */
  public stop(): void {
    this.markPosition();
    this.running = false;
    this.request++;
    this.fadeOutVoice();
  }

  public setPreset(preset: GenrePreset): void {
    if (preset === this.preset) return;
    this.preset = preset;
    this.fadeOutVoice();
    this.position = LOOP_PAD_SEC;
    if (this.running) void this.playCurrent();
  }

  /** Speeds the recording up or down like a turntable, so the pitch moves with it */
  public setBpm(bpm: number): void {
    this.markPosition();
    this.bpm = clampBpm(bpm);
    this.voice?.source.playbackRate.setTargetAtTime(this.playbackRate(), this.ctx.currentTime, 0.03);
  }

  /** False while a track is still downloading */
  public isSounding(): boolean {
    return this.voice !== null;
  }

  public dispose(): void {
    this.stop();
    this.buffers.clear();
  }

  private playbackRate(): number {
    return this.bpm / DEMO_TRACKS[this.preset].bpm;
  }

  private loopLength(): number {
    const { bpm, bars } = DEMO_TRACKS[this.preset];
    return (bars * 4 * 60) / bpm;
  }

  /** Call before anything that stops the track or changes its speed */
  private markPosition(): void {
    if (!this.voice) return;
    const now = this.ctx.currentTime;
    const played = this.position - LOOP_PAD_SEC + (now - this.markedAt) * this.playbackRate();
    this.position = LOOP_PAD_SEC + (played % this.loopLength());
    this.markedAt = now;
  }

  private async playCurrent(): Promise<void> {
    const request = ++this.request;
    this.fadeOutVoice();

    let buffer: AudioBuffer;
    try {
      buffer = await this.load(this.preset);
    } catch {
      if (request !== this.request) return;
      this.running = false;
      this.onLoadError();
      return;
    }
    if (request !== this.request) return;

    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    source.loopStart = LOOP_PAD_SEC;
    source.loopEnd = LOOP_PAD_SEC + this.loopLength();
    source.playbackRate.value = this.playbackRate();

    const gain = this.ctx.createGain();
    source.connect(gain).connect(this.destination);
    if (this.position > LOOP_PAD_SEC) {
      // Starting mid-track would click
      gain.gain.setValueAtTime(0, this.ctx.currentTime);
      gain.gain.linearRampToValueAtTime(1, this.ctx.currentTime + FADE_SEC);
    }
    source.start(0, this.position);
    this.markedAt = this.ctx.currentTime;
    this.voice = { source, gain };
  }

  private load(preset: GenrePreset): Promise<AudioBuffer> {
    const cached = this.buffers.get(preset);
    if (cached) return cached;
    const loading = fetch(DEMO_TRACKS[preset].url).then(async (res) => {
      if (!res.ok) throw new Error(`Demo track failed to load: ${res.status}`);
      return this.ctx.decodeAudioData(await res.arrayBuffer());
    });
    // Forget a failed download so the next press tries again
    loading.catch(() => this.buffers.delete(preset));
    this.buffers.set(preset, loading);
    return loading;
  }

  private fadeOutVoice(): void {
    const voice = this.voice;
    if (!voice) return;
    this.voice = null;
    const now = this.ctx.currentTime;
    voice.gain.gain.setTargetAtTime(0, now, FADE_SEC / 3);
    voice.source.onended = () => voice.gain.disconnect();
    voice.source.stop(now + FADE_SEC * 2);
  }
}

export function clampBpm(bpm: number): number {
  return Math.max(110, Math.min(145, Math.round(bpm)));
}
