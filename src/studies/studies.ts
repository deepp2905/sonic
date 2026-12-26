export type StudyId = 'shutter' | 'membrane' | 'horizon' | 'sculpture' | 'corridor';

export type MembraneVariant =
  | 'dot-matrix'
  | 'sine-ribbon'
  | 'segmented-bars'
  | 'halftone-grid';

export const MEMBRANE_VARIANT_LABELS: Record<
  MembraneVariant,
  { label: string; medium: string }
> = {
  'dot-matrix': {
    label: 'DOT MATRIX',
    medium: 'DOT-MATRIX LED SPECTRUM',
  },
  'sine-ribbon': {
    label: 'SINE RIBBON',
    medium: 'PHASE-TWISTED SINE RIBBON',
  },
  'segmented-bars': {
    label: 'SEGMENTED',
    medium: 'SEGMENTED HARDWARE METER',
  },
  'halftone-grid': {
    label: 'HALFTONE',
    medium: 'OPTICAL HALFTONE MATRIX',
  },
};

export type CorridorShape = 'cube' | 'cylinder';

export const CORRIDOR_SHAPE_LABELS: Record<
  CorridorShape,
  { label: string; medium: string }
> = {
  cube: {
    label: 'CUBE',
    medium: 'NULL SIGNAL WIREFRAME PORTAL',
  },
  cylinder: {
    label: 'CYLINDER',
    medium: 'CYLINDRICAL WIREFRAME PORTAL',
  },
};

export interface StudyDefinition {
  index: number;
  code: string;
  id: StudyId;
  title: string;
  medium: string;
  stack: string;
  phaseTag: string;
  reference: string;
}

export const STUDIES: readonly StudyDefinition[] = [
  {
    index: 1,
    code: '01',
    id: 'shutter',
    title: '01 / SHUTTER',
    medium: 'FLUTED GLASS REFRACTION',
    stack: 'PURE CSS',
    phaseTag: 'PURE CSS · FLUTED LOUVERS',
    reference: 'Pin 1 · Optical Louvers',
  },
  {
    index: 2,
    code: '02',
    id: 'membrane',
    title: '02 / MEMBRANE',
    medium: 'DOT-MATRIX LED SPECTRUM',
    stack: 'MOTION',
    phaseTag: 'MOTION · SPRING MATRIX',
    reference: 'Pin 2 · Hardware Matrix',
  },
  {
    index: 3,
    code: '03',
    id: 'horizon',
    title: '03 / HORIZON',
    medium: 'BI-POLAR CATHEDRAL SPIRES',
    stack: 'GLSL',
    phaseTag: 'GLSL · BI-POLAR SHADER',
    reference: 'Pin 3 · Bi-Polar Horizon',
  },
  {
    index: 4,
    code: '04',
    id: 'sculpture',
    title: '04 / SCULPTURE',
    medium: 'CURL-NOISE STIPPLE CLOUD',
    stack: 'THREE.JS',
    phaseTag: 'THREE.JS · STIPPLE CLOUD',
    reference: 'Pin 4 · Stipple Field',
  },
  {
    index: 5,
    code: '05',
    id: 'corridor',
    title: '05 / CORRIDOR',
    medium: 'NULL SIGNAL WIREFRAME PORTAL',
    stack: 'THREE.JS',
    phaseTag: 'THREE.JS · WIREFRAME TUNNEL',
    reference: 'Pin 5 · Perspective Tunnel',
  },
] as const;

export function getStudyByIndex(index: number): StudyDefinition {
  const clamped = Math.max(1, Math.min(STUDIES.length, index));
  return STUDIES[clamped - 1];
}
