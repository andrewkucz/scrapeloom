import { type KeyboardEvent, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  addField,
  type ContextKind,
  describeExtractor,
  duplicateField,
  fieldNameProblem,
  type FieldResult,
  previewValue,
  reconcileIds,
  type ResultPath,
  toPointer,
} from "../../lib/builder.ts";
import { isObject, type JsonObject, type Path } from "../../lib/textEdits.ts";
import { canPickInto } from "../../lib/pick/scope.ts";
import { useReorder } from "../../lib/useReorder.ts";
import { CodePart, CodeToggle, PickIcon, TextBox, Toggle, useOpen } from "./controls.tsx";
import { useBuilder } from "./context.ts";
import { ExtractorLine, ExtractorOptions, OwnIssues } from "./ExtractorEditor.tsx";

let lastId = 0;
const nextId = () => ++lastId;

/** An id per name that survives renaming and moving it. */
export function useRowIds(names: readonly string[]) {
  const [rows, setRows] = useState(() => reconcileIds([], names, nextId));
  if (rows.length === names.length && rows.every((row, i) => row.name === names[i])) return rows;
  const next = reconcileIds(rows, names, nextId);
  setRows(next);
  return next;
}

/** The fields of an object: one row each, with options folded under it. */
export function FieldList({
  path,
  extractor,
  context,
  result,
}: {
  /** The extractor that has these `fields`. */
  path: Path;
  extractor: JsonObject;
  context: ContextKind;
  result: ResultPath | null;
}) {
  const { definition, edit, pick } = useBuilder();
  const pickable = useMemo(() => canPickInto(definition, path), [definition, toPointer(path)]);
  const fields = isObject(extractor.fields) ? extractor.fields : {};
  const names = Object.keys(fields);
  const rows = useRowIds(names);
  const [added, setAdded] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const items = useRef<HTMLUListElement>(null);
  /** Finds what to focus once the rows have changed: moving or removing one drops the focus. */
  const refocus = useRef<(() => HTMLElement | null | undefined) | null>(null);
  useLayoutEffect(() => {
    const target = refocus.current?.();
    refocus.current = null;
    target?.focus();
  }, [rows]);

  const add = () => {
    const next = addField(path, extractor, context);
    if (edit(next.edits)) setAdded(next.name);
  };
  const move = (name: string, to: number) => {
    if (to < 0 || to >= names.length) return;
    const focused = document.activeElement;
    refocus.current = () => (focused instanceof HTMLElement ? focused : null);
    edit([{ op: "move", path: [...path, "fields", name], to }]);
  };
  const remove = (name: string) => {
    const index = names.indexOf(name);
    refocus.current = () => {
      const left = list.current?.querySelectorAll<HTMLElement>(":scope > ul > li");
      const next = left?.[Math.min(index, left.length - 1)];
      return (
        next?.querySelector<HTMLElement>("input") ??
        list.current?.querySelector<HTMLElement>(":scope > .vb-row > button")
      );
    };
    edit([{ op: "remove", path: [...path, "fields", name] }], { notice: `Removed ${name}` });
  };

  const handle = useReorder(items, (from, to) => move(names[from]!, to));

  return (
    <div className="vb-fields" ref={list} data-pointer={toPointer([...path, "fields"])}>
      {rows.length === 0 ? (
        <p className="vb-hint vb-none">
          No fields yet. A field is one piece of data to collect, such as a title or a price.
        </p>
      ) : (
        <ul ref={items}>
          {rows.map(({ name, id }, i) => (
            <FieldRow
              key={id}
              path={[...path, "fields", name]}
              name={name}
              names={names}
              extractor={fields[name]}
              context={context}
              result={result && [...result, name]}
              handle={handle(i, rows.length)}
              isNew={name === added}
              first={i === 0}
              last={i === rows.length - 1}
              onMove={(by) => move(name, i + by)}
              onRemove={() => remove(name)}
              onDuplicate={() => {
                const next = duplicateField(path, fields, name);
                if (edit(next.edits)) setAdded(next.name);
              }}
            />
          ))}
        </ul>
      )}
      <div className="vb-row">
        <button type="button" className="small vb-add" onClick={add}>
          + Add field
        </button>
        {pickable && (
          <button type="button" className="small" onClick={() => pick({ scope: path })}>
            <PickIcon /> Pick from the page
          </button>
        )}
      </div>
    </div>
  );
}

