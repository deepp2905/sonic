export type PaletteFamily = 'mono' | 'oklch';

export type PaletteId =
  | 'mono-raw'
  | 'mono-mineral'
  | 'mono-infrared'
  | 'mono-acid'
  | 'oklch-sunrise'
  | 'oklch-thermal'
  | 'oklch-afterglow'
  | 'oklch-cobalt';

export interface PaletteTokens {
  bg: string;
  bgOklch: string;
  surface: string;
  surfaceOklch: string;
  ink: string;
  inkOklch: string;
  inkMuted: string;
  inkMutedOklch: string;
  hairline: string;
  hairlineOklch: string;
  accent: string;
  accentOklch: string;
  accentInk: string;
  /** Primary spectral stops (sRGB hex for Canvas/WebGL & CSS fallback) */
  stops: readonly [string, string, string, string];
  /** Native OKLCH stops for wide-gamut CSS rendering */
  stopsOklch: readonly [string, string, string, string];
  /** Optional 5th bi-polar stop (used by Thermal fire/ice split) */
  polarStop?: string;
  polarStopOklch?: string;
  /** Slat / architectural mask surface */
  slat: string;
}

export interface PaletteDefinition {
  id: PaletteId;
  label: string;
  shortLabel: string;
  family: PaletteFamily;
  reference?: string;
  tokens: PaletteTokens;
}

