import type { StudyId } from './studies';

export interface ShutterTweaks {
  reactivity: number;
  bassPunch: number;
  slatTravel: number;
  orbBreath: number;
  waveSpeed: number;
  glow: number;
}

export interface MembraneTweaks {
  reactivity: number;
  bassPunch: number;
  unlitOpacity: number;
  cellGap: number;
  springTension: number;
}

export interface HorizonTweaks {
  reactivity: number;
  bassPunch: number;
  /** % of its slot each bar fills */
  barWidth: number;
  /** % of a slot from one bar to the next. Bars touch rather than overlap below their own width. */
  barDistance: number;
  /** % of the screen every bar keeps, however quiet. Never above maxHeight. */
  minHeight: number;
  /** % of the screen a full-level bar reaches */
  maxHeight: number;
  /** % of the bar's own width */
  reflectionWidth: number;
  /** % of the screen, 0 hides it */
  reflectionHeight: number;
  colorFlow: number;
}

export interface SculptureTweaks {
  reactivity: number;
  bassPunch: number;
  curlStrength: number;
  particleCount: number;
  particleSize: number;
  spinSpeed: number;
}

export interface CorridorTweaks {
  speed: number;
  bassPunch: number;
  curveIntensity: number;
  bankAmount: number;
  length: number;
  tileDensity: number;
  tileOpacity: number;
  wireOpacity: number;
}

export interface CubeTweaks extends CorridorTweaks {
  width: number;
  height: number;
}

export interface CylinderTweaks extends CorridorTweaks {
  radius: number;
}

/** none: sharp strings. dynamic: soft copies glow under some sharp strings. all: every string is soft. */
export type RibbonBlurMode = 'none' | 'dynamic' | 'all';

export interface RibbonTweaks {
  reactivity: number;
  bassPunch: number;
  amplitude: number;
  twist: number;
  flowSpeed: number;
  blurMode: RibbonBlurMode;
  blurAmount: number;
  /** Dynamic only: show the soft copy below its string and hide it above */
  blurBelowOnly: boolean;
}

export interface AllStudyTweaks {
  shutter: ShutterTweaks;
  membrane: MembraneTweaks;
  horizon: HorizonTweaks;
  sculpture: SculptureTweaks;
  corridor: CubeTweaks;
  ribbon: RibbonTweaks;
  cylinder: CylinderTweaks;
}

export type TweakValue = number | boolean | string;

/** Shows a control only while another one holds one of these values */
export interface TweakCondition {
  key: string;
  is: readonly TweakValue[];
}

export interface SliderTweakSpec<K extends string = string> {
  kind: 'slider';
  key: K;
  label: string;
  min: number;
  max: number;
  step: number;
  decimals?: number;
  showWhen?: TweakCondition;
}

export interface ToggleTweakSpec<K extends string = string> {
  kind: 'toggle';
  key: K;
  label: string;
  showWhen?: TweakCondition;
}

/** Pick one of a few, drawn as tabs */
export interface ChoiceTweakSpec<K extends string = string> {
  kind: 'choice';
  key: K;
  label: string;
  options: readonly { value: string; label: string }[];
  showWhen?: TweakCondition;
}

export type TweakControlSpec<K extends string = string> =
  | SliderTweakSpec<K>
  | ToggleTweakSpec<K>
  | ChoiceTweakSpec<K>;

