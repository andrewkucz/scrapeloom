import { useMemo, useRef } from "react";
import type { RunRequest } from "../../../server/types.ts";
import { toText } from "../../lib/definitionText.ts";
import { probeDefinition, readProbe } from "../../lib/pick/scope.ts";
import type { JsonObject } from "../../lib/textEdits.ts";
import { useJob } from "../../lib/useJob.ts";

/** The inputs and headers a run would use. */
export type RunWith = Pick<RunRequest, "inputs" | "url" | "headers">;

/**
 * The page the definition reads, loaded as a run loads it. Kept while the
 * builder is open, so opening the picker again does not request it again.
 */
export function usePickerPage(definition: JsonObject | null, runWith: RunWith) {
  const job = useJob("run");
  const request = useMemo((): RunRequest | null => {
    const probe = definition && probeDefinition(definition);
    return probe && { text: toText(probe, "json"), format: "json", trace: false, ...runWith };
  }, [definition, runWith]);
  const key = JSON.stringify(request);
  const requested = useRef<string | null>(null);
  const current = requested.current === key;
  const data = job.data?.report.data;
  const page = useMemo(() => (data === undefined ? null : readProbe(data)), [data]);
  const { mutate } = job;
  return {
    key,
    /** The page, when it is the one this definition reads now. */
    page: current ? page : null,
    empty: current && job.isSuccess && !page,
    error: current && job.isError ? job.error : null,
    pending: job.isPending,
    progress: job.progress,
    cancel: job.cancel,
    load: ({ again = false } = {}) => {
      if (!request || (requested.current === key && !again)) return;
      requested.current = key;
      mutate(request);
    },
  };
}
export type PickerPage = ReturnType<typeof usePickerPage>;
