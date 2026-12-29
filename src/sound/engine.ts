// Synthesized Web Audio sounds adapted from inbetween. No audio assets or dependencies.
// Plays straight to the speakers on its own context, so the studies never react to it.
import { sounds, type SoundName, type Voice } from "./sounds";

export type PlayOptions = {
  /** Per-call volume multiplier. */
  gain?: number;
  /** Minimum interval between calls of the same sound, in milliseconds. */
  gap?: number;
  /** Position from 0 to 1, mapped to a pitch multiplier from 0.8 to 1.35. */
  at?: number;
  /** Random pitch offset per play as a fraction (0.02 = ±2%); overrides the sound's own jitter. */
  jitter?: number;
};

// Preserve inbetween's tuned default character: half pitch and half duration.
const pitch = 0.5;
const character = { softness: 1, brightness: 1, bubble: 1, texture: 1, length: 0.5 };
const unlockEvents = ["pointerdown", "keydown", "touchend"] as const;
const lastPlayed = new Map<SoundName, number>();
let ctx: AudioContext | null = null;
let noise: AudioBuffer | null = null;
let gestured = false;
let isQuiet = () => false;

function context(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (!ctx) {
    try { ctx = new AudioContext(); } catch { return null; }
    // Unlock iOS with a silent sample, preserving the source engine's playback behavior.
    try {
      const sample = ctx.createBufferSource();
      sample.buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
      sample.connect(ctx.destination);
      sample.start();
    } catch { /* Audio may be unavailable. */ }
    // The original also asks iOS for a "playback" audio session. Left out here: it can keep Safari
    // from opening the microphone.
  }
  return ctx;
}

/**
 * Mount once in the client shell; capture trusted gestures before click handlers run.
 * `quiet` is asked on every play, and holds the sound back while it returns true.
 */
export function initializeSound(quiet: () => boolean) {
  isQuiet = quiet;
  const unlock = (event: Event) => {
    if (!event.isTrusted) return;
    gestured = true;
    const audio = context();
    if (audio && audio.state !== "running") void audio.resume().catch(() => {});
  };
  for (const type of unlockEvents) window.addEventListener(type, unlock, true);
  return () => {
    for (const type of unlockEvents) window.removeEventListener(type, unlock, true);
  };
}

/**
 * The `at` value for item `index` of `count`, so pitch rises by `span` (a ratio, 1.25 = a major third)
 * from the first item to the last, centred on the sound's tuned pitch.
 */
export function stepAt(index: number, count: number, span: number) {
  const t = count > 1 ? index / (count - 1) : 0.5;
  return (span ** (t - 0.5) - 0.8) / 0.55;
}

export function play(name: SoundName, options: PlayOptions = {}) {
  if (!gestured || isQuiet()) return;
  const audio = context();
  if (!audio) return;
  const now = performance.now();
  if (options.gap && now - (lastPlayed.get(name) ?? -Infinity) < options.gap) return;
  lastPlayed.set(name, now);
  const position = options.at === undefined ? 1 : 0.8 + Math.min(1, Math.max(0, options.at)) * 0.55;
  // Scale the whole voice together so its intervals stay in tune.
  const sound: { layers: Voice; jitter?: number } = sounds[name];
  const spread = options.jitter ?? sound.jitter ?? 0;
  const variation = 1 + (Math.random() * 2 - 1) * spread;
  const start = () => schedule(audio, sound.layers, pitch * position * variation, options.gain ?? 1);
  if (audio.state === "running") start();
  // Retain the first click's cue while the browser finishes unlocking audio.
  else void audio.resume().then(() => { if (audio.state === "running") start(); }).catch(() => {});
}

function schedule(audio: AudioContext, voice: Voice, pitchScale: number, gainScale: number) {
  const now = audio.currentTime;
  const { softness, brightness, bubble, texture, length } = character;
  for (const layer of voice) {
    const roleGain = layer.noise ? texture : layer.role === 'bubble' ? bubble : 1;
    if (roleGain <= 0) continue;
    const ms = layer.ms * length;
    const start = now + (layer.at ?? 0) * length / 1000;
    const end = start + ms / 1000;
    const glideEnd = layer.glide ? start + layer.glide * length / 1000 : end;

    let source: AudioScheduledSourceNode;
    let tail: AudioNode;
    if (layer.noise) {
      const buffer = audio.createBufferSource();
      buffer.buffer = noiseBuffer(audio);
      buffer.loop = true;
      const filter = audio.createBiquadFilter();
      filter.type = layer.noise;
      filter.frequency.setValueAtTime(layer.hz * pitchScale, start);
      if (layer.to) filter.frequency.exponentialRampToValueAtTime(layer.to * pitchScale, glideEnd);
      if (layer.q !== undefined) filter.Q.value = layer.q;
      buffer.connect(filter);
      source = buffer;
      tail = filter;
    } else {
      const osc = audio.createOscillator();
      osc.type = layer.wave ?? 'sine';
      osc.frequency.setValueAtTime(layer.hz * pitchScale, start);
      if (layer.to) osc.frequency.exponentialRampToValueAtTime(layer.to * pitchScale, glideEnd);
      source = osc;
      tail = osc;
    }

    if (layer.cut) {
      const lowpass = audio.createBiquadFilter();
      lowpass.type = 'lowpass';
      lowpass.frequency.value = Math.min(audio.sampleRate / 2 - 1, layer.cut * brightness);
      tail.connect(lowpass);
      tail = lowpass;
    }

    const env = audio.createGain();
    const peak = Math.max(0.0001, layer.gain * gainScale * roleGain);
    const attack = Math.min((layer.atk ?? 4) * softness / 1000, (ms / 1000) * 0.6);
    env.gain.setValueAtTime(0.0001, start);
    env.gain.exponentialRampToValueAtTime(peak, start + attack);
    env.gain.exponentialRampToValueAtTime(0.0001, end);
    tail.connect(env).connect(audio.destination);

    if (layer.noise) (source as AudioBufferSourceNode).start(start, Math.random() * 1.5);
    else source.start(start);
    source.stop(end + 0.02);
  }
}

function noiseBuffer(audio: AudioContext) {
  if (!noise || noise.sampleRate !== audio.sampleRate) {
    noise = audio.createBuffer(1, Math.floor(audio.sampleRate * 2), audio.sampleRate);
    const data = noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  }
  return noise;
}
