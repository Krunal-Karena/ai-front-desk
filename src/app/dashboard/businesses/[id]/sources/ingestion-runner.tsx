"use client";

import { useEffect, useRef } from "react";

/**
 * While a job is active, keeps calling the step action: one small step per call, then a
 * short pause. Each call re-renders the page (the action calls refresh()), so progress
 * shows live, and when the last job finishes the server stops rendering this component,
 * which ends the loop. Closing the tab simply pauses the work; the cron picks it up.
 */
export function IngestionRunner({ runStep }: { runStep: () => Promise<void> }) {
  // Every refresh passes a new `runStep` function. Keep the latest in a ref so the loop
  // below starts once on mount instead of being torn down and restarted on every render.
  const runStepRef = useRef(runStep);
  useEffect(() => {
    runStepRef.current = runStep;
  }, [runStep]);

  useEffect(() => {
    let stopped = false;
    void (async () => {
      while (!stopped) {
        try {
          await runStepRef.current();
        } catch {
          // A failed call (network blip, deploy) shouldn't end the loop; just wait longer.
          await sleep(5_000);
        }
        await sleep(1_000);
      }
    })();
    return () => {
      stopped = true;
    };
  }, []);

  return (
    <p className="text-sm text-blue-700 dark:text-blue-300" role="status">
      Ingesting… keep this page open to finish faster.
    </p>
  );
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
