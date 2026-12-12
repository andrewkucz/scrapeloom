import type { FlightPayload } from "../rsc/flight.ts";
import type { RscSelector } from "../types/definition.ts";
import { isTruthy } from "./context.ts";
import { evaluateJsonata } from "./jsonata.ts";
import type { Scope } from "./scope.ts";

/**
 * Picks candidates: with `match`, those for which the JSONata predicate is
 * truthy (evaluated with the candidate as `$`). Returns the first (or, with
 * `all`, every) selected candidate; `undefined`/`[]` when none.
 */
export async function selectCandidates(
  values: readonly unknown[],
  match: string | undefined,
  all: boolean | undefined,
  scope: Scope,
): Promise<unknown> {
  const selected: unknown[] = [];
  for (const value of values) {
    if (match !== undefined && !isTruthy(await evaluateJsonata(match, value, scope))) continue;
    if (!all) return value;
    selected.push(value);
  }
  return all ? selected : undefined;
}

/** Applies an {@link RscSelector} to a normalized Flight payload. */
export async function selectRsc(
  payload: FlightPayload,
  selector: RscSelector,
  scope: Scope,
): Promise<unknown> {
  const select = selector.select ?? (selector.match ? "props" : "payload");
  switch (select) {
    case "root":
      return selector.match
        ? selectCandidates([payload.root], selector.match, selector.all, scope)
        : payload.root;
    case "chunks":
      return selector.match
        ? selectCandidates(Object.values(payload.chunks), selector.match, selector.all, scope)
        : payload.chunks;
    case "elements":
      return selector.match || selector.all
        ? selectCandidates(payload.elements, selector.match, selector.all, scope)
        : payload.elements;
    case "props":
      return selector.match || selector.all
        ? selectCandidates(payload.props, selector.match, selector.all, scope)
        : payload.props;
    default:
      return payload;
  }
}
