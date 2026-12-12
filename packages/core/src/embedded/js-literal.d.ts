/** Thrown when a JavaScript expression is not a convertible literal. */
export declare class UnsupportedLiteralError extends Error {
  name: string;
}
/** Parses JavaScript source containing a single expression and converts it to data. */
export declare function parseJsLiteral(source: string): unknown;
/** Converts the expression starting at `offset` in `source`. */
export declare function parseJsLiteralAt(source: string, offset: number): unknown;
/** An assignment or declaration found in a script. */
export interface ScriptAssignment {
  /** Canonical target name with `window.`/`self.`/`globalThis.` removed, e.g. `__INITIAL_STATE__` or `App.state`. */
  name: string;
  value: unknown;
}
/**
 * Finds assignments (`window.X = …`, `X = …`, `var/let/const X = …`) in a
 * script and converts their right-hand sides. `accept` filters canonical
 * names before conversion. Unconvertible values are skipped.
 */
export declare function findScriptAssignments(
  script: string,
  accept: (name: string) => boolean,
): ScriptAssignment[];
/** Finds string-literal arguments of calls to `callee` (e.g. `self.__next_f.push`). */
export declare function findCallArguments(script: string, callee: string): unknown[][];
