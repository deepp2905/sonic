import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  getPaletteTokens,
  getVisualStops,
  type ColorMode,
  type PaletteId,
  type PaletteModeTokens,
} from './palettes';

/** Long enough that the eye follows the colours moving instead of noticing a switch */
export const PALETTE_FADE_MS = 2000;
/** Colour steps are far too small to see at this rate, and every step redraws the gradients */
const STEP_MS = 30;

/** The colours a study draws with right now; mid-fade they sit between two palettes. */
export interface StageColors {
  mode: ColorMode;
  bg: string;
  ink: string;
  stops: readonly [string, string, string, string, string];
}

/** The page's own colours follow the same fade, so the stage never sits on a mismatched page */
const PAGE_VARS = {
  '--bg': 'bg',
  '--surface': 'surface',
  '--ink': 'ink',
  '--ink-muted': 'inkMuted',
  '--hairline': 'hairline',
  '--accent': 'accent',
  '--accent-ink': 'accentInk',
  '--slat': 'slat',
} as const satisfies Record<string, keyof PaletteModeTokens>;
type PageVar = keyof typeof PAGE_VARS;
const PAGE_VAR_NAMES = Object.keys(PAGE_VARS) as PageVar[];

/** OKLab lightness, a, b, plus alpha: mixing here keeps midpoints clean and evenly bright */
type Lab = readonly [number, number, number, number];

interface Look {
  mode: ColorMode;
  stops: readonly Lab[];
  page: Record<PageVar, Lab>;
}

function toLinear(v: number): number {
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

function toChannel(v: number): number {
  const c = Math.min(1, Math.max(0, v));
  return Math.round((c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055) * 255);
}

/** Reads the two forms palettes use: #rrggbb and rgba(r, g, b, a) */
function parseColor(color: string): Lab {
  let rgb: number[];
  let alpha = 1;
  if (color.startsWith('#')) {
    const n = parseInt(color.slice(1), 16);
    rgb = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  } else {
    const parts = color.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0];
    rgb = parts.slice(0, 3);
    alpha = parts[3] ?? 1;
  }
  const [r, g, b] = rgb.map((v) => toLinear(v / 255));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    alpha,
  ];
}

function formatColor([L, a, b, alpha]: Lab): string {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const rgb = [
    toChannel(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    toChannel(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    toChannel(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
  return alpha < 1
    ? `rgba(${rgb.join(', ')}, ${alpha.toFixed(3)})`
    : `#${rgb.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

function mixLab(from: Lab, to: Lab, t: number): Lab {
  return [
    from[0] + (to[0] - from[0]) * t,
    from[1] + (to[1] - from[1]) * t,
    from[2] + (to[2] - from[2]) * t,
    from[3] + (to[3] - from[3]) * t,
  ];
}

function mapPage(pick: (name: PageVar) => Lab): Record<PageVar, Lab> {
  return Object.fromEntries(PAGE_VAR_NAMES.map((name) => [name, pick(name)])) as Record<
    PageVar,
    Lab
  >;
}

function createLook(id: PaletteId, mode: ColorMode): Look {
  const tokens = getPaletteTokens(id, mode);
  return {
    mode,
    stops: getVisualStops(id, mode).map(parseColor),
    page: mapPage((name) => parseColor(tokens[PAGE_VARS[name]] as string)),
  };
}

function mixLooks(from: Look, to: Look, t: number): Look {
  return {
    mode: to.mode,
    stops: from.stops.map((stop, i) => mixLab(stop, to.stops[i], t)),
    page: mapPage((name) => mixLab(from.page[name], to.page[name], t)),
  };
}

function toStageColors(look: Look): StageColors {
  return {
    mode: look.mode,
    bg: formatColor(look.page['--bg']),
    ink: formatColor(look.page['--ink']),
    stops: look.stops.map(formatColor) as unknown as StageColors['stops'],
  };
}

function paintPage(look: Look, fading: boolean): void {
  const root = document.documentElement;
  for (const name of PAGE_VAR_NAMES) {
    // The background always comes from here, so page, canvases and browser bars share one exact
    // colour. The rest only needs overriding while it is between two palettes.
    if (fading || name === '--bg') root.style.setProperty(name, formatColor(look.page[name]));
    else root.style.removeProperty(name);
  }
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', formatColor(look.page['--bg']));
}

/**
 * Colours for the stage and page. With `fade`, a new palette flows in from whatever is on
 * screen, colour by colour; otherwise it applies at once.
 */
export function usePaletteColors(id: PaletteId, mode: ColorMode, fade: boolean): StageColors {
  const target = useMemo(() => createLook(id, mode), [id, mode]);
  const [colors, setColors] = useState(() => toStageColors(target));
  const shownRef = useRef(target);
  const fadeRef = useRef(fade);
  fadeRef.current = fade;

  useLayoutEffect(() => {
    const show = (look: Look, fading: boolean) => {
      shownRef.current = look;
      paintPage(look, fading);
      setColors(toStageColors(look));
    };

    const from = shownRef.current;
    if (from === target || !fadeRef.current || from.mode !== mode || document.hidden) {
      show(target, false);
      return;
    }

    paintPage(from, true);
    const startedAt = performance.now();
    let steppedAt = startedAt;
    let raf = 0;
    const step = (now: number) => {
      const t = (now - startedAt) / PALETTE_FADE_MS;
      if (t >= 1) {
        show(target, false);
        return;
      }
      if (now - steppedAt >= STEP_MS) {
        steppedAt = now;
        show(mixLooks(from, target, 0.5 - 0.5 * Math.cos(Math.PI * Math.max(0, t))), true);
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target, mode]);

  return colors;
}
