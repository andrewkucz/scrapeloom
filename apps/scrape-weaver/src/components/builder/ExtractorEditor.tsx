import { type ReactNode, useId, useState } from "react";
import {
  addFallback,
  addStep,
  type ContextKind,
  describeExtractor,
  EMBEDDED_KINDS,
  fieldsContext,
  formatLiteral,
  issuesAt,
  literalType,
  type Method,
  METHOD_LABELS,
  methodOf,
  methodsFor,
  type Missing,
  missingOf,
  otherExtractorKeys,
  otherSourceKeys,
  parseLiteral,
  plainText,
  readsFrom,
  readSteps,
  REFERENCES,
  referenceOf,
  removeFallback,
  removeStep,
  type ResultPath,
  RETURNS_LABELS,
  type Returns,
  returnsOf,
  setExtractorKey,
  setMethod,
  setMissing,
  setOptionalText,
  setReference,
  setReturns,
  setSource,
  setTake,
  SOURCE_TYPES,
  STEP_MENU,
  STEPS,
  TAKES,
  takeOf,
  toPointer,
} from "../../lib/builder.ts";
import { canPickFor } from "../../lib/pick/scope.ts";
import { getAt, isObject, type JsonObject, type Path } from "../../lib/textEdits.ts";
import {
  Choice,
  CodePart,
  CodeToggle,
  IssuesAt,
  OtherSettings,
  PickIcon,
  TextBox,
  Toggle,
  useOpen,
} from "./controls.tsx";
import { useBuilder } from "./context.ts";
import { FieldList } from "./FieldList.tsx";

interface ExtractorProps {
  path: Path;
  extractor: JsonObject;
  /** What it is applied to. */
  context: ContextKind;
  /** What it is for ("title", "Next page link"), in labels. */
  label: string;
}

const PLACEHOLDERS: Partial<Record<Method, string>> = {
  css: "h1, .price",
  xpath: "//h1",
  path: "/items/0/name",
  jsonata: "price * 100",
  const: "A value",
};

/** Where the value is: the method, its selector, and what to take from the element. */
export function ExtractorLine({ path, extractor, context, label }: ExtractorProps) {
  const { definition, edit, pick } = useBuilder();
  const method = methodOf(extractor);
  if (method === null) {
    return (
      <span className="vb-summary" title={describeExtractor(extractor)}>
        <span className="code-pill">code</span> {describeExtractor(extractor)}
      </span>
    );
  }
  const reads = readsFrom(extractor, context, definition);
  const offered = methodsFor(reads);
  const methods = offered.includes(method) ? offered : [method, ...offered];
  const structured = extractor.fields !== undefined || extractor.extract !== undefined;
  const typing = { key: toPointer(path) };
  const count = isObject(extractor.fields) ? Object.keys(extractor.fields).length : 0;

  const selector = (at: Path, value: string, text: string) => (
    <TextBox
      key={toPointer(at)}
      label={text}
      hideLabel
      className="vb-grow"
      code
      multiline={method === "jsonata"}
      path={at}
      value={value}
      placeholder={structured && method === "css" ? ".product" : PLACEHOLDERS[method]}
      onChange={(next) => edit([{ op: "set", path: at, value: next }], typing)}
    />
  );
  const value = extractor[method];

  return (
    <div className="vb-line">
      <Choice
        label={`${label}: how to find it`}
        hideLabel
        className="vb-method"
        path={[...path, "$method"]}
        value={method}
        options={methods.map((m) => ({
          value: m,
          label: m === "context" && structured ? "Same place" : METHOD_LABELS[m],
        }))}
        onChange={(to) => edit(setMethod(path, extractor, to as Method, reads))}
      />
      {method === "const" ? (
        <LiteralBox
          label={`${label}: the value`}
          path={[...path, "const"]}
          value={value}
          onChange={(next) => edit([setExtractorKey(path, "const", next)], typing)}
        />
      ) : method === "first" || method === "follow" || method === "context" ? (
        <span className="vb-summary" title={describeExtractor(extractor)}>
          {describeExtractor(extractor)}
        </span>
      ) : Array.isArray(value) ? (
        <div className="vb-selectors vb-grow">
          {(value as string[]).map((item, i) => (
            <div className="vb-selector" key={i}>
              {selector([...path, method, i], item, `${label}: selector ${i + 1}`)}
              {value.length > 1 && (
                <RemoveButton
                  label={`Remove selector ${i + 1} of ${label}`}
                  onClick={() => edit([{ op: "remove", path: [...path, method, i] }])}
                />
              )}
            </div>
          ))}
        </div>
      ) : (
        selector([...path, method], value as string, `${label}: ${METHOD_LABELS[method]}`)
      )}
      {canPickFor(definition, path, extractor) && (
        <button
          type="button"
          className="ghost small vb-icon vb-pick"
          aria-label={`Pick ${label} from the page`}
          title="Pick from the page"
          onClick={() => pick({ target: path, label })}
        >
          <PickIcon />
        </button>
      )}
      {method === "css" && !structured && <TakeControls {...{ path, extractor, label }} />}
      {path.length > 1 &&
        isObject(extractor.fields) &&
        method !== "context" &&
        method !== "first" &&
        method !== "follow" && (
          <span className="vb-count">
            {extractor.all === true ? "list, " : ""}
            {count} {count === 1 ? "field" : "fields"}
          </span>
        )}
    </div>
  );
}

