import { useEffect, useRef, useState } from "react";
import {
  dataPointer,
  type DataPath,
  previewData,
  samePath,
  startsWith,
} from "../../lib/pick/data.ts";
import { isObject } from "../../lib/textEdits.ts";

const PAGE = 50;

interface TreeProps {
  selected: DataPath | null;
  /** Pointers of what the current choice collects. */
  matches: ReadonlySet<string>;
  /** Pointers of the parts picks are limited to. */
  scopes: ReadonlySet<string>;
  onPick: (path: DataPath) => void;
}

/** Parsed data as a tree: click a value to pick it. */
export function DataTree({ data, ...props }: TreeProps & { data: unknown }) {
  return (
    <div className="pk-tree">
      <Node value={data} path={[]} {...props} />
    </div>
  );
}

function Node({ value, path, ...props }: TreeProps & { value: unknown; path: DataPath }) {
  const { selected, matches, scopes, onPick } = props;
  const pointer = dataPointer(path);
  const entries: [string | number, unknown][] | null = Array.isArray(value)
    ? value.map((item, i) => [i, item])
    : isObject(value)
      ? Object.entries(value)
      : null;
  const above = selected !== null && selected.length > path.length && startsWith(selected, path);
  const [open, setOpen] = useState(
    path.length < 2 || (path.length < 4 && path.at(-1) === 0) || above,
  );
  const [shown, setShown] = useState(PAGE);
  const isSelected = selected !== null && samePath(selected, path);
  const row = useRef<HTMLDivElement>(null);

  // Bring a value found by searching into view.
  useEffect(() => {
    if (!above) return;
    setOpen(true);
    const next = selected[path.length];
    const index = entries?.findIndex(([key]) => key === next) ?? 0;
    setShown((current) => Math.max(current, index + 1));
  }, [selected]);
  useEffect(() => {
    if (isSelected) row.current?.scrollIntoView({ block: "nearest" });
  }, [isSelected]);

  const className = ["pk-node", isSelected && "selected", matches.has(pointer) && "match"]
    .filter(Boolean)
    .join(" ");
  const key = path.at(-1);
  return (
    <div className={path.length > 0 && scopes.has(pointer) ? "pk-branch scope" : "pk-branch"}>
      <div className={className} ref={row}>
        {entries && entries.length > 0 ? (
          <button
            type="button"
            className="pk-twist"
            aria-expanded={open}
            aria-label={open ? `Close ${key ?? "the data"}` : `Open ${key ?? "the data"}`}
            onClick={() => setOpen((v) => !v)}
          >
            <span className={open ? "vb-chevron open" : "vb-chevron"} aria-hidden="true" />
          </button>
        ) : (
          <span className="pk-twist" />
        )}
        <button
          type="button"
          className="pk-value"
          aria-pressed={isSelected}
          onClick={() => onPick(path)}
        >
          {key !== undefined && <span className="pk-key">{key}</span>}
          <span className={entries ? "pk-preview" : `pk-preview ${typeof value}`}>
            {previewData(value).slice(0, 200)}
          </span>
        </button>
      </div>
      {entries && open && (
        <div className="pk-children">
          {entries.slice(0, shown).map(([name, item]) => (
            <Node key={name} value={item} path={[...path, name]} {...props} />
          ))}
          {entries.length > shown && (
            <button
              type="button"
              className="ghost small"
              onClick={() => setShown((n) => n + PAGE * 4)}
            >
              Show more ({entries.length - shown} left)
            </button>
          )}
        </div>
      )}
    </div>
  );
}
