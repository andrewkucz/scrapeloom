import { createContext, useContext } from "react";
import type { DefinitionFormat } from "../../../server/types.ts";
import type { BuilderIssue, FieldResult, ResultPath } from "../../lib/builder.ts";
import type { Edit, JsonObject, Path } from "../../lib/textEdits.ts";

export interface EditOptions {
  /** Edits in a row with the same key are undone together (typing in one box). */
  key?: string;
  /** Says what happened, with a way to undo it. For edits that remove something. */
  notice?: string;
}

/** Where the page picker starts, when something was found on the page before opening it. */
export interface PickStart {
  /** Text to search for. */
  search: string;
  /** The element to have picked, and what to take from it (as in `builder.ts`). */
  selector?: string;
  take?: string;
}

/** What to open the page picker for: new fields in a part, or the selector of an extractor. */
export type PickRequest = { scope: Path; start?: PickStart } | { target: Path; label: string };

export interface BuilderState {
  definition: JsonObject;
  format: DefinitionFormat;
  issues: readonly BuilderIssue[];
  /** Changes the text. `false` when the edit could not be made. */
  edit: (edits: readonly Edit[], options?: EditOptions) => boolean;
  /** What the last run found for the field at `path`, while it is still up to date. */
  resultOf: (path: Path, result: ResultPath) => FieldResult | undefined;
  /** A pointer to bring into view, opening the parts around it. */
  reveal: { pointer: string } | null;
  /** Opens the page the scraper reads, to pick from it. */
  pick: (request: PickRequest) => void;
}

export const BuilderContext = createContext<BuilderState | null>(null);

export function useBuilder(): BuilderState {
  const state = useContext(BuilderContext);
  if (!state) throw new Error("useBuilder() needs a BuilderContext");
  return state;
}
