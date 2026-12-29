import { useEffect, useState } from 'react';
import type { StudyId } from './studies';
import { isStudyLoaded, loadStudy, preloadStudies } from './studyChunks';

/** The bar runs this long at least, so it reads as a calm moment instead of a flicker */
const MIN_BAR_MS = 2200;
/** The last stretch to full, matching StageLoader */
const FINISH_MS = 300;
const RETRY_MS = 2000;

/** 'loaded': the study is here and can get ready unseen while the bar runs on */
export type LoadPhase = 'loading' | 'loaded' | 'finishing' | 'ready';

const wait = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

/** Says when a study can be shown. One that is already here is ready at once, with no bar. */
export function useStudyLoader(id: StudyId): LoadPhase {
  const initialPhase = (): LoadPhase => (isStudyLoaded(id) ? 'ready' : 'loading');
  const [state, setState] = useState(() => ({ id, phase: initialPhase() }));
  let current = state;
  if (state.id !== id) {
    current = { id, phase: initialPhase() };
    setState(current);
  }

  useEffect(() => {
    if (isStudyLoaded(id)) {
      setState({ id, phase: 'ready' });
      preloadStudies();
      return;
    }

    let cancelled = false;
    const run = async () => {
      const minimum = wait(MIN_BAR_MS);
      while (!cancelled && !isStudyLoaded(id)) {
        try {
          await loadStudy(id);
        } catch {
          await wait(RETRY_MS);
        }
      }
      if (cancelled) return;
      setState({ id, phase: 'loaded' });
      // The study on screen comes first, then the rest while the bar runs
      preloadStudies();
      await minimum;
      if (cancelled) return;
      setState({ id, phase: 'finishing' });
      await wait(FINISH_MS);
      if (!cancelled) setState({ id, phase: 'ready' });
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [id]);

  return current.phase;
}