/** In dock order: full gradients alternate with simpler palettes, and the two greys sit mid-list */
export const PALETTES: readonly PaletteDefinition[] = [
  {
    id: 'oklch-sunrise',
    label: 'Sunrise',
    shortLabel: 'SUNRISE',
    family: 'oklch',
    reference: 'Pin 1',
    tokens: {
      bg: '#141714',
      bgOklch: 'oklch(0.195 0.012 142)',
      surface: 'rgba(22, 26, 22, 0.86)',
      surfaceOklch: 'oklch(0.225 0.012 142 / 0.88)',
      ink: '#F4F2EC',
      inkOklch: 'oklch(0.96 0.008 90)',
      inkMuted: 'rgba(244, 242, 236, 0.58)',
      inkMutedOklch: 'oklch(0.75 0.009 90 / 0.78)',
      hairline: 'rgba(244, 242, 236, 0.15)',
      hairlineOklch: 'oklch(0.96 0.008 90 / 0.15)',
      accent: '#FF8652',
      accentOklch: 'oklch(0.74 0.17 44)',
      accentInk: '#141714',
      stops: ['#9D2EE6', '#8B88F8', '#FF8652', '#FFC857'],
      stopsOklch: [
        'oklch(0.56 0.25 305)',
        'oklch(0.68 0.17 278)',
        'oklch(0.74 0.17 44)',
        'oklch(0.86 0.15 84)',
      ],
      slat: '#1A1F1A',
    },
  },
  {
    id: 'mono-infrared',
    label: 'Infrared',
    shortLabel: 'INFRARED',
    family: 'mono',
    tokens: {
      bg: '#070708',
      bgOklch: 'oklch(0.115 0.004 280)',
      surface: 'rgba(14, 14, 16, 0.88)',
      surfaceOklch: 'oklch(0.165 0.005 280 / 0.88)',
      ink: '#EDEDEB',
      inkOklch: 'oklch(0.945 0.004 100)',
      inkMuted: 'rgba(237, 237, 235, 0.54)',
      inkMutedOklch: 'oklch(0.72 0.005 100 / 0.76)',
      hairline: 'rgba(237, 237, 235, 0.14)',
      hairlineOklch: 'oklch(0.945 0.004 100 / 0.14)',
      accent: '#FF2A00',
      accentOklch: 'oklch(0.62 0.25 27)',
      accentInk: '#070708',
      stops: ['#FF2A00', '#FF6338', '#EDEDEB', '#3B1510'],
      stopsOklch: [
        'oklch(0.62 0.25 27)',
        'oklch(0.69 0.21 35)',
        'oklch(0.945 0.004 100)',
        'oklch(0.25 0.08 27)',
      ],
      slat: '#0C0C0E',
    },
  },
  {
    id: 'oklch-cobalt',
    label: 'Cobalt',
    shortLabel: 'COBALT',
    family: 'oklch',
    tokens: {
      bg: '#06070B',
      bgOklch: 'oklch(0.115 0.015 268)',
      surface: 'rgba(12, 15, 24, 0.86)',
      surfaceOklch: 'oklch(0.165 0.02 268 / 0.88)',
      ink: '#EFF4FA',
      inkOklch: 'oklch(0.965 0.01 245)',
      inkMuted: 'rgba(239, 244, 250, 0.56)',
      inkMutedOklch: 'oklch(0.75 0.015 245 / 0.78)',
      hairline: 'rgba(224, 247, 255, 0.15)',
      hairlineOklch: 'oklch(0.96 0.03 215 / 0.15)',
      accent: '#22D3EE',
      accentOklch: 'oklch(0.81 0.15 205)',
      accentInk: '#06070B',
      stops: ['#2244FF', '#22D3EE', '#E879F9', '#E0F7FF'],
      stopsOklch: [
        'oklch(0.53 0.27 265)',
        'oklch(0.81 0.15 205)',
        'oklch(0.75 0.22 325)',
        'oklch(0.96 0.03 215)',
      ],
      slat: '#0B0D14',
    },
  },
  {
    id: 'mono-raw',
    label: 'Void',
    shortLabel: 'RAW',
    family: 'mono',
    tokens: {
      bg: '#000000',
      bgOklch: 'oklch(0 0 0)',
      surface: 'rgba(10, 10, 10, 0.86)',
      surfaceOklch: 'oklch(0.11 0 0 / 0.88)',
      ink: '#FFFFFF',
      inkOklch: 'oklch(1 0 0)',
      inkMuted: 'rgba(255, 255, 255, 0.56)',
      inkMutedOklch: 'oklch(0.76 0 0 / 0.72)',
      hairline: 'rgba(255, 255, 255, 0.14)',
      hairlineOklch: 'oklch(1 0 0 / 0.14)',
      accent: '#FFFFFF',
      accentOklch: 'oklch(1 0 0)',
      accentInk: '#000000',
      stops: ['#FFFFFF', '#BDBDBD', '#6B6B6B', '#262626'],
      stopsOklch: [
        'oklch(1 0 0)',
        'oklch(0.79 0 0)',
        'oklch(0.52 0 0)',
        'oklch(0.26 0 0)',
      ],
      slat: '#060606',
    },
  },
  {
    id: 'oklch-thermal',
    label: 'Thermal',
    shortLabel: 'THERMAL',
    family: 'oklch',
    reference: 'Pin 3',
    tokens: {
      bg: '#030305',
      bgOklch: 'oklch(0.08 0.01 275)',
      surface: 'rgba(11, 12, 18, 0.86)',
      surfaceOklch: 'oklch(0.14 0.015 270 / 0.88)',
      ink: '#F3F5FA',
      inkOklch: 'oklch(0.97 0.008 260)',
      inkMuted: 'rgba(243, 245, 250, 0.56)',
      inkMutedOklch: 'oklch(0.75 0.01 260 / 0.78)',
      hairline: 'rgba(243, 245, 250, 0.14)',
      hairlineOklch: 'oklch(0.97 0.008 260 / 0.14)',
      accent: '#FF6B2B',
      accentOklch: 'oklch(0.69 0.21 40)',
      accentInk: '#030305',
      stops: ['#C41645', '#FF6B2B', '#FFE066', '#3EE8FF'],
      stopsOklch: [
        'oklch(0.51 0.21 12)',
        'oklch(0.69 0.21 40)',
        'oklch(0.91 0.15 95)',
        'oklch(0.87 0.15 205)',
      ],
      polarStop: '#2563EB',
      polarStopOklch: 'oklch(0.55 0.22 262)',
      slat: '#08090F',
    },
  },
  {
    id: 'mono-mineral',
    label: 'Slate',
    shortLabel: 'MINERAL',
    family: 'mono',
    tokens: {
      bg: '#111214',
      bgOklch: 'oklch(0.175 0.005 264)',
      surface: 'rgba(22, 23, 26, 0.88)',
      surfaceOklch: 'oklch(0.21 0.006 264 / 0.88)',
      ink: '#C8CACD',
      inkOklch: 'oklch(0.835 0.005 260)',
      inkMuted: 'rgba(200, 202, 205, 0.56)',
      inkMutedOklch: 'oklch(0.68 0.005 260 / 0.78)',
      hairline: 'rgba(226, 228, 232, 0.14)',
      hairlineOklch: 'oklch(0.91 0.005 260 / 0.14)',
      accent: '#E2E4E8',
      accentOklch: 'oklch(0.915 0.005 264)',
      accentInk: '#111214',
      stops: ['#E2E4E8', '#A5A8AE', '#676B73', '#2E3137'],
      stopsOklch: [
        'oklch(0.915 0.005 264)',
        'oklch(0.73 0.007 264)',
        'oklch(0.52 0.009 264)',
        'oklch(0.31 0.008 264)',
      ],
      slat: '#16171A',
    },
  },
  {
    id: 'oklch-afterglow',
    label: 'Afterglow',
    shortLabel: 'AFTERGLOW',
    family: 'oklch',
    reference: 'Pin 5',
    tokens: {
      bg: '#050506',
      bgOklch: 'oklch(0.1 0.005 285)',
      surface: 'rgba(14, 13, 16, 0.86)',
      surfaceOklch: 'oklch(0.155 0.008 285 / 0.88)',
      ink: '#F6F4F2',
      inkOklch: 'oklch(0.968 0.005 60)',
      inkMuted: 'rgba(246, 244, 242, 0.56)',
      inkMutedOklch: 'oklch(0.74 0.007 60 / 0.78)',
      hairline: 'rgba(246, 244, 242, 0.14)',
      hairlineOklch: 'oklch(0.968 0.005 60 / 0.14)',
      accent: '#FF5E3A',
      accentOklch: 'oklch(0.68 0.21 34)',
      accentInk: '#050506',
      stops: ['#F5B731', '#FF5E3A', '#D91E63', '#5B21B6'],
      stopsOklch: [
        'oklch(0.82 0.16 82)',
        'oklch(0.68 0.21 34)',
        'oklch(0.56 0.22 3)',
        'oklch(0.45 0.22 292)',
      ],
      slat: '#0B0B0D',
    },
  },
  {
    id: 'mono-acid',
    label: 'Acid',
    shortLabel: 'ACID',
    family: 'mono',
    tokens: {
      bg: '#080A08',
      bgOklch: 'oklch(0.125 0.008 140)',
      surface: 'rgba(13, 17, 13, 0.88)',
      surfaceOklch: 'oklch(0.175 0.012 140 / 0.88)',
      ink: '#E8ECE6',
      inkOklch: 'oklch(0.94 0.01 135)',
      inkMuted: 'rgba(232, 236, 230, 0.54)',
      inkMutedOklch: 'oklch(0.72 0.01 135 / 0.76)',
      hairline: 'rgba(232, 236, 230, 0.14)',
      hairlineOklch: 'oklch(0.94 0.01 135 / 0.14)',
      accent: '#C8FF00',
      accentOklch: 'oklch(0.91 0.24 128)',
      accentInk: '#080A08',
      stops: ['#C8FF00', '#8BE01B', '#E8ECE6', '#212B14'],
      stopsOklch: [
        'oklch(0.91 0.24 128)',
        'oklch(0.83 0.21 132)',
        'oklch(0.94 0.01 135)',
        'oklch(0.26 0.04 130)',
      ],
      slat: '#0E120E',
    },
  },
] as const;

