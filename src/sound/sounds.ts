// inbetween sound set: soft tactile presses with a bubbly lift.
//
// How they're built:
// - Tactile body: a short, low sine (150–250 Hz) through a low-pass, with a fast attack and a
//   slight downward bend, like pressing into something padded.
// - Texture: a very quiet band-passed noise transient (a few ms) for the "contact" of a finger.
// - Bubble: a mid sine (500–1500 Hz) that glides *up* quickly, the way a bubble's pitch rises as
//   it pops free. Downward glides give the falling cues their shape.

export type Layer = {
  /** Start frequency in Hz (oscillator pitch, or filter centre for noise). */
  hz: number;
  /** End frequency; glides exponentially from hz. */
  to?: number;
  /** Glide length in ms (defaults to the whole layer). */
  glide?: number;
  /** Layer length in ms. */
  ms: number;
  /** Peak gain. Keep to roughly 0.002–0.06. */
  gain: number;
  wave?: OscillatorType;
  /** Use white noise through this filter instead of an oscillator. */
  noise?: BiquadFilterType;
  q?: number;
  /** Low-pass cutoff in Hz, applied after the source. */
  cut?: number;
  /** Attack in ms (capped at 60% of ms). */
  atk?: number;
  /** Start offset in ms. */
  at?: number;
  /** 'bubble' marks the rising/falling glide layers the Bubble character control scales. Untagged tones are the tactile body; noise layers are texture. */
  role?: 'bubble';
};

export type Voice = readonly Layer[];

// jitter: random pitch offset per play (0.02 = ±2%). Leave it off cues that must keep exact pitch,
// like the triplets, whose falling version mirrors the rising one.
const defineSounds = <K extends string>(map: Record<K, { label: string; layers: Voice; jitter?: number }>) => map;

const SOFT_RISING_BLOOP: Voice = [
  { hz: 200, ms: 40, gain: 0.025, wave: 'sine', cut: 700, atk: 2 },
  { hz: 380, to: 760, glide: 90, ms: 150, gain: 0.04, wave: 'sine', cut: 2400, atk: 6, role: 'bubble' },
  { hz: 760, to: 1140, glide: 60, ms: 110, gain: 0.012, wave: 'sine', cut: 3000, atk: 8, at: 60, role: 'bubble' },
];

const DOUBLE_CHIRP: Voice = [
  { hz: 620, to: 880, glide: 22, ms: 60, gain: 0.03, wave: 'sine', cut: 2600, atk: 2, role: 'bubble' },
  { hz: 880, to: 1240, glide: 22, ms: 80, gain: 0.028, wave: 'sine', cut: 3000, atk: 2, at: 75, role: 'bubble' },
];

const RISING_TRIPLET: Voice = [
  { hz: 200, ms: 50, gain: 0.02, wave: 'sine', cut: 700, atk: 2 },
  { hz: 520, to: 780, glide: 30, ms: 80, gain: 0.03, wave: 'sine', cut: 2400, atk: 2, role: 'bubble' },
  { hz: 780, to: 1170, glide: 30, ms: 90, gain: 0.028, wave: 'sine', cut: 2800, atk: 2, at: 70, role: 'bubble' },
  { hz: 1170, to: 1560, glide: 40, ms: 220, gain: 0.02, wave: 'sine', cut: 3200, atk: 3, at: 140, role: 'bubble' },
];

// Descend through the bubble range and compress timing, preserving the contact tap.
const FALLING_TRIPLET: Voice = RISING_TRIPLET.map(layer => ({
  ...layer,
  hz: layer.role === 'bubble' ? (520 * 1560) / layer.hz : layer.hz,
  to: layer.to === undefined ? undefined : (520 * 1560) / layer.to,
  ms: layer.ms * 0.6,
  glide: layer.glide === undefined ? undefined : layer.glide * 0.6,
  atk: layer.atk === undefined ? undefined : layer.atk * 0.6,
  at: layer.at === undefined ? undefined : layer.at * 0.6,
}));

