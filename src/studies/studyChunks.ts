import type { ComponentType } from 'react';
import type { StudyId } from './studies';

interface StudyChunk<Props> {
  /** Set once the study's code has arrived */
  Component: ComponentType<Props> | null;
  load: () => Promise<void>;
}

/** Like React.lazy, but we can tell whether the code is here, so a loaded study shows no loader */
function studyChunk<Props>(load: () => Promise<ComponentType<Props>>): StudyChunk<Props> {
  let pending: Promise<void> | null = null;
  const chunk: StudyChunk<Props> = {
    Component: null,
    load: () => {
      pending ??= load().then(
        (Component) => {
          chunk.Component = Component;
        },
        (error: unknown) => {
          // Let the next call try again
          pending = null;
          throw error;
        }
      );
      return pending;
    },
  };
  return chunk;
}

export const horizonChunk = studyChunk(() => import('./Study03Horizon').then((m) => m.Study03Horizon));
export const sculptureChunk = studyChunk(() => import('./Study04Sculpture').then((m) => m.Study04Sculpture));
export const corridorChunk = studyChunk(() => import('./Study05Corridor').then((m) => m.Study05Corridor));
export const ribbonChunk = studyChunk(() => import('./Study06Ribbon').then((m) => m.Study06Ribbon));

/** Shutter and Membrane are part of the main bundle, so they are always ready */
const CHUNKS: Partial<Record<StudyId, { Component: unknown; load: () => Promise<void> }>> = {
  corridor: corridorChunk,
  ribbon: ribbonChunk,
  sculpture: sculptureChunk,
  cylinder: corridorChunk,
  horizon: horizonChunk,
};

export function isStudyLoaded(id: StudyId): boolean {
  const chunk = CHUNKS[id];
  return !chunk || chunk.Component !== null;
}

export async function loadStudy(id: StudyId): Promise<void> {
  await CHUNKS[id]?.load();
}

/** Fetches every other study in the background, so switching to one is instant */
export function preloadStudies(): void {
  for (const chunk of Object.values(CHUNKS)) {
    // A failed download is retried when the study is opened
    chunk.load().catch(() => {});
  }
}