function TakeControls({ path, extractor, label }: Omit<ExtractorProps, "context">) {
  const { edit } = useBuilder();
  const take = takeOf(extractor);
  // Typing `href` on the way to `hreflang` must not turn the box into "Link (href)".
  const attribute = typeof extractor.attr === "string" ? extractor.attr : "";
  const [custom, setCustom] = useState(take === "attr");
  const open = take === "attr" || (custom && take.startsWith("attr:"));
  const options = TAKES.some((t) => t.value === take)
    ? TAKES
    : [...TAKES, { value: take, label: plainText(extractor.value) }];
  return (
    <>
      <Choice
        label={`${label}: what to take`}
        hideLabel
        className="vb-take"
        path={[...path, "value"]}
        value={open ? "attr" : take}
        options={options.filter((t) => t.value !== "value:element" || take === t.value)}
        onChange={(next) => {
          setCustom(next === "attr");
          edit(setTake(path, extractor, next));
        }}
      />
      {open && (
        <TextBox
          label={`${label}: attribute name`}
          hideLabel
          className="vb-attr"
          code
          path={[...path, "attr"]}
          placeholder="data-id"
          value={attribute}
          onChange={(next) => {
            setCustom(true);
            edit([setExtractorKey(path, "attr", next)], { key: toPointer(path) });
          }}
        />
      )}
    </>
  );
}

export function RemoveButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      className="ghost small vb-icon"
      aria-label={label}
      title={label}
      onClick={onClick}
    >
      ✕
    </button>
  );
}

/** A JSON value in a text box, saying how it was read when that is not plain text. */
export function LiteralBox({
  label,
  hideLabel = true,
  path,
  value,
  placeholder,
  onChange,
}: {
  label: string;
  hideLabel?: boolean;
  path: Path;
  value: unknown;
  placeholder?: string;
  onChange: (value: unknown) => void;
}) {
  return (
    <TextBox
      label={label}
      hideLabel={hideLabel}
      className="vb-grow"
      path={path}
      value={formatLiteral(value)}
      stored={(text) => formatLiteral(parseLiteral(text))}
      placeholder={placeholder}
      hint={
        value === undefined || typeof value === "string"
          ? undefined
          : `Saved as ${literalType(value)}`
      }
      onChange={(text) => onChange(parseLiteral(text))}
    />
  );
}