export const DEFAULT_STUDY_TWEAKS: AllStudyTweaks = {
  shutter: {
    reactivity: 1.0,
    bassPunch: 1.0,
    slatTravel: 1.0,
    orbBreath: 1.0,
    waveSpeed: 1.0,
    glow: 0.16,
  },
  membrane: {
    reactivity: 1.0,
    bassPunch: 1.0,
    unlitOpacity: 0.05,
    cellGap: 5,
    springTension: 1.0,
  },
  horizon: {
    reactivity: 1.0,
    bassPunch: 1.0,
    barWidth: 10,
    barDistance: 60,
    minHeight: 0,
    maxHeight: 48,
    reflectionWidth: 100,
    reflectionHeight: 24,
    colorFlow: 1.0,
  },
  sculpture: {
    reactivity: 1.0,
    bassPunch: 1.0,
    curlStrength: 2.5,
    particleCount: 48000,
    particleSize: 0.5,
    spinSpeed: 1.0,
  },
  corridor: {
    speed: 1.0,
    bassPunch: 1.0,
    curveIntensity: 3.6,
    bankAmount: 1.0,
    width: 10.0,
    height: 12.0,
    length: 8.0,
    tileDensity: 0.2,
    tileOpacity: 1.0,
    wireOpacity: 0.28,
  },
  ribbon: {
    reactivity: 1.0,
    bassPunch: 1.0,
    amplitude: 0.4,
    twist: 1.0,
    flowSpeed: 1.0,
    blurMode: 'dynamic',
    blurAmount: 4,
    blurBelowOnly: true,
  },
  cylinder: {
    speed: 1.0,
    bassPunch: 1.0,
    curveIntensity: 3.6,
    bankAmount: 1.0,
    radius: 5.0,
    length: 8.0,
    tileDensity: 0.2,
    tileOpacity: 1.0,
    wireOpacity: 0.28,
  },
};

export function createDefaultStudyTweaks(): AllStudyTweaks {
  return {
    shutter: { ...DEFAULT_STUDY_TWEAKS.shutter },
    membrane: { ...DEFAULT_STUDY_TWEAKS.membrane },
    horizon: { ...DEFAULT_STUDY_TWEAKS.horizon },
    sculpture: { ...DEFAULT_STUDY_TWEAKS.sculpture },
    corridor: { ...DEFAULT_STUDY_TWEAKS.corridor },
    ribbon: { ...DEFAULT_STUDY_TWEAKS.ribbon },
    cylinder: { ...DEFAULT_STUDY_TWEAKS.cylinder },
  };
}

export type TweakGroup = 'motion' | 'shape' | 'look';

export const TWEAK_GROUPS: readonly { id: TweakGroup; label: string }[] = [
  { id: 'motion', label: 'Motion' },
  { id: 'shape', label: 'Shape' },
  { id: 'look', label: 'Look' },
];

const SHAPE_KEYS: ReadonlySet<string> = new Set([
  'curveIntensity', 'width', 'height', 'length', 'radius', 'cellGap',
  'barWidth', 'barDistance', 'minHeight', 'maxHeight', 'reflectionWidth', 'reflectionHeight', 'amplitude', 'twist',
]);
const LOOK_KEYS: ReadonlySet<string> = new Set([
  'glow', 'unlitOpacity', 'colorFlow', 'blurMode', 'blurAmount', 'blurBelowOnly', 'particleCount', 'particleSize',
  'tileDensity', 'tileOpacity', 'wireOpacity',
]);

/** Panel section a control belongs to; anything not listed is motion. */
export function getTweakGroup(key: string): TweakGroup {
  if (SHAPE_KEYS.has(key)) return 'shape';
  return LOOK_KEYS.has(key) ? 'look' : 'motion';
}

