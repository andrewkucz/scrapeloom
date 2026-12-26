import { useQuery } from "@tanstack/react-query";
import type { AiStatus } from "../../server/types.ts";
import { request } from "../api.ts";

export const fetchAiStatus = () => request<AiStatus>("GET", "ai");

/** Whether AI generation is set up, and how many generations are left today. */
export function useAiStatus() {
  return useQuery({ queryKey: ["ai-status"], queryFn: fetchAiStatus, staleTime: 30_000 });
}
