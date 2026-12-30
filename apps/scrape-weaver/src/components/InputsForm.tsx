import { useId } from "react";

/** A form generated from a definition's `inputs` JSON Schema. */

export interface InputProperty {
  type?: string | string[];
  description?: string;
  enum?: unknown[];
  default?: unknown;
  format?: string;
}

export interface InputsSchema {
  properties?: Record<string, InputProperty>;
  required?: string[];
}

export type InputValues = Record<string, string | boolean>;

function primaryType(property: InputProperty): string | undefined {
  return Array.isArray(property.type) ? property.type.find((t) => t !== "null") : property.type;
}

/** Editor values for a set of inputs (e.g. `exampleInputs`). */
export function toValues(
  schema: InputsSchema | undefined,
  inputs: Record<string, unknown> | undefined,
): InputValues {
  const values: InputValues = {};
  for (const [name, property] of Object.entries(schema?.properties ?? {})) {
    const value = inputs?.[name];
    if (value === undefined) continue;
    if (primaryType(property) === "boolean" && typeof value === "boolean") values[name] = value;
    else values[name] = typeof value === "string" ? value : JSON.stringify(value);
  }
  // Inputs the schema does not declare (or no schema at all) still round-trip.
  for (const [name, value] of Object.entries(inputs ?? {})) {
    if (!(name in values)) values[name] = typeof value === "string" ? value : JSON.stringify(value);
  }
  return values;
}

interface DeclaredInputs {
  inputs?: InputsSchema;
  exampleInputs?: Record<string, unknown>;
}

/**
 * Editor values after the definition changed: they follow its examples and
 * drop inputs it no longer has, but keep what was typed over an example.
 */
export function followExamples(
  values: InputValues,
  before: DeclaredInputs,
  after: DeclaredInputs,
): InputValues {
  const old = toValues(before.inputs, before.exampleInputs);
  const next = toValues(after.inputs, after.exampleInputs);
  const has = (definition: DeclaredInputs, examples: InputValues, name: string) =>
    Object.hasOwn(definition.inputs?.properties ?? {}, name) || Object.hasOwn(examples, name);
  for (const [name, value] of Object.entries(values)) {
    const typed = value !== old[name];
    if (typed && (has(after, next, name) || !has(before, old, name))) next[name] = value;
  }
  return next;
}

/** Inputs to send: blanks are left out, numbers and JSON are parsed. */
export function fromValues(
  schema: InputsSchema | undefined,
  values: InputValues,
): Record<string, unknown> {
  const inputs: Record<string, unknown> = {};
  for (const [name, raw] of Object.entries(values)) {
    if (typeof raw === "boolean") {
      inputs[name] = raw;
      continue;
    }
    if (raw === "") continue;
    const type = primaryType(schema?.properties?.[name] ?? {});
    if (type === "string") inputs[name] = raw;
    else if (
      (type === "number" || type === "integer") &&
      raw.trim() !== "" &&
      !Number.isNaN(Number(raw))
    ) {
      inputs[name] = Number(raw);
    } else {
      try {
        inputs[name] =
          type === undefined && !/^[[{"\d-]|^(true|false|null)$/.test(raw.trim())
            ? raw
            : JSON.parse(raw);
      } catch {
        inputs[name] = raw;
      }
    }
  }
  return inputs;
}

export function InputsForm({
  schema,
  values,
  onChange,
}: {
  schema: InputsSchema | undefined;
  values: InputValues;
  onChange: (values: InputValues) => void;
}) {
  // The Studio stays mounted behind other pages, so two of these forms can exist at once.
  const formId = useId();
  const properties = Object.entries(schema?.properties ?? {});
  const required = new Set(schema?.required ?? []);
  if (properties.length === 0) {
    return <p className="muted small-text">This definition declares no inputs.</p>;
  }
  const set = (name: string, value: string | boolean) => onChange({ ...values, [name]: value });

  return (
    <div className="inputs-form">
      {properties
        .sort(([a], [b]) => Number(required.has(b)) - Number(required.has(a)))
        .map(([name, property]) => {
          const type = primaryType(property);
          const value = values[name];
          const id = `${formId}-${name}`;
          return (
            <div className="field" key={name}>
              <label htmlFor={id}>
                <code>{name}</code>
                {required.has(name) && <span className="required">required</span>}
                <span className="muted type">{type ?? "any"}</span>
              </label>
              {type === "boolean" ? (
                <input
                  id={id}
                  type="checkbox"
                  checked={value === true}
                  onChange={(e) => set(name, e.target.checked)}
                />
              ) : property.enum ? (
                <select
                  id={id}
                  value={String(value ?? "")}
                  onChange={(e) => set(name, e.target.value)}
                >
                  <option value="">—</option>
                  {property.enum.map((option) => (
                    <option key={String(option)} value={String(option)}>
                      {String(option)}
                    </option>
                  ))}
                </select>
              ) : type === "object" || type === "array" ? (
                <textarea
                  id={id}
                  rows={3}
                  spellCheck={false}
                  placeholder={type === "array" ? "[ … ]" : "{ … }"}
                  value={String(value ?? "")}
                  onChange={(e) => set(name, e.target.value)}
                />
              ) : (
                <input
                  id={id}
                  type={type === "number" || type === "integer" ? "number" : "text"}
                  spellCheck={false}
                  placeholder={
                    property.default !== undefined
                      ? `default: ${JSON.stringify(property.default)}`
                      : ""
                  }
                  value={String(value ?? "")}
                  onChange={(e) => set(name, e.target.value)}
                />
              )}
              {property.description && (
                <span className="muted small-text">{property.description}</span>
              )}
            </div>
          );
        })}
    </div>
  );
}
