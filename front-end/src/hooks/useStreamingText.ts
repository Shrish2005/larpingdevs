import { useEffect, useRef, useState } from 'react';

interface StreamOptions {
  text: string;
  /** ms to wait before the first character appears (network/plan roundtrip). */
  startDelayMs: number;
  /** total ms the streaming of `text` itself should take. */
  durationMs: number;
  /** bump to restart the stream even if text/delay/duration are unchanged. */
  runId: string | number;
}

interface StreamState {
  displayed: string;
  phaseDone: boolean;
  streaming: boolean;
}

export function useStreamingText({ text, startDelayMs, durationMs, runId }: StreamOptions): StreamState {
  const [displayed, setDisplayed] = useState('');
  const [phaseDone, setPhaseDone] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    setDisplayed('');
    setPhaseDone(false);
    setStreaming(false);
    clearTimeout(timerRef.current);

    const startedAt = Date.now();
    const delay = Math.max(0, startDelayMs);
    const dur = Math.max(50, durationMs);

    // setTimeout/Date.now() instead of requestAnimationFrame: rAF is fully
    // paused by browsers when the tab isn't visible/composited, which would
    // freeze the demo mid-presentation if the tab loses focus.
    const tick = () => {
      const elapsed = Date.now() - startedAt;
      if (elapsed < delay) {
        timerRef.current = setTimeout(tick, 40);
        return;
      }
      setStreaming(true);
      const streamElapsed = elapsed - delay;
      const pct = Math.min(1, streamElapsed / dur);
      const chars = Math.floor(pct * text.length);
      setDisplayed(text.slice(0, chars));

      if (pct >= 1) {
        setPhaseDone(true);
        setStreaming(false);
        return;
      }
      timerRef.current = setTimeout(tick, 40);
    };

    tick();
    return () => clearTimeout(timerRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, startDelayMs, durationMs, runId]);

  return { displayed, phaseDone, streaming };
}
