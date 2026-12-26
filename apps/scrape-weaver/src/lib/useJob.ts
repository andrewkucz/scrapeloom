import { useMutation } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ClientJobKind, JobIO, JobSnapshot } from "../../server/types.ts";
import { runJob } from "../api.ts";

/** What the UI shows while a job waits or runs. */
export interface JobProgress {
  job: JobSnapshot | null;
  /** Progress messages, oldest first. */
  log: { message: string; at: number; data?: unknown }[];
}

/**
 * `useMutation` for a queued job: `mutate(input)` submits it, `progress`
 * follows its queue position and steps, and `cancel()` (or a newer
 * `mutate`, or unmounting) cancels it on the server.
 */
export function useJob<K extends ClientJobKind>(
  kind: K,
  options: {
    onSuccess?: (result: JobIO[K]["result"], input: JobIO[K]["input"]) => void;
  } = {},
) {
  const [progress, setProgress] = useState<JobProgress | null>(null);
  const current = useRef<AbortController | null>(null);

  const mutation = useMutation({
    mutationFn: (input: JobIO[K]["input"]) => {
      current.current?.abort();
      const controller = new AbortController();
      current.current = controller;
      setProgress({ job: null, log: [] });
      return runJob(kind, input, {
        signal: controller.signal,
        onEvent: (event) => {
          if (current.current !== controller) return;
          setProgress((previous) => {
            const state = previous ?? { job: null, log: [] };
            if (event.type === "progress") {
              return { ...state, log: [...state.log, event] };
            }
            return { ...state, job: event.job };
          });
        },
      }).finally(() => {
        if (current.current === controller) current.current = null;
      });
    },
    ...(options.onSuccess ? { onSuccess: options.onSuccess } : {}),
  });

  const { reset } = mutation;
  const cancel = useCallback(() => {
    current.current?.abort();
    current.current = null;
    reset();
    setProgress(null);
  }, [reset]);

  useEffect(() => () => current.current?.abort(), []);

  return { ...mutation, progress, cancel };
}

export type JobMutation<K extends ClientJobKind> = ReturnType<typeof useJob<K>>;
