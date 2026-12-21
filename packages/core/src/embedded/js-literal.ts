/**
 * Safe conversion of JavaScript expressions to data, without evaluation.
 *
 * The expression is parsed with acorn and only literal-shaped syntax is
 * converted: object/array/string/number/boolean/null literals, template
 * literals without substitutions, unary minus/plus/not, `undefined`, `NaN`,
 * `Infinity`, `void 0`, string concatenation, `JSON.parse("<literal>")`,
 * `new Date(<literal>)` (as an ISO string), `Object.freeze(<literal>)`, and
 * literal-only IIFEs such as Nuxt 2's
 * `(function(a,b){return {x:a}}("foo",1))`. Anything else (function values,
 * identifiers, calls) becomes `undefined` inside containers, and makes a
 * top-level conversion fail.
 */
import { parse, parseExpressionAt, type Node } from "acorn";
import { isValidTime, toIsoDate, utcFromParts } from "../extract/dates.ts";
import { setOwn, UNSAFE_KEYS } from "../formats/safe.ts";
import { parseJsonValue } from "./json-repair.ts";

/** Longest string that concatenation or template literals may build (guards against blow-up). */
const MAX_BUILT_STRING = 10_000_000;

const ACORN_OPTIONS = {
  ecmaVersion: "latest",
  sourceType: "script",
  allowReturnOutsideFunction: true,
  allowHashBang: true,
} as const;

/** Thrown when a JavaScript expression is not a convertible literal. */
export class UnsupportedLiteralError extends Error {
  override name = "UnsupportedLiteralError";
}

const UNSUPPORTED = Symbol("unsupported");

type Scope = ReadonlyMap<string, unknown>;

/** Parses JavaScript source containing a single expression and converts it to data. */
export function parseJsLiteral(source: string): unknown {
  const node = parseExpressionAt(source, 0, ACORN_OPTIONS);
  return convertTopLevel(node as AnyNode);
}

/** Converts the expression starting at `offset` in `source`. */
export function parseJsLiteralAt(source: string, offset: number): unknown {
  const node = parseExpressionAt(source, offset, ACORN_OPTIONS);
  return convertTopLevel(node as AnyNode);
}

function convertTopLevel(node: AnyNode): unknown {
  const value = convert(node, new Map());
  if (value === UNSUPPORTED) {
    throw new UnsupportedLiteralError(`Unsupported JavaScript expression: ${node.type}`);
  }
  return value;
}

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
export function findScriptAssignments(
  script: string,
  accept: (name: string) => boolean,
): ScriptAssignment[] {
  return scanScript(script, { assignment: accept }).assignments;
}

/** A call expression found in a script. */
export interface ScriptCall {
  /** Canonical callee with `window.`/`self.`/`globalThis.` removed, e.g. `dataLayer.push`. */
  callee: string;
  /** Converted arguments; a non-literal argument (identifier, function, ...) is `null`. */
  args: unknown[];
  /** Whether each argument was literal-convertible. */
  literal: boolean[];
}

/** What {@link scanScript} looks for. */
export interface ScanOptions {
  /** Accepts canonical assignment targets; assignments are not collected when omitted. */
  assignment?: (name: string) => boolean;
  /**
   * Accepts calls by canonical callee and the canonical dotted names of their
   * arguments (`undefined` for arguments that are not plain names); calls are
   * not collected when omitted. Arguments are converted only for accepted calls.
   */
  call?: (callee: string, argumentNames: readonly (string | undefined)[]) => boolean;
}

/**
 * Finds assignments and calls in one parse of `script`. Assignments behave as
 * in {@link findScriptAssignments}; calls are reported in source order, nested
 * calls included (inside functions and IIFEs too). Calls are not found in
 * scripts acorn cannot parse.
 */