/** A line with its options folded under it. */
export function ExtractorItem({
  result,
  leading,
  trailing,
  ...props
}: ExtractorProps & { result?: ResultPath; leading?: ReactNode; trailing?: ReactNode }) {
  const [open, setOpen] = useOpen(props.path);
  const id = useId();
  return (
    <div className="vb-item" data-pointer={toPointer(props.path)}>
      <div className="vb-item-head">
        {leading}
        <ExtractorLine {...props} />
        <Toggle
          open={open}
          onToggle={() => setOpen((v) => !v)}
          controls={id}
          label={`Options for ${props.label}`}
        />
        {trailing}
      </div>
      <OwnIssues path={props.path} extractor={props.extractor} open={open} />
      {open && (
        <div className="vb-options" id={id}>
          <ExtractorOptions {...props} result={result ?? null} />
          <div className="vb-actions">
            <CodeToggle path={props.path} value={props.extractor} label={props.label} objectOnly />
          </div>
        </div>
      )}
    </div>
  );
}

/** Issues about the extractor itself, and how many are inside while it is folded. */
export function OwnIssues({
  path,
  extractor,
  open,
  onOpen,
}: {
  path: Path;
  extractor: unknown;
  open: boolean;
  onOpen?: () => void;
}) {
  const { issues } = useBuilder();
  const all = issuesAt(issues, path, { deep: true });
  if (all.length === 0) return null;
  const method = methodOf(extractor);
  if (method === null) return open ? null : <IssuesAt path={path} deep />;
  // The line's own controls show these.
  const onLine = ["css", "xpath", "path", "jsonata", "const", "value", "attr"].flatMap((key) =>
    key === "value" || key === "attr" || key === method
      ? issuesAt(all, [...path, key], { deep: true })
      : [],
  );
  const inside = all.length - onLine.length - issuesAt(all, path).length;
  return (
    <>
      <IssuesAt path={path} />
      {!open && inside > 0 && (
        <button type="button" className="ghost small vb-inside" onClick={onOpen}>
          {inside} {inside === 1 ? "issue" : "issues"} inside
        </button>
      )}
    </>
  );
}

const MISSING_OPTIONS: { value: Missing; label: string }[] = [
  { value: "null", label: "Leave it empty" },
  { value: "default", label: "Use a default value" },
  { value: "omit", label: "Leave the field out" },
  { value: "error", label: "Stop with an error" },
];