export const sounds = defineSounds({
  tick: {
    label: 'Tick',
    jitter: 0.05,
    layers: [
      { hz: 880, to: 1040, glide: 14, ms: 32, gain: 0.022, wave: 'sine', cut: 2600, atk: 1.5 },
      { hz: 3200, ms: 8, gain: 0.003, noise: 'bandpass', q: 4, atk: 0.5 },
    ],
  },
  playTick: {
    label: 'Play tick',
    jitter: 0.05,
    layers: [{ hz: 1000, to: 1400, glide: 14, ms: 36, gain: 0.018, cut: 3200, atk: 1 }],
  },
  pauseTick: {
    label: 'Pause tick',
    jitter: 0.05,
    layers: [{ hz: 1200, to: 850, glide: 14, ms: 36, gain: 0.018, cut: 2800, atk: 1 }],
  },
  // Each accent color has its own note, so the jitter stays well below the step between them.
  drop: {
    label: 'Drop',
    jitter: 0.01,
    layers: [{ hz: 700, to: 1700, glide: 45, ms: 90, gain: 0.022, cut: 3200, atk: 2, role: 'bubble' }],
  },
  softRisingBloop: { label: 'Soft rising bloop', layers: SOFT_RISING_BLOOP, jitter: 0.05 },
  doubleChirp: { label: 'Double chirp', layers: DOUBLE_CHIRP, jitter: 0.05 },
  dusk: {
    label: 'Dusk',
    jitter: 0.05,
    layers: [
      { hz: 1140, to: 760, glide: 60, ms: 100, gain: 0.012, cut: 3000, atk: 6, role: 'bubble' },
      { hz: 760, to: 380, glide: 90, ms: 160, gain: 0.036, cut: 2400, atk: 6, at: 50, role: 'bubble' },
    ],
  },
  // The link chirp with a puff of air, for links that leave the page open behind them.
  leave: {
    label: 'Leave',
    jitter: 0.05,
    layers: [
      ...DOUBLE_CHIRP,
      { hz: 1600, to: 5000, ms: 200, gain: 0.004, noise: 'bandpass', q: 1.2, atk: 60, at: 60 },
    ],
  },
  // Opening an experiment falls and closing it rises, the reverse of the menus: the falling swell is the clearer one.
  expand: {
    label: 'Expand',
    jitter: 0.05,
    layers: [{ hz: 600, to: 300, glide: 180, ms: 260, gain: 0.039, cut: 1800, atk: 10, role: 'bubble' }],
  },
  collapse: {
    label: 'Collapse',
    jitter: 0.05,
    layers: [{ hz: 380, to: 600, glide: 150, ms: 230, gain: 0.039, cut: 1800, atk: 10, role: 'bubble' }],
  },
  toggleOn: {
    label: 'Toggle on',
    jitter: 0.05,
    layers: [
      { hz: 240, to: 180, glide: 20, ms: 55, gain: 0.045, wave: 'sine', cut: 1000, atk: 2 },
      { hz: 700, to: 1050, glide: 30, ms: 70, gain: 0.024, wave: 'sine', cut: 2600, atk: 3, at: 22, role: 'bubble' },
    ],
  },
  toggleOff: {
    label: 'Toggle off',
    jitter: 0.05,
    layers: [
      { hz: 240, to: 170, glide: 20, ms: 55, gain: 0.045, wave: 'sine', cut: 1000, atk: 2 },
      { hz: 820, to: 560, glide: 30, ms: 70, gain: 0.02, wave: 'sine', cut: 2000, atk: 3, at: 22, role: 'bubble' },
    ],
  },
  // A dry click of plastic, for a cube slice landing.
  slice: {
    label: 'Slice',
    jitter: 0.05,
    layers: [
      { hz: 520, to: 420, glide: 12, ms: 40, gain: 0.03, wave: 'triangle', cut: 2200, atk: 1 },
      { hz: 4200, ms: 12, gain: 0.006, noise: 'bandpass', q: 2, atk: 0.5 },
    ],
  },
  risingTriplet: { label: 'Rising triplet', layers: RISING_TRIPLET },
  fallingTriplet: { label: 'Falling triplet', layers: FALLING_TRIPLET },
});

export type SoundName = keyof typeof sounds;