const CUBE_TWEAK_SCHEMA: readonly TweakControlSpec<keyof CubeTweaks>[] = [
  { kind: 'slider', key: 'curveIntensity', label: 'Curve', min: 0, max: 4.5, step: 0.05, decimals: 2 },
  { kind: 'slider', key: 'width', label: 'Width', min: 4.0, max: 20.0, step: 0.2, decimals: 1 },
  { kind: 'slider', key: 'height', label: 'Height', min: 3.0, max: 14.0, step: 0.2, decimals: 1 },
  { kind: 'slider', key: 'length', label: 'Length', min: 1.5, max: 8.0, step: 0.1, decimals: 1 },
  { kind: 'slider', key: 'speed', label: 'Speed', min: 0.25, max: 2.5, step: 0.05, decimals: 2 },
  { kind: 'slider', key: 'bassPunch', label: 'Bass Punch', min: 0, max: 2.5, step: 0.05, decimals: 2 },
  { kind: 'slider', key: 'bankAmount', label: 'Bank', min: 0, max: 2.0, step: 0.05, decimals: 2 },
  { kind: 'slider', key: 'tileDensity', label: 'Tile Density', min: 0.2, max: 2.0, step: 0.05, decimals: 2 },
  { kind: 'slider', key: 'tileOpacity', label: 'Tile Opacity', min: 0.1, max: 1.0, step: 0.02, decimals: 2 },
  { kind: 'slider', key: 'wireOpacity', label: 'Wire Opacity', min: 0.05, max: 0.9, step: 0.02, decimals: 2 },
];

const CYLINDER_TWEAK_SCHEMA: readonly TweakControlSpec<keyof CylinderTweaks>[] = [
  { kind: 'slider', key: 'curveIntensity', label: 'Curve', min: 0, max: 4.5, step: 0.05, decimals: 2 },
  { kind: 'slider', key: 'radius', label: 'Radius', min: 2.0, max: 10.0, step: 0.1, decimals: 1 },
  { kind: 'slider', key: 'length', label: 'Length', min: 1.5, max: 8.0, step: 0.1, decimals: 1 },
  { kind: 'slider', key: 'speed', label: 'Speed', min: 0.25, max: 2.5, step: 0.05, decimals: 2 },
  { kind: 'slider', key: 'bassPunch', label: 'Bass Punch', min: 0, max: 2.5, step: 0.05, decimals: 2 },
  { kind: 'slider', key: 'bankAmount', label: 'Bank', min: 0, max: 2.0, step: 0.05, decimals: 2 },
  { kind: 'slider', key: 'tileDensity', label: 'Tile Density', min: 0.2, max: 2.0, step: 0.05, decimals: 2 },
  { kind: 'slider', key: 'tileOpacity', label: 'Tile Opacity', min: 0.1, max: 1.0, step: 0.02, decimals: 2 },
  { kind: 'slider', key: 'wireOpacity', label: 'Wire Opacity', min: 0.05, max: 0.9, step: 0.02, decimals: 2 },
];