/** Everything about an extractor beyond its line. */
export function ExtractorOptions({
  path,
  extractor,
  context,
  label,
  result,
  root = false,
}: ExtractorProps & {
  /** Where its value is in the output, to show what its fields found. */
  result: ResultPath | null;
  /** The root extractor shows its shape and fields itself. */
  root?: boolean;
}) {
  const { definition, edit } = useBuilder();
  const method = methodOf(extractor);
  if (method === null) {
    return (
      <>
        <p className="vb-hint">This part uses features that are edited as code.</p>
        <CodePart path={path} value={extractor} label={label} />
        <IssuesAt path={path} deep />
        {isObject(extractor.fields) && !root && (
          <FieldList path={path} extractor={extractor} context="data" result={result} />
        )}
      </>
    );
  }
  const typing = { key: toPointer(path) };
  const reads = readsFrom(extractor, context, definition);
  const returns = returnsOf(extractor);
  const missing = missingOf(extractor);
  const reference = referenceOf(extractor.from);
  const structured = extractor.fields !== undefined || extractor.extract !== undefined;
  const sources = isObject(definition.sources) ? Object.keys(definition.sources) : [];
  const references = [
    { value: "", label: context === "markup" ? "This part of the page" : "This part of the data" },
    ...REFERENCES.filter((r) => context === "markup" || !r.markupOnly || r.value === reference),
    ...sources.map((name) => ({ value: `source:${name}`, label: `Source: ${name}` })),
  ];
  if (reference && !references.some((r) => r.value === reference)) {
    references.push({ value: reference, label: reference.replace(":", ": ") });
  }

  return (
    <>
      <div className="vb-grid">
        {!root && (
          <Choice
            label="Returns"
            path={[...path, "all"]}
            value={returns}
            options={(Object.keys(RETURNS_LABELS) as Returns[]).map((value) => ({
              value,
              label: RETURNS_LABELS[value],
            }))}
            onChange={(to) => {
              const count = isObject(extractor.fields) ? Object.keys(extractor.fields).length : 0;
              const drops = count > 0 && (to === "value" || to === "list");
              edit(
                setReturns(path, extractor, to as Returns, context, definition),
                drops ? { notice: `Removed the fields inside ${label}` } : undefined,
              );
            }}
          />
        )}
        {reference !== null && (
          <Choice
            label="Read from"
            path={[...path, "from"]}
            value={reference}
            options={references}
            onChange={(to) => edit(setReference(path, extractor, to, context, definition))}
          />
        )}
        <Choice
          label="If nothing matches"
          path={[...path, "missing"]}
          value={missing}
          options={MISSING_OPTIONS}
          onChange={(to) => edit(setMissing(path, extractor, to as Missing))}
        />
        {missing === "default" && (
          <LiteralBox
            label="Default value"
            hideLabel={false}
            path={[...path, "default"]}
            value={extractor.default}
            placeholder="Empty text"
            onChange={(next) => edit([setExtractorKey(path, "default", next)], typing)}
          />
        )}
        {(extractor.all === true || extractor.filter !== undefined) &&
          (extractor.filter === undefined || typeof extractor.filter === "string") && (
            <TextBox
              label="Keep only items where (JSONata)"
              code
              path={[...path, "filter"]}
              value={extractor.filter ?? ""}
              placeholder="price > 10"
              onChange={(next) => edit(setOptionalText(path, extractor, "filter", next), typing)}
            />
          )}
      </div>

      {method === "follow" && <FollowEditor {...{ path, extractor, label }} context={reads} />}

      {method === "first" ? (
        <div className="vb-block">
          <h4>Tried in order</h4>
          {(extractor.first as unknown[]).map((alternative, i) => {
            const at = [...path, "first", i];
            const name = `${label}, option ${i + 1}`;
            const remove = (
              <RemoveButton
                label={`Remove option ${i + 1} of ${label}`}
                onClick={() =>
                  edit(removeFallback(path, extractor, i), {
                    notice: `Removed option ${i + 1} of ${label}`,
                  })
                }
              />
            );
            const leading = <span className="vb-index">{i + 1}</span>;
            return isObject(alternative) ? (
              <ExtractorItem
                key={i}
                path={at}
                extractor={alternative}
                context={reads}
                label={name}
                leading={leading}
                trailing={(extractor.first as unknown[]).length > 1 && remove}
              />
            ) : (
              <div className="vb-item-head" key={i}>
                {leading}
                <CodePart path={at} value={alternative} label={name} />
                {remove}
              </div>
            );
          })}
          <AddFallbackButton {...{ path, extractor }} context={reads} />
        </div>
      ) : (
        !structured &&
        !root &&
        method !== "const" &&
        method !== "context" && (
          <div>
            <AddFallbackButton {...{ path, extractor }} context={reads} />
          </div>
        )
      )}

      <CleanUp path={path} extractor={extractor} label={label} />

      {!root && isObject(extractor.fields) && (
        <div className="vb-block">
          <h4>Fields inside {label}</h4>
          <FieldList
            path={path}
            extractor={extractor}
            context={fieldsContext(extractor, context, definition)}
            result={result && extractor.all === true ? [...result, null] : result}
          />
        </div>
      )}
      {!root && (
        <OtherSettings
          path={path}
          value={extractor}
          keys={otherExtractorKeys(extractor)}
          label={label}
        />
      )}
    </>
  );
}