export function scanScript(
  script: string,
  options: ScanOptions,
): { assignments: ScriptAssignment[]; calls: ScriptCall[] } {
  const acceptAssignment = options.assignment;
  const acceptCall = options.call;
  const program = parseProgram(script);
  if (!program) {
    return {
      assignments: acceptAssignment ? findAssignmentsByScanning(script, acceptAssignment) : [],
      calls: [],
    };
  }

  const assignments: (ScriptAssignment & { start: number })[] = [];
  const calls: (ScriptCall & { start: number })[] = [];
  walk(program, (node) => {
    if (acceptAssignment) {
      if (node.type === "AssignmentExpression" && node.operator === "=") {
        const name = targetName(node.left);
        if (name && acceptAssignment(name)) pushConverted(assignments, name, node.right);
        return;
      }
      if (node.type === "VariableDeclarator" && node.init && node.id.type === "Identifier") {
        const name = node.id.name as string;
        if (acceptAssignment(name)) pushConverted(assignments, name, node.init);
        return;
      }
    }
    if (acceptCall && node.type === "CallExpression") {
      const callee = targetName(node.callee);
      if (!callee) return;
      const argNodes = node.arguments as AnyNode[];
      const names = argNodes.map((arg) =>
        arg.type === "SpreadElement" ? undefined : targetName(arg),
      );
      if (!acceptCall(callee, names)) return;
      const args: unknown[] = [];
      const literal: boolean[] = [];
      try {
        for (const arg of argNodes) {
          const value = arg.type === "SpreadElement" ? UNSUPPORTED : convert(arg, new Map());
          literal.push(value !== UNSUPPORTED);
          args.push(value === UNSUPPORTED || value === undefined ? null : value);
        }
      } catch {
        // Pathological input (deep nesting, huge strings): skip this call.
        return;
      }
      calls.push({ callee, args, literal, start: node.start });
    }
  });
  const bySource = (a: { start: number }, b: { start: number }) => a.start - b.start;
  return {
    assignments: assignments.sort(bySource).map(({ name, value }) => ({ name, value })),
    calls: calls.sort(bySource).map(({ callee, args, literal }) => ({ callee, args, literal })),
  };
}

/** Finds string-literal arguments of calls to `callee` (e.g. `self.__next_f.push`). */
export function findCallArguments(script: string, callee: string): unknown[][] {
  const results: unknown[][] = [];
  if (!script.includes(callee.split(".").at(-1)!)) return results;

  const program = parseProgram(script);
  if (!program) return results;

  walk(program, (node) => {
    if (node.type !== "CallExpression") return;
    if (dottedName(node.callee) !== callee) return;
    try {
      results.push(
        node.arguments.map((arg: AnyNode) => convert(arg, new Map())).map(unwrapUnsupported),
      );
    } catch {
      // Pathological input (deep nesting, huge strings): skip this call.
    }
  });
  return results;
}

/** Parses a classic script, falling back to a module (`<script type="module">` with `import`). */
function parseProgram(script: string): AnyNode | undefined {
  try {
    return parse(script, ACORN_OPTIONS) as unknown as AnyNode;
  } catch {
    try {
      return parse(script, { ...ACORN_OPTIONS, sourceType: "module" }) as unknown as AnyNode;
    } catch {
      return undefined;
    }
  }
}

function unwrapUnsupported(value: unknown): unknown {
  return value === UNSUPPORTED ? undefined : value;
}

function pushConverted(
  results: (ScriptAssignment & { start: number })[],
  name: string,
  node: AnyNode,
): void {
  let value: unknown;
  try {
    value = convert(node, new Map());
  } catch {
    // Pathological input (e.g. exponential string building, deep nesting): skip it.
    return;
  }
  if (value !== UNSUPPORTED && value !== undefined)
    results.push({ name, value, start: node.start });
}

