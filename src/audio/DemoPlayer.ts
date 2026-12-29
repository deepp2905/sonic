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

  public stop(): void {
    this.running = false;
    this.request++;
    this.fadeOutVoice();
  }

  public setPreset(preset: GenrePreset): void {
    if (preset === this.preset) return;
    this.preset = preset;
    if (this.running) void this.playCurrent();
  }

  /** Speeds the recording up or down like a turntable, so the pitch moves with it */
  public setBpm(bpm: number): void {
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

  private async playCurrent(): Promise<void> {
    const request = ++this.request;
    const { bpm, bars } = DEMO_TRACKS[this.preset];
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
    source.loopEnd = LOOP_PAD_SEC + (bars * 4 * 60) / bpm;
    source.playbackRate.value = this.playbackRate();

    const gain = this.ctx.createGain();
    source.connect(gain).connect(this.destination);
    source.start(0, LOOP_PAD_SEC);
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