function AddFallbackButton({ path, extractor, context }: Omit<ExtractorProps, "label">) {
  const { edit } = useBuilder();
  return (
    <button
      type="button"
      className="small vb-add"
      title="Something else to try when this finds nothing"
      onClick={() => edit(addFallback(path, extractor, context))}
    >
      + Add a fallback
    </button>
  );
}

// ---------------------------------------------------------------------------

const GROUPS = ["Text", "Convert", "List", "More"] as const;

/** The steps applied to a value once it is found. */
function CleanUp({ path, extractor, label }: Omit<ExtractorProps, "context">) {
  const { edit } = useBuilder();
  const steps = readSteps(extractor, path);
  if (otherExtractorKeys(extractor).includes("transform")) return null;
  return (
    <div className="vb-block" data-pointer={toPointer([...path, "transform"])}>
      <h4>Clean up</h4>
      {steps.length > 0 && (
        <ol className="vb-steps">
          {steps.map((step, i) => (
            <li key={i} className="vb-step">
              <div className="vb-step-head">
                <span className="vb-step-name">
                  {step.kind ? (
                    STEPS[step.kind]!.label
                  ) : (
                    <>
                      <span className="code-pill">code</span>{" "}
                      <code>
                        {typeof step.value === "string"
                          ? step.value
                          : Object.keys(step.value ?? {}).join(", ")}
                      </code>
                    </>
                  )}
                </span>
                {steps.length > 1 && (
                  <>
                    <button
                      type="button"
                      className="ghost small vb-icon"
                      aria-label={`Move step ${i + 1} of ${label} up`}
                      title="Move up"
                      disabled={i === 0}
                      onClick={() => edit([{ op: "move", path: step.path, to: i - 1 }])}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      className="ghost small vb-icon"
                      aria-label={`Move step ${i + 1} of ${label} down`}
                      title="Move down"
                      disabled={i === steps.length - 1}
                      onClick={() => edit([{ op: "move", path: step.path, to: i + 1 }])}
                    >
                      ↓
                    </button>
                  </>
                )}
                {!step.kind && (
                  <CodeToggle
                    path={step.path}
                    value={step.value}
                    label={`Step ${i + 1} of ${label}`}
                  />
                )}
                <RemoveButton
                  label={`Remove step ${i + 1} of ${label}`}
                  onClick={() => edit(removeStep(path, extractor, i))}
                />
              </div>
              {step.fields.length > 0 && (
                <div className="vb-grid">
                  {step.fields.map((field) => {
                    const at = [...step.path, ...field.path];
                    const value = getAt(step.value, field.path);
                    const text = plainText(value);
                    const change = (next: string) =>
                      edit(
                        next === "" && field.optional
                          ? value === undefined
                            ? []
                            : [{ op: "remove", path: at }]
                          : [
                              {
                                op: "set",
                                path: at,
                                value: field.numeric && /^\d+$/.test(next) ? Number(next) : next,
                              },
                            ],
                        { key: toPointer(at) },
                      );
                    return field.options ? (
                      <Choice
                        key={at.join()}
                        label={field.label}
                        path={at}
                        value={text}
                        options={[
                          ...(field.optional || text === "" ? [{ value: "", label: "—" }] : []),
                          ...field.options,
                        ]}
                        onChange={change}
                      />
                    ) : (
                      <TextBox
                        key={at.join()}
                        label={field.label}
                        code
                        path={at}
                        value={text}
                        placeholder={field.placeholder}
                        onChange={change}
                      />
                    );
                  })}
                </div>
              )}
              {step.fields.length === 0 && <IssuesAt path={step.path} deep />}
            </li>
          ))}
        </ol>
      )}
      <select
        className="vb-add-step"
        aria-label={`Add a clean-up step to ${label}`}
        value=""
        onChange={(e) => edit(addStep(path, extractor, STEP_MENU[Number(e.target.value)]!.value))}
      >
        <option value="">+ Add a step…</option>
        {GROUPS.map((group) => (
          <optgroup key={group} label={group}>
            {STEP_MENU.map((step, i) =>
              step.group === group ? (
                <option key={i} value={i}>
                  {step.label}
                </option>
              ) : null,
            )}
          </optgroup>
        ))}
      </select>
    </div>
  );
}

