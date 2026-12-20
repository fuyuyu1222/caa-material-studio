import { useLayoutEffect, useRef } from 'react';
import type { DesignState } from '../types/design';
import type { XRDesignCallbacks } from './types';

// Only the client that started playback drives the pipeline. Peers display
// its progress and can pause it or take over with a new target.
export type FoldTarget = 0 | 0.5 | 1 | 'play' | 'remote' | null;

export function useSpatialFold(
  session: XRSession | null, state: DesignState, imported: boolean, target: FoldTarget,
  setTarget: (target: FoldTarget) => void, patch: Required<XRDesignCallbacks>['onPatchDesignState'],
) {
  const module = !imported && (state.module === 'origami' || state.module === 'kirigami') ? state.module : null;
  const progress = module ? state[module].foldProgress : 0;
  const latest = useRef(progress);
  useLayoutEffect(() => { latest.current = progress; }, [progress]);

  useLayoutEffect(() => {
    if (!module || target === null || target === 'remote') return;
    // Window frames may be suspended in an immersive session.
    const clock = session ?? window;
    let last = performance.now(), next = last + 50;
    let goal = target === 'play' ? (latest.current >= 1 ? 0 : 1) : target;
    let frame: number;
    const tick = (now: number) => {
      if (now >= next) {
        const step = Math.min(now - last, 125) * 0.0004;
        last = now;
        next = Math.max(next + 50, now + 25);
        const delta = goal - latest.current;
        const value = Math.abs(delta) <= step ? goal : latest.current + Math.sign(delta) * step;
        if (value !== latest.current) patch({ [module]: { foldProgress: value } });
        if (value === goal) {
          if (target !== 'play') { setTarget(null); return; }
          goal = 1 - goal;
        }
      }
      frame = clock.requestAnimationFrame(tick);
    };
    frame = clock.requestAnimationFrame(tick);
    return () => clock.cancelAnimationFrame(frame);
  }, [module, target, session, setTarget, patch]);

  return (action: string) => {
    if (!module) return;
    switch (action) {
      case 'origami:fold:play': setTarget(target === 'play' || target === 'remote' ? null : 'play'); break;
      case 'origami:fold:unfold': setTarget(0); break;
      case 'origami:fold:half': setTarget(0.5); break;
      case 'origami:fold:fold': setTarget(1); break;
      case 'origami:fold:step-':
      case 'origami:fold:step+': {
        setTarget(null);
        const value = progress + (action.endsWith('+') ? 0.1 : -0.1);
        patch({ [module]: { foldProgress: Math.min(1, Math.max(0, +value.toFixed(4))) } });
        break;
      }
    }
  };
}
