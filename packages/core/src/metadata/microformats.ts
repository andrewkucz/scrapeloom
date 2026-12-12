/**
 * Microformats2 (https://microformats.org/wiki/microformats2-parsing) via
 * `microformats-parser`, which implements the parsing spec including
 * backcompat for classic microformats (hCard, hEntry, hReview, ...).
 */
import { mf2 } from "microformats-parser";

export interface MicroformatsResult {
  items: MicroformatItem[];
  rels: Record<string, string[]>;
  "rel-urls": Record<string, { rels: string[]; text?: string; [key: string]: unknown }>;
}

export interface MicroformatItem {
  type: string[];
  id?: string;
  value?: unknown;
  properties: Record<string, unknown[]>;
  children?: MicroformatItem[];
}

export function extractMicroformats(html: string, baseUrl: string): MicroformatsResult {
  return mf2(html, { baseUrl: baseUrl || "about:blank" }) as unknown as MicroformatsResult;
}
