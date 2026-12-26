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
  peakHold: boolean;
  unlitOpacity: number;
  cellGap: number;
  springTension: number;
}

export interface HorizonTweaks {
  reactivity: number;
  bassPunch: number;
  spireHeight: number;
  colorRichness: number;
  colorFlow: number;
  coreGlow: number;
}

export interface SculptureTweaks {
  reactivity: number;
  bassPunch: number;
  curlStrength: number;
  particleSize: number;
  spinSpeed: number;
  colorRichness: number;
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

export interface RibbonTweaks {
  reactivity: number;
  bassPunch: number;
  amplitude: number;
  twist: number;
  flowSpeed: number;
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

export interface SliderTweakSpec<K extends string = string> {
  kind: 'slider';
  key: K;
  label: string;
  min: number;
  max: number;
  step: number;
  decimals?: number;
}

export interface ToggleTweakSpec<K extends string = string> {
  kind: 'toggle';
  key: K;
  label: string;
}

export type TweakControlSpec<K extends string = string> =
  | SliderTweakSpec<K>
  | ToggleTweakSpec<K>;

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
    peakHold: true,
    unlitOpacity: 0.05,
    cellGap: 5,
    springTension: 1.0,
  },
  horizon: {
    reactivity: 1.0,
    bassPunch: 1.0,
    spireHeight: 1.0,
    colorRichness: 1.25,
    colorFlow: 1.0,
    coreGlow: 0.85,
  },
  sculpture: {
    reactivity: 1.0,
    bassPunch: 1.0,
    curlStrength: 1.0,
    particleSize: 1.0,
    spinSpeed: 1.0,
    colorRichness: 1.3,
  },
  corridor: {
    speed: 1.0,
    bassPunch: 1.0,
    curveIntensity: 1.2,
    bankAmount: 1.0,
    width: 10.6,
    height: 6.2,
    length: 4.0,
    tileDensity: 1.0,
    tileOpacity: 1.0,
    wireOpacity: 0.28,
  },
  ribbon: {
    reactivity: 1.0,
    bassPunch: 1.0,
    amplitude: 1.0,
    twist: 1.0,
    flowSpeed: 1.0,
  },
  cylinder: {
    speed: 1.0,
    bassPunch: 1.0,
    curveIntensity: 2.6,
    bankAmount: 1.0,
    radius: 5.0,
    length: 4.0,
    tileDensity: 1.0,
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
  'curveIntensity', 'width', 'height', 'length', 'radius', 'cellGap', 'spireHeight', 'amplitude', 'twist',
]);
const LOOK_KEYS: ReadonlySet<string> = new Set([
  'glow', 'unlitOpacity', 'colorRichness', 'colorFlow', 'coreGlow', 'particleSize',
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
    { kind: 'toggle', key: 'peakHold', label: 'Peak Hold' },
    { kind: 'slider', key: 'unlitOpacity', label: 'Unlit Opacity', min: 0.01, max: 0.3, step: 0.01, decimals: 2 },
    { kind: 'slider', key: 'cellGap', label: 'Cell Gap', min: 2, max: 14, step: 1, decimals: 0 },
    { kind: 'slider', key: 'springTension', label: 'Spring Tension', min: 0.4, max: 2.0, step: 0.05, decimals: 2 },
  ],
  horizon: [
    { kind: 'slider', key: 'reactivity', label: 'Reactivity', min: 0.2, max: 2.5, step: 0.05, decimals: 2 },
    { kind: 'slider', key: 'bassPunch', label: 'Bass Punch', min: 0, max: 2.5, step: 0.05, decimals: 2 },
    { kind: 'slider', key: 'spireHeight', label: 'Spire Height', min: 0.4, max: 1.5, step: 0.05, decimals: 2 },
    { kind: 'slider', key: 'colorRichness', label: 'Color', min: 0, max: 2.0, step: 0.05, decimals: 2 },
    { kind: 'slider', key: 'colorFlow', label: 'Color Flow', min: 0, max: 2.5, step: 0.05, decimals: 2 },
    { kind: 'slider', key: 'coreGlow', label: 'Core Glow', min: 0, max: 1.5, step: 0.05, decimals: 2 },
  ],
  sculpture: [
    { kind: 'slider', key: 'reactivity', label: 'Reactivity', min: 0.2, max: 2.5, step: 0.05, decimals: 2 },
    { kind: 'slider', key: 'bassPunch', label: 'Bass Punch', min: 0, max: 2.5, step: 0.05, decimals: 2 },
    { kind: 'slider', key: 'curlStrength', label: 'Curl Flow', min: 0.1, max: 2.5, step: 0.05, decimals: 2 },
    { kind: 'slider', key: 'particleSize', label: 'Particle Size', min: 0.5, max: 2.2, step: 0.05, decimals: 2 },
    { kind: 'slider', key: 'spinSpeed', label: 'Spin Speed', min: 0, max: 2.5, step: 0.05, decimals: 2 },
    { kind: 'slider', key: 'colorRichness', label: 'Color', min: 0, max: 2.0, step: 0.05, decimals: 2 },
  ],
  corridor: CUBE_TWEAK_SCHEMA,
  ribbon: [
    { kind: 'slider', key: 'reactivity', label: 'Reactivity', min: 0.2, max: 2.5, step: 0.05, decimals: 2 },
    { kind: 'slider', key: 'bassPunch', label: 'Bass Punch', min: 0, max: 2.5, step: 0.05, decimals: 2 },
    { kind: 'slider', key: 'amplitude', label: 'Amplitude', min: 0.3, max: 1.8, step: 0.05, decimals: 2 },
    { kind: 'slider', key: 'twist', label: 'Twist', min: 0.2, max: 2.2, step: 0.05, decimals: 2 },
    { kind: 'slider', key: 'flowSpeed', label: 'Flow Speed', min: 0.2, max: 2.5, step: 0.05, decimals: 2 },
  ],
  cylinder: CYLINDER_TWEAK_SCHEMA,
};
