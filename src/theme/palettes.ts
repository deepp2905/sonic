export type ColorMode = 'dark' | 'light';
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

export interface PaletteModeTokens {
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
  modes: Record<ColorMode, PaletteModeTokens>;
}

export const PALETTES: readonly PaletteDefinition[] = [
  {
    id: 'mono-raw',
    label: 'Raw Void',
    shortLabel: 'RAW',
    family: 'mono',
    modes: {
      dark: {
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
      light: {
        bg: '#FFFFFF',
        bgOklch: 'oklch(1 0 0)',
        surface: 'rgba(255, 255, 255, 0.88)',
        surfaceOklch: 'oklch(0.99 0 0 / 0.88)',
        ink: '#000000',
        inkOklch: 'oklch(0 0 0)',
        inkMuted: 'rgba(0, 0, 0, 0.54)',
        inkMutedOklch: 'oklch(0.32 0 0 / 0.72)',
        hairline: 'rgba(0, 0, 0, 0.12)',
        hairlineOklch: 'oklch(0 0 0 / 0.12)',
        accent: '#000000',
        accentOklch: 'oklch(0 0 0)',
        accentInk: '#FFFFFF',
        stops: ['#0A0A0A', '#454545', '#8C8C8C', '#D4D4D4'],
        stopsOklch: [
          'oklch(0.12 0 0)',
          'oklch(0.38 0 0)',
          'oklch(0.64 0 0)',
          'oklch(0.87 0 0)',
        ],
        slat: '#F5F5F5',
      },
    },
  },
  {
    id: 'mono-mineral',
    label: 'Mineral Slate',
    shortLabel: 'MINERAL',
    family: 'mono',
    modes: {
      dark: {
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
      light: {
        bg: '#EAEAE6',
        bgOklch: 'oklch(0.935 0.006 100)',
        surface: 'rgba(238, 238, 234, 0.9)',
        surfaceOklch: 'oklch(0.95 0.005 100 / 0.9)',
        ink: '#1A1B1E',
        inkOklch: 'oklch(0.22 0.006 264)',
        inkMuted: 'rgba(26, 27, 30, 0.58)',
        inkMutedOklch: 'oklch(0.42 0.007 264 / 0.78)',
        hairline: 'rgba(26, 27, 30, 0.14)',
        hairlineOklch: 'oklch(0.22 0.006 264 / 0.14)',
        accent: '#2A2C30',
        accentOklch: 'oklch(0.29 0.007 264)',
        accentInk: '#EAEAE6',
        stops: ['#1A1B1E', '#494C52', '#82858B', '#C4C5C2'],
        stopsOklch: [
          'oklch(0.22 0.006 264)',
          'oklch(0.41 0.008 264)',
          'oklch(0.61 0.007 264)',
          'oklch(0.82 0.005 100)',
        ],
        slat: '#E0E0DB',
      },
    },
  },
  {
    id: 'mono-infrared',
    label: 'Infrared',
    shortLabel: 'INFRARED',
    family: 'mono',
    modes: {
      dark: {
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
      light: {
        bg: '#F8F8F6',
        bgOklch: 'oklch(0.978 0.004 100)',
        surface: 'rgba(248, 248, 246, 0.9)',
        surfaceOklch: 'oklch(0.985 0.003 100 / 0.9)',
        ink: '#0A0A0A',
        inkOklch: 'oklch(0.14 0 0)',
        inkMuted: 'rgba(10, 10, 10, 0.56)',
        inkMutedOklch: 'oklch(0.38 0 0 / 0.76)',
        hairline: 'rgba(10, 10, 10, 0.13)',
        hairlineOklch: 'oklch(0.14 0 0 / 0.13)',
        accent: '#E62400',
        accentOklch: 'oklch(0.57 0.24 27)',
        accentInk: '#F8F8F6',
        stops: ['#E62400', '#FF5526', '#1C1C1C', '#D8D6D0'],
        stopsOklch: [
          'oklch(0.57 0.24 27)',
          'oklch(0.65 0.22 33)',
          'oklch(0.22 0 0)',
          'oklch(0.87 0.008 90)',
        ],
        slat: '#EFEFEA',
      },
    },
  },
  {
    id: 'mono-acid',
    label: 'Phosphor Acid',
    shortLabel: 'ACID',
    family: 'mono',
    modes: {
      dark: {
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
      light: {
        bg: '#F3F4F0',
        bgOklch: 'oklch(0.964 0.007 120)',
        surface: 'rgba(243, 244, 240, 0.9)',
        surfaceOklch: 'oklch(0.975 0.006 120 / 0.9)',
        ink: '#0D0F0D',
        inkOklch: 'oklch(0.155 0.008 140)',
        inkMuted: 'rgba(13, 15, 13, 0.56)',
        inkMutedOklch: 'oklch(0.38 0.01 140 / 0.76)',
        hairline: 'rgba(13, 15, 13, 0.13)',
        hairlineOklch: 'oklch(0.155 0.008 140 / 0.13)',
        accent: '#5A7A00',
        accentOklch: 'oklch(0.52 0.16 125)',
        accentInk: '#F3F4F0',
        stops: ['#5A7A00', '#84AD00', '#181C18', '#D4D9CC'],
        stopsOklch: [
          'oklch(0.52 0.16 125)',
          'oklch(0.68 0.19 127)',
          'oklch(0.22 0.01 140)',
          'oklch(0.87 0.016 120)',
        ],
        slat: '#EAECE5',
      },
    },
  },
  {
    id: 'oklch-sunrise',
    label: 'Sunrise',
    shortLabel: 'SUNRISE',
    family: 'oklch',
    reference: 'Pin 1',
    modes: {
      dark: {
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
      light: {
        bg: '#F4F3EF',
        bgOklch: 'oklch(0.962 0.008 94)',
        surface: 'rgba(246, 245, 241, 0.88)',
        surfaceOklch: 'oklch(0.972 0.007 94 / 0.88)',
        ink: '#171916',
        inkOklch: 'oklch(0.205 0.01 135)',
        inkMuted: 'rgba(23, 25, 22, 0.56)',
        inkMutedOklch: 'oklch(0.42 0.01 135 / 0.78)',
        hairline: 'rgba(23, 25, 22, 0.13)',
        hairlineOklch: 'oklch(0.205 0.01 135 / 0.13)',
        accent: '#E05E2A',
        accentOklch: 'oklch(0.62 0.19 38)',
        accentInk: '#F4F3EF',
        stops: ['#9D2EE6', '#8B88F8', '#FF8652', '#FFC857'],
        stopsOklch: [
          'oklch(0.54 0.25 305)',
          'oklch(0.65 0.18 278)',
          'oklch(0.71 0.18 44)',
          'oklch(0.83 0.16 84)',
        ],
        slat: '#EAE8E2',
      },
    },
  },
  {
    id: 'oklch-thermal',
    label: 'Thermal',
    shortLabel: 'THERMAL',
    family: 'oklch',
    reference: 'Pin 3',
    modes: {
      dark: {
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
      light: {
        bg: '#F6F7FA',
        bgOklch: 'oklch(0.974 0.006 264)',
        surface: 'rgba(246, 247, 250, 0.9)',
        surfaceOklch: 'oklch(0.985 0.005 264 / 0.9)',
        ink: '#0B0D14',
        inkOklch: 'oklch(0.15 0.016 268)',
        inkMuted: 'rgba(11, 13, 20, 0.56)',
        inkMutedOklch: 'oklch(0.4 0.016 268 / 0.78)',
        hairline: 'rgba(11, 13, 20, 0.13)',
        hairlineOklch: 'oklch(0.15 0.016 268 / 0.13)',
        accent: '#D94318',
        accentOklch: 'oklch(0.57 0.21 34)',
        accentInk: '#F6F7FA',
        stops: ['#C41645', '#FF6B2B', '#F5B82E', '#0EA5E9'],
        stopsOklch: [
          'oklch(0.51 0.21 12)',
          'oklch(0.66 0.21 40)',
          'oklch(0.82 0.16 84)',
          'oklch(0.69 0.16 232)',
        ],
        polarStop: '#2563EB',
        polarStopOklch: 'oklch(0.55 0.22 262)',
        slat: '#ECEEF4',
      },
    },
  },
  {
    id: 'oklch-afterglow',
    label: 'Afterglow',
    shortLabel: 'AFTERGLOW',
    family: 'oklch',
    reference: 'Pin 5',
    modes: {
      dark: {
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
      light: {
        bg: '#F9F8F6',
        bgOklch: 'oklch(0.98 0.004 80)',
        surface: 'rgba(249, 248, 246, 0.9)',
        surfaceOklch: 'oklch(0.988 0.003 80 / 0.9)',
        ink: '#0E0D10',
        inkOklch: 'oklch(0.15 0.008 290)',
        inkMuted: 'rgba(14, 13, 16, 0.56)',
        inkMutedOklch: 'oklch(0.4 0.008 290 / 0.78)',
        hairline: 'rgba(14, 13, 16, 0.13)',
        hairlineOklch: 'oklch(0.15 0.008 290 / 0.13)',
        accent: '#D91E63',
        accentOklch: 'oklch(0.55 0.22 3)',
        accentInk: '#F9F8F6',
        stops: ['#F5B731', '#FF5E3A', '#D91E63', '#5B21B6'],
        stopsOklch: [
          'oklch(0.79 0.16 82)',
          'oklch(0.65 0.21 34)',
          'oklch(0.55 0.22 3)',
          'oklch(0.45 0.22 292)',
        ],
        slat: '#F0EEEA',
      },
    },
  },
  {
    id: 'oklch-cobalt',
    label: 'Glacial Cobalt',
    shortLabel: 'COBALT',
    family: 'oklch',
    modes: {
      dark: {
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
      light: {
        bg: '#F5F6FA',
        bgOklch: 'oklch(0.972 0.008 264)',
        surface: 'rgba(245, 246, 250, 0.9)',
        surfaceOklch: 'oklch(0.985 0.006 264 / 0.9)',
        ink: '#0A0D18',
        inkOklch: 'oklch(0.155 0.02 268)',
        inkMuted: 'rgba(10, 13, 24, 0.56)',
        inkMutedOklch: 'oklch(0.4 0.02 268 / 0.78)',
        hairline: 'rgba(10, 13, 24, 0.13)',
        hairlineOklch: 'oklch(0.155 0.02 268 / 0.13)',
        accent: '#2244FF',
        accentOklch: 'oklch(0.53 0.27 265)',
        accentInk: '#F5F6FA',
        stops: ['#2244FF', '#0891B2', '#C026D3', '#93C5FD'],
        stopsOklch: [
          'oklch(0.53 0.27 265)',
          'oklch(0.62 0.14 210)',
          'oklch(0.58 0.24 325)',
          'oklch(0.81 0.1 250)',
        ],
        slat: '#E9ECF5',
      },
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

export function getPaletteTokens(id: PaletteId, mode: ColorMode): PaletteModeTokens {
  return PALETTE_MAP[id].modes[mode];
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
  tokens: PaletteModeTokens,
  family: PaletteFamily
): readonly [string, string, string, string, string] {
  const [a, b, c, d] = tokens.stops;
  return family === 'mono' ? [a, b, c, b, a] : [a, b, c, d, tokens.polarStop ?? c];
}

export function getVisualStops(
  id: PaletteId,
  mode: ColorMode
): readonly [string, string, string, string, string] {
  return getGradientStops(getPaletteTokens(id, mode), getPalette(id).family);
}

export function buildPaletteGradient(
  tokens: PaletteModeTokens,
  angleDeg = 135
): string {
  const stops = tokens.polarStop
    ? [...tokens.stops, tokens.polarStop]
    : [...tokens.stops];
  return `linear-gradient(${angleDeg}deg, ${stops.join(', ')})`;
}

export function applyThemeToDocument(mode: ColorMode, paletteId: PaletteId): void {
  const root = document.documentElement;
  root.setAttribute('data-mode', mode);
  root.setAttribute('data-palette', paletteId);

  const tokens = getPaletteTokens(paletteId, mode);
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute('content', tokens.bg);
  }
}
