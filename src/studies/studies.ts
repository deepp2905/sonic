export type StudyId = 'shutter' | 'membrane' | 'horizon' | 'sculpture' | 'corridor';

export interface StudyDefinition {
  index: number;
  code: string;
  id: StudyId;
  title: string;
  medium: string;
  phaseTag: string;
  reference: string;
}

export const STUDIES: readonly StudyDefinition[] = [
  {
    index: 1,
    code: '01',
    id: 'shutter',
    title: '01 / SHUTTER',
    medium: 'PURE CSS',
    phaseTag: 'PHASE 3 · CSS LOUVERS READY',
    reference: 'Pin 1 · Optical Louvers',
  },
  {
    index: 2,
    code: '02',
    id: 'membrane',
    title: '02 / MEMBRANE',
    medium: 'MOTION',
    phaseTag: 'PHASE 3 · MOTION MATRIX READY',
    reference: 'Pin 2 · Hardware Matrix',
  },
  {
    index: 3,
    code: '03',
    id: 'horizon',
    title: '03 / HORIZON',
    medium: 'GLSL',
    phaseTag: 'PHASE 3 · GLSL SHADER READY',
    reference: 'Pin 3 · Bi-Polar Horizon',
  },
  {
    index: 4,
    code: '04',
    id: 'sculpture',
    title: '04 / SCULPTURE',
    medium: 'THREE.JS',
    phaseTag: 'PHASE 3 · THREE.JS READY',
    reference: 'Pin 4 · Stipple Field',
  },
  {
    index: 5,
    code: '05',
    id: 'corridor',
    title: '05 / CORRIDOR',
    medium: 'HYBRID',
    phaseTag: 'PHASE 4 · HYBRID READY',
    reference: 'Pin 5 · Perspective Tunnel',
  },
] as const;

export function getStudyByIndex(index: number): StudyDefinition {
  const clamped = Math.max(1, Math.min(STUDIES.length, index));
  return STUDIES[clamped - 1];
}
