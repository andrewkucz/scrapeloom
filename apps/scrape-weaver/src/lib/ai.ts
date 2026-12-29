import { useQuery } from "@tanstack/react-query";
import type { AiStatus } from "../../server/types.ts";
import { request } from "../api.ts";

export const fetchAiStatus = () => request<AiStatus>("GET", "ai");

export const AI_STATUS_KEY = ["ai-status"];

/** Whether AI generation is set up, and how many generations are left today. */
export function useAiStatus() {
  return useQuery({ queryKey: AI_STATUS_KEY, queryFn: fetchAiStatus, staleTime: 30_000 });
}

export interface AiState {
  enabled: boolean;
  model: string | null;
  /** AI calls left today; null until known, or when AI is off. */
  left: number | null;
}

export function aiState(status: AiStatus | undefined): AiState {
  if (!status?.enabled) return { enabled: false, model: null, left: null };
  return {
    enabled: true,
    model: status.model,
    left: Math.max(0, status.dailyLimit - status.usedToday),
  };
}

/** What a view needs to offer AI. `loading` is true until the server has answered. */
export function useAi(): AiState & { loading: boolean } {
  const status = useAiStatus();
  return { ...aiState(status.data), loading: status.isPending };
}