/** Fallback for scripts acorn cannot parse: locate `name =` and parse the expression after it. */
function findAssignmentsByScanning(
  script: string,
  accept: (name: string) => boolean,
): ScriptAssignment[] {
  const results: ScriptAssignment[] = [];
  const pattern =
    /(?:\b(?:window|self|globalThis)\s*(?:\.\s*|\[\s*["']))?([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)["']?\s*\]?\s*=(?![=>])/g;
  for (const match of script.matchAll(pattern)) {
    const name = match[1]!;
    if (!accept(name)) continue;
    try {
      const value = parseJsLiteralAt(script, match.index + match[0].length);
      if (value !== undefined) results.push({ name, value });
    } catch {
      // Not a literal; skip.
    }
  }
  return results;
}

const GLOBAL_OBJECTS = new Set(["window", "self", "globalThis", "global"]);

function targetName(node: AnyNode): string | undefined {
  const name = dottedName(node);
  if (!name) return undefined;
  const [head, ...rest] = name.split(".");
  return GLOBAL_OBJECTS.has(head!) && rest.length > 0 ? rest.join(".") : name;
}

function dottedName(node: AnyNode): string | undefined {
  if (node.type === "Identifier") return node.name;
  if (node.type === "ThisExpression") return "this";
  if (node.type === "MemberExpression") {
    const object = dottedName(node.object);
    if (!object) return undefined;
    let property: string | undefined;
    if (!node.computed && node.property.type === "Identifier") property = node.property.name;
    else if (
      node.computed &&
      node.property.type === "Literal" &&
      typeof node.property.value === "string"
    )
      property = node.property.value;
    return property === undefined ? undefined : `${object}.${property}`;
  }
  return undefined;
}

function convert(node: AnyNode, scope: Scope): unknown {
  switch (node.type) {
    case "Literal":
      if (node.regex) return `/${node.regex.pattern}/${node.regex.flags}`;
      if (typeof node.bigint === "string") return node.bigint;
      return node.value;

    case "TemplateLiteral":
      if (node.expressions.length > 0) {
        const parts: string[] = [];
        for (let index = 0; index < node.quasis.length; index++) {
          parts.push(node.quasis[index].value.cooked ?? "");
          if (index < node.expressions.length) {
            const value = convert(node.expressions[index], scope);
            if (value === UNSUPPORTED || (typeof value === "object" && value !== null))
              return UNSUPPORTED;
            parts.push(String(value));
          }
        }
        const joined = parts.join("");
        return joined.length > MAX_BUILT_STRING ? UNSUPPORTED : joined;
      }
      return node.quasis.map((quasi: AnyNode) => quasi.value.cooked ?? "").join("");

    case "ArrayExpression":
      return node.elements.map((element: AnyNode | null) => {
        if (element === null) return undefined;
        if (element.type === "SpreadElement") return undefined;
        return unwrapUnsupported(convert(element, scope));
      });

    case "ObjectExpression": {
      const object: Record<string, unknown> = {};
      for (const property of node.properties) {
        if (property.type === "SpreadElement") {
          const spread = convert(property.argument, scope);
          if (spread !== UNSUPPORTED && spread && typeof spread === "object")
            Object.assign(object, spread);
          continue;
        }
        if (property.kind !== "init" || property.method) continue;
        const key = propertyKey(property, scope);
        if (key === undefined) continue;
        const value = unwrapUnsupported(convert(property.value, scope));
        if (value !== undefined) setOwn(object, key, value);
      }
      return object;
    }

    case "Identifier":
      if (scope.has(node.name)) return scope.get(node.name);
      if (node.name === "undefined") return undefined;
      if (node.name === "NaN") return Number.NaN;
      if (node.name === "Infinity") return Number.POSITIVE_INFINITY;
      return UNSUPPORTED;

    case "UnaryExpression": {
      if (node.operator === "void") return undefined;
      const argument = convert(node.argument, scope);
      if (argument === UNSUPPORTED) return UNSUPPORTED;
      if (node.operator === "-") return typeof argument === "number" ? -argument : UNSUPPORTED;
      if (node.operator === "+") {
        // Only primitives: `+{ valueOf: ... }` would call into page-controlled objects.
        if (!isPrimitive(argument)) return UNSUPPORTED;
        return typeof argument === "number" ? argument : Number(argument);
      }
      if (node.operator === "!") return !argument;
      return UNSUPPORTED;
    }

    case "BinaryExpression": {
      if (node.operator !== "+") return UNSUPPORTED;
      const left = convert(node.left, scope);
      const right = convert(node.right, scope);
      if (typeof left === "string" || typeof right === "string") {
        if (!isPrimitive(left) || !isPrimitive(right)) return UNSUPPORTED;
        const leftText = String(left);
        const rightText = String(right);
        if (leftText.length + rightText.length > MAX_BUILT_STRING) return UNSUPPORTED;
        return leftText + rightText;
      }
      return typeof left === "number" && typeof right === "number" ? left + right : UNSUPPORTED;
    }

    case "ParenthesizedExpression":
      return convert(node.expression, scope);

    case "SequenceExpression":
      return convert(node.expressions.at(-1), scope);

    case "NewExpression":
      if (node.callee.type === "Identifier" && node.callee.name === "Date") {
        const args = node.arguments.map((arg: AnyNode) => convert(arg, scope));
        if (args.some((arg: unknown) => arg === UNSUPPORTED)) return UNSUPPORTED;
        let iso: string | undefined;
        if (args.length === 1 && typeof args[0] === "number") {
          // new Date(ms): exact epoch milliseconds.
          iso = isValidTime(args[0]) ? new Date(args[0]).toISOString() : undefined;
        } else if (args.length === 1 && typeof args[0] === "string") {
          iso = toIsoDate(args[0]);
        } else if (args.length > 1 && args.every((arg: unknown) => typeof arg === "number")) {
          // new Date(y, m, ...) is local time in JS; use UTC so results do not depend on the host.
          iso = utcFromParts(args as number[]);
        }
        return iso ?? UNSUPPORTED;
      }
      return UNSUPPORTED;

    case "CallExpression":
      return convertCall(node, scope);

    default:
      return UNSUPPORTED;
  }
}

function convertCall(node: AnyNode, scope: Scope): unknown {
  const callee = dottedName(node.callee);
  const args = node.arguments as AnyNode[];

  if (callee === "JSON.parse" && args.length >= 1) {
    const text = convert(args[0]!, scope);
    if (typeof text !== "string") return UNSUPPORTED;
    try {
      return parseJsonValue(text);
    } catch {
      return UNSUPPORTED;
    }
  }

  if ((callee === "Object.freeze" || callee === "Object.seal") && args.length === 1) {
    return convert(args[0]!, scope);
  }

  // Literal-only IIFE: (function(a, b) { …; return EXPR })(lit, lit)
  const fn = unwrapParens(node.callee);
  if (fn.type === "FunctionExpression" || fn.type === "ArrowFunctionExpression") {
    return convertIife(fn, args, scope);
  }

  return UNSUPPORTED;
}

function convertIife(fn: AnyNode, args: AnyNode[], scope: Scope): unknown {
  const local = new Map(scope);
  fn.params.forEach((param: AnyNode, index: number) => {
    if (param.type !== "Identifier") return;
    const arg = args[index];
    local.set(param.name, arg ? unwrapUnsupported(convert(arg, scope)) : undefined);
  });

  if (fn.body.type !== "BlockStatement") return convert(fn.body, local);

  for (const statement of fn.body.body as AnyNode[]) {
    if (statement.type === "ReturnStatement") {
      return statement.argument ? convert(statement.argument, local) : undefined;
    }
    // Support simple `param.key = literal;` mutations used by some serializers.
    if (statement.type === "ExpressionStatement") {
      const expression = statement.expression;
      const assignments =
        expression.type === "SequenceExpression" ? expression.expressions : [expression];
      for (const assignment of assignments as AnyNode[]) {
        if (assignment.type !== "AssignmentExpression" || assignment.operator !== "=") continue;
        applyMutation(assignment.left, unwrapUnsupported(convert(assignment.right, local)), local);
      }
      continue;
    }
    if (statement.type === "VariableDeclaration") {
      for (const declarator of statement.declarations as AnyNode[]) {
        if (declarator.id.type === "Identifier") {
          local.set(
            declarator.id.name,
            declarator.init ? unwrapUnsupported(convert(declarator.init, local)) : undefined,
          );
        }
      }
      continue;
    }
    return UNSUPPORTED;
  }
  return undefined;
}

function applyMutation(target: AnyNode, value: unknown, scope: Map<string, unknown>): void {
  if (target.type !== "MemberExpression") return;
  const object = convertTarget(target.object, scope);
  if (!object || typeof object !== "object") return;
  const key = target.computed ? convert(target.property, scope) : target.property.name;
  if (typeof key !== "string" && typeof key !== "number") return;
  // Never write through prototype machinery (`a.__proto__.x = 1`).
  if (UNSAFE_KEYS.has(String(key))) return;
  setOwn(object as Record<string, unknown>, String(key), value);
}

function convertTarget(node: AnyNode, scope: Map<string, unknown>): unknown {
  if (node.type === "Identifier") return scope.get(node.name);
  if (node.type === "MemberExpression") {
    const object = convertTarget(node.object, scope);
    if (!object || typeof object !== "object") return undefined;
    const key = node.computed ? convert(node.property, scope) : node.property.name;
    if (typeof key !== "string" && typeof key !== "number") return undefined;
    // Only own data properties: never reach prototypes or inherited members.
    if (UNSAFE_KEYS.has(String(key)) || !Object.hasOwn(object, String(key))) return undefined;
    return (object as Record<string, unknown>)[String(key)];
  }
  return undefined;
}

function propertyKey(property: AnyNode, scope: Scope): string | undefined {
  if (property.computed) {
    const key = convert(property.key, scope);
    return typeof key === "string" || typeof key === "number" ? String(key) : undefined;
  }
  if (property.key.type === "Identifier") return property.key.name;
  if (property.key.type === "Literal") return String(property.key.value);
  return undefined;
}

function unwrapParens(node: AnyNode): AnyNode {
  return node.type === "ParenthesizedExpression" ? unwrapParens(node.expression) : node;
}

function isPrimitive(value: unknown): boolean {
  return value === null || ["string", "number", "boolean", "undefined"].includes(typeof value);
}

// acorn's ESTree node types are loose; treat nodes structurally.
// oxlint-disable-next-line no-explicit-any
type AnyNode = Node & Record<string, any>;

function walk(node: AnyNode, visit: (node: AnyNode) => void): void {
  const stack: AnyNode[] = [node];
  while (stack.length > 0) {
    const current = stack.pop()!;
    visit(current);
    for (const key in current) {
      if (key === "type" || key === "start" || key === "end" || key === "loc") continue;
      const child = current[key];
      if (Array.isArray(child)) {
        for (let index = child.length - 1; index >= 0; index--) {
          const item = child[index];
          if (item && typeof item.type === "string") stack.push(item);
        }
      } else if (child && typeof child === "object" && typeof child.type === "string") {
        stack.push(child);
      }
    }
  }
}