export const STUDY_TWEAK_SCHEMAS: Record<StudyId, readonly TweakControlSpec[]> = {
  shutter: [
    { kind: 'slider', key: 'reactivity', label: 'Reactivity', min: 0.2, max: 2.5, step: 0.05, decimals: 2 },
    { kind: 'slider', key: 'bassPunch', label: 'Bass Punch', min: 0, max: 2.5, step: 0.05, decimals: 2 },
    { kind: 'slider', key: 'slatTravel', label: 'Slat Travel', min: 0.2, max: 2.0, step: 0.05, decimals: 2 },
    { kind: 'slider', key: 'orbBreath', label: 'Orb Breath', min: 0, max: 2.5, step: 0.05, decimals: 2 },
    { kind: 'slider', key: 'waveSpeed', label: 'Wave Speed', min: 0.2, max: 2.5, step: 0.05, decimals: 2 },
    { kind: 'slider', key: 'glow', label: 'Glow', min: 0, max: 0.65, step: 0.01, decimals: 2 },
  ],
  membrane: [
    { kind: 'slider', key: 'reactivity', label: 'Reactivity', min: 0.2, max: 2.5, step: 0.05, decimals: 2 },
    { kind: 'slider', key: 'bassPunch', label: 'Bass Punch', min: 0, max: 2.5, step: 0.05, decimals: 2 },
    { kind: 'slider', key: 'unlitOpacity', label: 'Unlit Opacity', min: 0.01, max: 0.3, step: 0.01, decimals: 2 },
    { kind: 'slider', key: 'cellGap', label: 'Cell Gap', min: 2, max: 14, step: 1, decimals: 0 },
    { kind: 'slider', key: 'springTension', label: 'Spring Tension', min: 0.4, max: 2.0, step: 0.05, decimals: 2 },
  ],
  horizon: [
    { kind: 'slider', key: 'reactivity', label: 'Reactivity', min: 0.2, max: 2.5, step: 0.05, decimals: 2 },
    { kind: 'slider', key: 'bassPunch', label: 'Bass Punch', min: 0, max: 2.5, step: 0.05, decimals: 2 },
    { kind: 'slider', key: 'barWidth', label: 'Bar Width %', min: 10, max: 100, step: 1, decimals: 0 },
    { kind: 'slider', key: 'barDistance', label: 'Bar Distance %', min: 40, max: 250, step: 5, decimals: 0 },
    { kind: 'slider', key: 'minHeight', label: 'Bar Min Height %', min: 0, max: 40, step: 1, decimals: 0 },
    { kind: 'slider', key: 'maxHeight', label: 'Bar Max Height %', min: 10, max: 66, step: 1, decimals: 0 },
    { kind: 'slider', key: 'reflectionWidth', label: 'Reflection Width %', min: 20, max: 118, step: 1, decimals: 0 },
    { kind: 'slider', key: 'reflectionHeight', label: 'Reflection Max Height %', min: 0, max: 28, step: 1, decimals: 0 },
    { kind: 'slider', key: 'colorFlow', label: 'Color Flow', min: 0, max: 2.5, step: 0.05, decimals: 2 },
  ],
  sculpture: [
    { kind: 'slider', key: 'reactivity', label: 'Reactivity', min: 0.2, max: 2.5, step: 0.05, decimals: 2 },
    { kind: 'slider', key: 'bassPunch', label: 'Bass Punch', min: 0, max: 2.5, step: 0.05, decimals: 2 },
    { kind: 'slider', key: 'curlStrength', label: 'Curl Flow', min: 0.1, max: 2.5, step: 0.05, decimals: 2 },
    { kind: 'slider', key: 'particleCount', label: 'Particle Count', min: 4000, max: 60000, step: 1000, decimals: 0 },
    { kind: 'slider', key: 'particleSize', label: 'Particle Size', min: 0.5, max: 2.2, step: 0.05, decimals: 2 },
    { kind: 'slider', key: 'spinSpeed', label: 'Spin Speed', min: 0, max: 2.5, step: 0.05, decimals: 2 },
  ],
  corridor: CUBE_TWEAK_SCHEMA,
  ribbon: [
    { kind: 'slider', key: 'reactivity', label: 'Reactivity', min: 0.2, max: 2.5, step: 0.05, decimals: 2 },
    { kind: 'slider', key: 'bassPunch', label: 'Bass Punch', min: 0, max: 2.5, step: 0.05, decimals: 2 },
    { kind: 'slider', key: 'amplitude', label: 'Amplitude', min: 0.3, max: 1.8, step: 0.05, decimals: 2 },
    { kind: 'slider', key: 'twist', label: 'Twist', min: 0.2, max: 2.2, step: 0.05, decimals: 2 },
    { kind: 'slider', key: 'flowSpeed', label: 'Flow Speed', min: 0.2, max: 2.5, step: 0.05, decimals: 2 },
    {
      kind: 'choice',
      key: 'blurMode',
      label: 'Blur',
      options: [
        { value: 'none', label: 'None' },
        { value: 'dynamic', label: 'Dynamic' },
        { value: 'all', label: 'All' },
      ],
    },
    {
      kind: 'slider', key: 'blurAmount', label: 'Blur Amount', min: 1, max: 24, step: 0.5, decimals: 1,
      showWhen: { key: 'blurMode', is: ['dynamic', 'all'] },
    },
    {
      kind: 'toggle', key: 'blurBelowOnly', label: 'Blur Below Only',
      showWhen: { key: 'blurMode', is: ['dynamic'] },
    },
  ],
  cylinder: CYLINDER_TWEAK_SCHEMA,
};
