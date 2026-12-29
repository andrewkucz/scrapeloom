import { type ReactNode, useEffect, useId, useState } from "react";
import { type BuilderIssue, issuesAt, toPointer } from "../../lib/builder.ts";
import { toText } from "../../lib/definitionText.ts";
import { deepEqual, diffEdits, isObject, parseText, type Path } from "../../lib/textEdits.ts";
import { CodeEditor } from "../CodeEditor.tsx";
import { useBuilder } from "./context.ts";

/**
 * Text being typed for a value that may be stored differently (`1.` on the way
 * to `1.5`), or not stored at all while it is not allowed (a taken name). It
 * follows the value when that changes from somewhere else.
 */
export function useTypedText(value: string, stored: (text: string) => string = (text) => text) {
  const [state, setState] = useState({ text: value, value });
  let { text } = state;
  if (value !== state.value) {
    if (stored(text) !== value) text = value;
    setState({ text, value });
  }
  return [text, (next: string) => setState({ text: next, value })] as const;
}

/** Whether `reveal` points into this part, so it should be open. */
export function useOpen(path: Path, initial = false) {
  const { reveal } = useBuilder();
  const pointer = toPointer(path);
  const inside = reveal?.pointer.startsWith(`${pointer}/`) ?? false;
  const [open, setOpen] = useState(initial || inside);
  useEffect(() => {
    if (inside) setOpen(true);
  }, [reveal, inside]);
  return [open, setOpen] as const;
}

export function IssueText({ issues, id }: { issues: readonly BuilderIssue[]; id?: string }) {
  if (issues.length === 0) return null;
  return (
    <span className="vb-issue" id={id}>
      {issues.map((issue, i) => (
        <span key={i}>{issue.message}</span>
      ))}
    </span>
  );
}

/** Issues at a path, for parts whose controls do not show their own. */
export function IssuesAt({ path, deep }: { path: Path; deep?: boolean }) {
  const { issues } = useBuilder();
  return <IssueText issues={issuesAt(issues, path, { deep })} />;
}

interface ControlProps {
  /** Always read out; `hideLabel` only hides it from view. */
  label: string;
  hideLabel?: boolean;
  path: Path;
  /** Extra text under the control. */
  hint?: ReactNode;
  className?: string;
}

/** Label, control, hint and the issues at the control's path. */
function Control({
  label,
  hideLabel,
  path,
  hint,
  className,
  problem,
  children,
}: ControlProps & {
  problem?: string;
  children: (props: {
    id: string;
    "aria-describedby"?: string;
    "aria-invalid"?: true;
  }) => ReactNode;
}) {
  const { issues } = useBuilder();
  const id = useId();
  const found = issuesAt(issues, path, { deep: true });
  const shown = problem === undefined ? found : [{ pointer: "", message: problem }];
  const invalid = shown.length > 0;
  return (
    <div className={`vb-control ${className ?? ""}`} data-pointer={toPointer(path)}>
      <label htmlFor={id} className={hideLabel ? "vb-hidden" : undefined}>
        {label}
      </label>
      {children({
        id,
        ...(invalid ? { "aria-describedby": `${id}-issue`, "aria-invalid": true } : {}),
      })}
      <IssueText issues={shown} id={`${id}-issue`} />
      {hint && <span className="vb-hint">{hint}</span>}
    </div>
  );
}

export function TextBox({
  value,
  onChange,
  stored,
  problemOf,
  code,
  multiline,
  placeholder,
  inputMode,
  autoFocus,
  inputRef,
  ...control
}: ControlProps & {
  value: string;
  onChange: (text: string) => void;
  /** What `value` will be once a text is stored, when that is not the text itself. */
  stored?: (text: string) => string;
  /** Why a text cannot be stored. It then stays in the box only. */
  problemOf?: (text: string) => string | undefined;
  code?: boolean;
  multiline?: boolean;
  placeholder?: string;
  inputMode?: "url" | "numeric" | "decimal";
  autoFocus?: boolean;
  inputRef?: (element: HTMLInputElement | null) => void;
}) {
  const [text, setText] = useTypedText(value, stored);
  const problem = text === value ? undefined : problemOf?.(text);
  const change = (next: string) => {
    setText(next);
    if (next !== value && problemOf?.(next) === undefined) onChange(next);
  };
  return (
    <Control {...control} problem={problem}>
      {(props) => {
        const shared = {
          ...props,
          value: text,
          placeholder,
          spellCheck: code ? false : undefined,
          autoCapitalize: code ? "off" : undefined,
          autoCorrect: code ? "off" : undefined,
          autoComplete: "off",
          className: code ? "mono" : undefined,
        };
        return multiline ? (
          <textarea
            {...shared}
            rows={Math.min(8, Math.max(1, text.split("\n").length))}
            onChange={(e) => change(e.target.value)}
          />
        ) : (
          <input
            {...shared}
            type="text"
            inputMode={inputMode}
            title={text.length > 30 ? text : undefined}
            ref={(element) => {
              inputRef?.(element);
            }}
            // Only for a row the user just added.
            autoFocus={autoFocus}
            onFocus={autoFocus ? (e) => e.target.select() : undefined}
            onChange={(e) => change(e.target.value)}
          />
        );
      }}
    </Control>
  );
}