function FieldRow({
  path,
  name,
  names,
  extractor,
  context,
  result,
  handle,
  isNew,
  first,
  last,
  onMove,
  onRemove,
  onDuplicate,
}: {
  path: Path;
  name: string;
  names: readonly string[];
  extractor: unknown;
  context: ContextKind;
  result: ResultPath | null;
  /** Props of the button that drags the row. */
  handle: ReturnType<ReturnType<typeof useReorder>>;
  isNew: boolean;
  first: boolean;
  last: boolean;
  onMove: (by: 1 | -1) => void;
  onRemove: () => void;
  onDuplicate: () => void;
}) {
  const { edit, resultOf } = useBuilder();
  const [open, setOpen] = useOpen(path);
  const id = useId();
  const others = names.filter((other) => other !== name);
  const found = result ? resultOf(path, result) : undefined;

  const onKeyDown = (e: KeyboardEvent) => {
    const by = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : null;
    const inMenu = e.target instanceof Element && e.target.closest("select, textarea, .cm-editor");
    if (!e.altKey || by === null || inMenu) return;
    e.preventDefault();
    e.stopPropagation();
    onMove(by);
  };

  return (
    <li className={open ? "vb-field open" : "vb-field"} onKeyDown={onKeyDown}>
      <div className="vb-field-head" data-pointer={toPointer(path)}>
        <button
          type="button"
          className="ghost small vb-icon vb-handle"
          aria-label={`Move ${name}: drag, or use the arrow keys`}
          title="Drag to reorder"
          disabled={first && last}
          {...handle}
        >
          <svg width="8" height="14" viewBox="0 0 8 14" fill="currentColor" aria-hidden="true">
            {[2, 7, 12].flatMap((y) =>
              [1.5, 6.5].map((x) => <circle key={`${x} ${y}`} cx={x} cy={y} r="1.3" />),
            )}
          </svg>
        </button>
        <TextBox
          label="Field name"
          hideLabel
          className="vb-name"
          code
          path={[...path, "$name"]}
          value={name}
          autoFocus={isNew}
          problemOf={(next) => {
            const problem = fieldNameProblem(next, others);
            return problem && `${problem} Still saved as “${name}”.`;
          }}
          onChange={(to) =>
            edit([{ op: "rename", path, to }], { key: `rename ${toPointer(path.slice(0, -1))}` })
          }
        />
        {isObject(extractor) ? (
          <ExtractorLine path={path} extractor={extractor} context={context} label={name} />
        ) : (
          <span className="vb-summary">
            <span className="code-pill">code</span> {describeExtractor(extractor)}
          </span>
        )}
        <Toggle
          open={open}
          onToggle={() => setOpen((v) => !v)}
          controls={id}
          label={`Options for ${name}`}
          className="vb-field-toggle"
        />
      </div>
      <OwnIssues path={path} extractor={extractor} open={open} onOpen={() => setOpen(true)} />
      {found && <Found result={found} />}
      {open && (
        <div className="vb-options" id={id}>
          {isObject(extractor) ? (
            <ExtractorOptions
              path={path}
              extractor={extractor}
              context={context}
              label={name}
              result={result}
            />
          ) : (
            <CodePart path={path} value={extractor} label={name} />
          )}
          <div className="vb-actions">
            <button
              type="button"
              className="ghost small"
              disabled={first}
              title="Move up (Alt+↑)"
              onClick={() => onMove(-1)}
            >
              ↑ Move up
            </button>
            <button
              type="button"
              className="ghost small"
              disabled={last}
              title="Move down (Alt+↓)"
              onClick={() => onMove(1)}
            >
              ↓ Move down
            </button>
            <button type="button" className="ghost small" onClick={onDuplicate}>
              Duplicate
            </button>
            <button type="button" className="ghost small vb-danger" onClick={onRemove}>
              Remove
            </button>
            {isObject(extractor) && <CodeToggle path={path} value={extractor} label={name} />}
          </div>
        </div>
      )}
    </li>
  );
}

/** What the last run found for a field. */
function Found({ result }: { result: FieldResult }) {
  const { found, total, defaulted, sample } = result;
  if (found === 0) {
    return (
      <span className="vb-found warn-text">
        {defaulted > 0 ? "Matched nothing, so the default was used" : "Matched nothing"}
        {total > 1 && ` in ${total} items`}
      </span>
    );
  }
  return (
    <span className="vb-found">
      {sample !== undefined && <span className="vb-sample">{previewValue(sample)}</span>}
      {found < total && (
        <span className="warn-text">
          found in {found} of {total}
        </span>
      )}
      {sample === undefined && found === total && <span>Found</span>}
    </span>
  );
}