export const PALETTE_MAP: Record<PaletteId, PaletteDefinition> = PALETTES.reduce(
  (acc, palette) => {
    acc[palette.id] = palette;
    return acc;
  },
  {} as Record<PaletteId, PaletteDefinition>
);

export function getPalette(id: PaletteId): PaletteDefinition {
  return PALETTE_MAP[id];
}

export function getPaletteTokens(id: PaletteId): PaletteTokens {
  return PALETTE_MAP[id].tokens;
}

export function getPalettesByFamily(family: PaletteFamily | 'all'): readonly PaletteDefinition[] {
  if (family === 'all') return PALETTES;
  return PALETTES.filter((p) => p.family === family);
}

export function getNextPaletteId(
  current: PaletteId,
  familyFilter: PaletteFamily | 'all' = 'all'
): PaletteId {
  const list = getPalettesByFamily(familyFilter);
  const idx = list.findIndex((p) => p.id === current);
  if (idx === -1) return list[0].id;
  return list[(idx + 1) % list.length].id;
}

/**
 * The five colours every variant draws with, in order, exactly as the palette defines them.
 * Mono palettes end on a near-background tone that would vanish, so they mirror instead.
 */
export function getGradientStops(
  tokens: PaletteTokens,
  family: PaletteFamily
): readonly [string, string, string, string, string] {
  const [a, b, c, d] = tokens.stops;
  return family === 'mono' ? [a, b, c, b, a] : [a, b, c, d, tokens.polarStop ?? c];
}

export function getVisualStops(
  id: PaletteId
): readonly [string, string, string, string, string] {
  return getGradientStops(getPaletteTokens(id), getPalette(id).family);
}

export function buildPaletteGradient(
  tokens: PaletteTokens,
  angleDeg = 135
): string {
  const stops = tokens.polarStop
    ? [...tokens.stops, tokens.polarStop]
    : [...tokens.stops];
  return `linear-gradient(${angleDeg}deg, ${stops.join(', ')})`;
}

/** The gradient of every palette, in order, for a bar filled from left to right */
export function buildBarGradients(): string[] {
  // Mixing in OKLab keeps the blends between colours from turning grey
  const direction = CSS.supports('background', 'linear-gradient(to right in oklab, red, blue)')
    ? 'to right in oklab'
    : 'to right';
  return PALETTES.map(
    (palette) => `linear-gradient(${direction}, ${getVisualStops(palette.id).join(', ')})`
  );
}

export function applyThemeToDocument(paletteId: PaletteId): void {
  document.documentElement.setAttribute('data-palette', paletteId);
}
