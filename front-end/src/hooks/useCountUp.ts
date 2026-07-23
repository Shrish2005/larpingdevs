import { useEffect, useRef, useState } from 'react';

export function useCountUp(target: number, durationMs = 600, resetKey?: string | number): number {
  const [value, setValue] = useState(target);
  const fromRef = useRef(target);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    const from = resetKey !== undefined ? 0 : fromRef.current;
    const startedAt = Date.now();

    // setTimeout instead of requestAnimationFrame: rAF is fully paused by
    // browsers when the tab isn't visible/composited, which would freeze
    // stat tiles mid-count during a live presentation.
    const tick = () => {
      const pct = Math.min(1, (Date.now() - startedAt) / durationMs);
      const eased = 1 - Math.pow(1 - pct, 3);
      setValue(from + (target - from) * eased);
      if (pct < 1) {
        timerRef.current = setTimeout(tick, 30);
      } else {
        fromRef.current = target;
      }
    };

    tick();
    return () => clearTimeout(timerRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target, durationMs, resetKey]);

  return value;
}