// ---------------------------------------------------------------------------

/** Which page to open for a field, and what kind of page it is. */
function FollowEditor({ path, extractor, context, label }: ExtractorProps) {
  const { edit } = useBuilder();
  const at = [...path, "follow"];
  const follow = extractor.follow as JsonObject;
  return (
    <div className="vb-block">
      <h4>Page to open</h4>
      <div className="vb-grid">
        <Choice
          label="Its address is"
          path={[...at, "$from"]}
          value={typeof follow.url === "string" ? "address" : "link"}
          options={[
            {
              value: "link",
              label: context === "markup" ? "A link on this page" : "A value in this data",
            },
            { value: "address", label: "An address I type" },
          ]}
          onChange={(to) =>
            edit([
              setSource(
                at,
                "url",
                to === "address"
                  ? ""
                  : context === "markup"
                    ? { css: "a", attr: "href" }
                    : { path: "/url" },
              ),
            ])
          }
        />
        <SourceTypeChoice path={at} source={follow} label="It is a" />
      </div>
      {typeof follow.url === "string" ? (
        <TextBox
          label="Address"
          code
          path={[...at, "url"]}
          value={follow.url}
          placeholder="https://example.com/items/{id}"
          onChange={(next) => edit([setSource(at, "url", next)], { key: toPointer(at) })}
        />
      ) : (
        <ExtractorItem
          path={[...at, "url"]}
          extractor={follow.url as JsonObject}
          context={context}
          label={`Link for ${label}`}
        />
      )}
      <SourceSettings path={at} source={follow} />
      <OtherSettings
        path={at}
        value={follow}
        keys={otherSourceKeys(follow, { follow: true })}
        label={`Page to open for ${label}`}
      />
    </div>
  );
}

export function SourceTypeChoice({
  path,
  source,
  label,
}: {
  path: Path;
  source: JsonObject;
  label: string;
}) {
  const { edit } = useBuilder();
  const known = SOURCE_TYPES.find((option) => option.type === source.type);
  return (
    <Choice
      label={label}
      path={[...path, "type"]}
      value={plainText(source.type)}
      options={[
        ...(known
          ? []
          : [{ value: plainText(source.type), label: plainText(source.type ?? "Choose…") }]),
        ...SOURCE_TYPES.map(({ type, label: text }) => ({ value: type, label: text })),
      ]}
      hint={known?.hint}
      onChange={(type) => edit([setSource(path, "type", type)])}
    />
  );
}

/** Settings some source types need: the GraphQL query, the kind of embedded data. */
export function SourceSettings({ path, source }: { path: Path; source: JsonObject }) {
  const { edit } = useBuilder();
  const other = otherSourceKeys(source);
  if (source.type === "graphql" && !other.includes("query")) {
    return (
      <TextBox
        label="Query"
        code
        multiline
        path={[...path, "query"]}
        value={plainText(source.query)}
        placeholder="query { products { name price } }"
        onChange={(next) => edit([setSource(path, "query", next)], { key: toPointer(path) })}
      />
    );
  }
  if (source.type === "embedded-json" && !other.includes("kind")) {
    const kind = plainText(source.kind);
    const kinds =
      kind === "" || EMBEDDED_KINDS.includes(kind) ? EMBEDDED_KINDS : [kind, ...EMBEDDED_KINDS];
    return (
      <Choice
        label="Which data"
        path={[...path, "kind"]}
        value={kind}
        options={[
          { value: "", label: "The first found" },
          ...kinds.map((value) => ({ value, label: value })),
        ]}
        onChange={(next) =>
          edit([
            next === "" ? { op: "remove", path: [...path, "kind"] } : setSource(path, "kind", next),
          ])
        }
      />
    );
  }
  return null;
}
