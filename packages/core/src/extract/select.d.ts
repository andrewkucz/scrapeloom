import type { FlightPayload } from "../rsc/flight.ts";
import type { RscSelector } from "../types/definition.ts";
import type { Scope } from "./scope.ts";
/**
 * Picks candidates: with `match`, those for which the JSONata predicate is
 * truthy (evaluated with the candidate as `$`). Returns the first (or, with
 * `all`, every) selected candidate; `undefined`/`[]` when none.
 */
export declare function selectCandidates(
  values: readonly unknown[],
  match: string | undefined,
  all: boolean | undefined,
  scope: Scope,
): Promise<unknown>;
/** Applies an {@link RscSelector} to a normalized Flight payload. */
export declare function selectRsc(
  payload: FlightPayload,
  selector: RscSelector,
  scope: Scope,
): Promise<unknown>;