export interface Option {
  value: string;
  label: string;
}

export function Choice({
  value,
  options,
  onChange,
  ...control
}: ControlProps & {
  value: string;
  options: readonly Option[];
  onChange: (value: string) => void;
}) {
  return (
    <Control {...control}>
      {(props) => (
        <select {...props} value={value} onChange={(e) => onChange(e.target.value)}>
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      )}
    </Control>
  );
}

/** A crosshair, for buttons that open the page picker. */
export function PickIcon() {
  return (
    <svg
      className="vb-pick-icon"
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="4.5" />
      <path d="M8 1v3M8 12v3M1 8h3M12 8h3" />
    </svg>
  );
}

/** A button that shows and hides a part, saying which. */
export function Toggle({
  open,
  onToggle,
  controls,
  label,
  children,
  className = "",
}: {
  open: boolean;
  onToggle: () => void;
  controls: string;
  /** For screen readers, when the visible text is not enough. */
  label?: string;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <button
      type="button"
      className={`ghost small vb-toggle ${className}`}
      aria-expanded={open}
      aria-controls={controls}
      aria-label={label}
      title={label}
      onClick={onToggle}
    >
      <span className={open ? "vb-chevron open" : "vb-chevron"} aria-hidden="true" />
      {children}
    </button>
  );
}

// ---------------------------------------------------------------------------
// Parts shown as code
// ---------------------------------------------------------------------------

/**
 * One part of the definition as JSON or YAML, in the draft's format. Every
 * text that parses is applied; the rest stays here until it does.
 */
export function CodePart({
  path,
  value,
  label,
  objectOnly = false,
}: {
  path: Path;
  value: unknown;
  label: string;
  /** Refuse anything but an object, for parts that cannot be anything else. */
  objectOnly?: boolean;
}) {
  const { edit, format } = useBuilder();
  const [state, setState] = useState(() => ({ text: toText(value, format), value }));
  const read = (text: string): { value: unknown } | { problem: string } => {
    try {
      const next = parseText(text, format);
      return objectOnly && !isObject(next)
        ? { problem: "This part must be an object" }
        : { value: next };
    } catch (error) {
      return { problem: error instanceof Error ? error.message.split("\n")[0]! : String(error) };
    }
  };
  const current = read(state.text);
  let { text } = state;
  if (value !== state.value) {
    // Changed elsewhere (undo, a rename): show that. Otherwise this is our own edit coming back.
    if (
      !deepEqual(value, state.value) &&
      !("value" in current && deepEqual(current.value, value))
    ) {
      text = toText(value, format);
    }
    setState({ text, value });
  }
  const [refused, setRefused] = useState(false);
  const change = (next: string) => {
    setState({ text: next, value });
    const result = read(next);
    if (!("value" in result)) return;
    const edits = diffEdits(path, value, result.value);
    setRefused(edits.length > 0 && !edit(edits, { key: `code ${toPointer(path)}` }));
  };
  const lines = text.split("\n").length;
  return (
    <div className="vb-code" data-pointer={toPointer(path)}>
      <div
        className="vb-code-editor"
        style={{ height: Math.min(360, Math.max(76, lines * 20 + 16)) }}
      >
        <CodeEditor
          value={text}
          language={format}
          onChange={change}
          ariaLabel={`${label}, as code`}
        />
      </div>
      {"problem" in current && <span className="vb-issue">Not applied yet: {current.problem}</span>}
      {refused && !("problem" in current) && (
        <span className="vb-issue">This change could not be applied here. Use the code view.</span>
      )}
    </div>
  );
}

/** A button that opens a part as code in place. */
export function CodeToggle({
  path,
  value,
  label,
  objectOnly,
  children = "Edit as code",
}: {
  path: Path;
  value: unknown;
  label: string;
  objectOnly?: boolean;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <>
      <Toggle
        open={open}
        onToggle={() => setOpen((v) => !v)}
        controls={id}
        label={`${label}: edit as code`}
      >
        {children}
      </Toggle>
      {open && (
        <div id={id} className="vb-wide">
          <CodePart path={path} value={value} label={label} objectOnly={objectOnly} />
        </div>
      )}
    </>
  );
}

/** Lists the settings of a part that have no control, with their issues and the way to edit them. */
export function OtherSettings({
  path,
  value,
  keys,
  label,
}: {
  path: Path;
  /** The whole part, which is what opens as code. */
  value: unknown;
  keys: readonly string[];
  label: string;
}) {
  const { issues } = useBuilder();
  const found = keys.flatMap((key) => issuesAt(issues, [...path, key], { deep: true }));
  if (keys.length === 0) return null;
  return (
    <div className="vb-other" data-pointer={toPointer([...path, keys[0]!])}>
      <span className="vb-other-keys">
        <strong>Advanced</strong> Also set here:{" "}
        {keys.map((key, i) => (
          <span key={key}>
            {i > 0 && ", "}
            <code>{key}</code>
          </span>
        ))}
      </span>
      <CodeToggle path={path} value={value} label={label} />
      <IssueText issues={found} />
    </div>
  );
}
