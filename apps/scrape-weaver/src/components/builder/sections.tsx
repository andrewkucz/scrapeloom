import { type ReactNode, useId, useRef, useState } from "react";
import {
  addInput,
  anyPageEdits,
  editInputExample,
  fieldsContext,
  formatLiteral,
  INPUT_TYPES,
  inputFromUrlPart,
  inputNameProblem,
  type InputRow,
  type InputType,
  issuesAt,
  methodOf,
  onePageEdits,
  otherExtractorKeys,
  otherInputKeys,
  otherPaginationKeys,
  otherSourceKeys,
  otherTopKeys,
  PAGINATION_LABELS,
  plainText,
  paginationOf,
  type PaginationType,
  readInputs,
  readInputValue,
  removeInput,
  renameInput,
  type Returns,
  RETURNS_LABELS,
  returnsOf,
  setDescription,
  setInputProperty,
  setInputRequired,
  setInputType,
  setPaginationNumber,
  setPaginationType,
  setPaginationVariable,
  setReturns,
  setSource,
  setTop,
  sourceContext,
  takesAnyPage,
  templateVariables,
  TOP_ADVANCED,
  toPointer,
  uniqueName,
  variableOrigin,
  addQueryVariable,
} from "../../lib/builder.ts";
import { getAt, isObject, type JsonObject, type Path } from "../../lib/textEdits.ts";
import {
  Choice,
  CodePart,
  CodeToggle,
  IssuesAt,
  OtherSettings,
  TextBox,
  Toggle,
  useOpen,
} from "./controls.tsx";
import { useBuilder } from "./context.ts";
import {
  ExtractorItem,
  ExtractorLine,
  ExtractorOptions,
  RemoveButton,
  SourceSettings,
  SourceTypeChoice,
} from "./ExtractorEditor.tsx";
import { FieldList, useRowIds } from "./FieldList.tsx";

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className="vb-section" aria-labelledby={id}>
      <h3 id={id}>{title}</h3>
      {hint && <p className="vb-hint">{hint}</p>}
      {children}
    </section>
  );
}

/** A section folded to one line that still says what is in it. */
function FoldedSection({
  title,
  summary,
  covers,
  children,
}: {
  title: string;
  summary: ReactNode;
  /** Parts of the definition inside, to count their issues and to open for them. */
  covers: readonly Path[];
  children: ReactNode;
}) {
  const { issues, reveal } = useBuilder();
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState(reveal);
  if (reveal !== seen) {
    setSeen(reveal);
    if (
      reveal &&
      covers.some((path) => issuesAt([{ ...reveal, message: "" }], path, { deep: true }).length > 0)
    ) {
      setOpen(true);
    }
  }
  const id = useId();
  const count = covers.reduce((n, path) => n + issuesAt(issues, path, { deep: true }).length, 0);
  return (
    <section className="vb-section" aria-label={title}>
      <h3>
        <Toggle open={open} onToggle={() => setOpen((v) => !v)} controls={id} className="vb-fold">
          <span>{title}</span>
          <span className="vb-fold-summary">{summary}</span>
          {!open && count > 0 && (
            <span className="code-pill danger">
              {count} {count === 1 ? "issue" : "issues"}
            </span>
          )}
        </Toggle>
      </h3>
      {open && (
        <div id={id} className="vb-fold-body">
          {children}
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------

export function BasicsSection() {
  const { definition, edit } = useBuilder();
  const { name, description } = definition;
  return (
    <section className="vb-section" aria-label="Name and description">
      <div className="vb-grid">
        <TextBox
          label="Name"
          path={["name"]}
          value={plainText(name)}
          placeholder="my-scraper"
          onChange={(next) => edit([setTop("name", next)], { key: "name" })}
        />
        <TextBox
          label="Description"
          path={["description"]}
          value={plainText(description)}
          placeholder="What it collects (optional)"
          onChange={(next) => edit(setDescription(definition, next), { key: "description" })}
        />
      </div>
    </section>
  );
}

export function SourceSection() {
  const { definition, edit } = useBuilder();
  const { source } = definition;
  if (!isObject(source)) {
    return (
      <Section title="Where the data is">
        {source === undefined ? (
          <button
            type="button"
            className="small"
            onClick={() => edit([setTop("source", { type: "html", url: "" })])}
          >
            + Choose a page or API
          </button>
        ) : (
          <CodePart path={["source"]} value={source} label="Source" />
        )}
        <IssuesAt path={["source"]} deep />
      </Section>
    );
  }
  const anyPage = takesAnyPage(definition);
  return (
    <Section title="Where the data is">
      <div className="vb-grid">
        <SourceTypeChoice path={["source"]} source={source} label="Type" />
        <div className="vb-control">
          <span className="vb-label" id="vb-address-mode">
            Address
          </span>
          <div className="segmented" role="group" aria-labelledby="vb-address-mode">
            <button
              type="button"
              className={anyPage ? "" : "active"}
              aria-pressed={!anyPage}
              title="Always the same address, or one with inputs in it"
              onClick={() => anyPage && edit(onePageEdits(definition))}
            >
              This address
            </button>
            <button
              type="button"
              className={anyPage ? "active" : ""}
              aria-pressed={anyPage}
              title="The address is given each time the scraper runs"
              onClick={() => !anyPage && edit(anyPageEdits(definition))}
            >
              Any page like it
            </button>
          </div>
        </div>
      </div>
      {anyPage ? <AnyPageAddress /> : <TemplateAddress source={source} />}
      <SourceSettings path={["source"]} source={source} />
      <OtherSettings
        path={["source"]}
        value={source}
        keys={otherSourceKeys(source)}
        label="Source"
      />
    </Section>
  );
}

/** `{+url}`: the address is an input, so what is typed here is the example. */
function AnyPageAddress() {
  const { definition, edit } = useBuilder();
  const example = getAt(definition, ["exampleInputs", "url"]);
  const declared = variableOrigin(definition, "url") !== null;
  return (
    <>
      <TextBox
        label="Example page"
        code
        inputMode="url"
        path={["exampleInputs", "url"]}
        value={plainText(example)}
        placeholder="https://example.com/products/1"
        hint="The scraper takes a page address each time it runs. This one is used for trying it out and for health checks."
        onChange={(next) =>
          edit(editInputExample(definition, "url", next === "" ? undefined : next), {
            key: "example url",
          })
        }
      />
      {!declared && definition.inputs !== undefined && <MissingInput name="url" />}
      <IssuesAt path={["source", "url"]} deep />
    </>
  );
}

/** A variable of the address that nothing provides. */
function MissingInput({ name }: { name: string }) {
  const { definition, edit } = useBuilder();
  return (
    <div className="vb-notice">
      <span>
        Nothing provides <code>{`{${name}}`}</code> in the address.
      </span>
      <button
        type="button"
        className="small"
        onClick={() => edit(addInput(definition, name, { type: "string" }))}
      >
        Add an input for it
      </button>
    </div>
  );
}

function TemplateAddress({ source }: { source: JsonObject }) {
  const { definition, edit } = useBuilder();
  const box = useRef<HTMLInputElement>(null);
  const url = typeof source.url === "string" ? source.url : "";
  const variables = templateVariables(url);
  const missing = variables.filter(({ name }) => variableOrigin(definition, name) === null);
  const inputs = variables.filter(({ name }) => variableOrigin(definition, name) === "input");
  const [problem, setProblem] = useState(false);

  const makeInput = () => {
    const at = box.current;
    const start = at?.selectionStart ?? url.length;
    const made = inputFromUrlPart(definition, start, at?.selectionEnd ?? start);
    setProblem(!made);
    if (made) edit(made.edits);
  };

  return (
    <>
      <TextBox
        label="Address (URL)"
        code
        inputMode="url"
        inputRef={(element) => {
          box.current = element;
        }}
        path={["source", "url"]}
        value={
          source.url === undefined || typeof source.url === "string"
            ? url
            : formatLiteral(source.url)
        }
        placeholder="https://example.com/products"
        onChange={(next) => edit([setSource(["source"], "url", next)], { key: "url" })}
      />
      <div className="vb-row">
        <button
          type="button"
          className="small"
          disabled={url === ""}
          // Keep the selection in the box.
          onMouseDown={(e) => e.preventDefault()}
          onClick={makeInput}
        >
          Make selection an input
        </button>
        <span className="vb-hint">
          {problem
            ? "Select text outside the { } parts."
            : inputs.length > 0
              ? `Filled in from ${inputs.map(({ name }) => name).join(", ")} on each run.`
              : "Select the part of the address that changes, such as a search word."}
        </span>
      </div>
      {missing.map(({ name }) => (
        <MissingInput key={name} name={name} />
      ))}
    </>
  );
}

// ---------------------------------------------------------------------------

export function InputsSection() {
  const { definition, edit } = useBuilder();
  const inputs = readInputs(definition);
  const other = otherInputKeys(definition);
  const names = inputs.map((input) => input.name);
  const rows = useRowIds(names);
  const [added, setAdded] = useState<string | null>(null);
  const valid = definition.inputs === undefined || isObject(definition.inputs);
  return (
    <FoldedSection
      title="Inputs"
      summary={names.length === 0 ? "None" : names.join(", ")}
      covers={[["inputs"], ["exampleInputs"]]}
    >
      <p className="vb-hint">
        Values given on each run, with an example to try it out. Use one in the address as{" "}
        <code>{"{name}"}</code>.
      </p>
      {rows.length > 0 && (
        <ul className="vb-inputs">
          {rows.map(({ id, name }, i) => (
            <InputEditor
              key={id}
              input={inputs[i]!}
              others={names.filter((n) => n !== name)}
              isNew={name === added}
            />
          ))}
        </ul>
      )}
      {valid ? (
        <button
          type="button"
          className="small vb-add"
          onClick={() => {
            const name = uniqueName("input", names);
            if (edit(addInput(definition, name))) setAdded(name);
          }}
        >
          + Add input
        </button>
      ) : (
        <CodePart path={["inputs"]} value={definition.inputs} label="Inputs" />
      )}
      {valid && (
        <OtherSettings
          path={["inputs"]}
          value={definition.inputs}
          keys={other.schema}
          label="Inputs"
        />
      )}
      {other.examples.length > 0 && (
        <OtherSettings
          path={["exampleInputs"]}
          value={definition.exampleInputs}
          keys={other.examples}
          label="Example inputs"
        />
      )}
      <IssuesAt path={["inputs"]} />
      <IssuesAt path={["exampleInputs"]} />
      <IssuesAt path={["inputs", "required"]} deep />
    </FoldedSection>
  );
}

function InputEditor({
  input,
  others,
  isNew,
}: {
  input: InputRow;
  others: readonly string[];
  isNew: boolean;
}) {
  const { definition, edit } = useBuilder();
  const { name, type, property } = input;
  const path = ["inputs", "properties", name];
  const [open, setOpen] = useOpen(path);
  const id = useId();
  const setExample = (value: unknown) =>
    edit(editInputExample(definition, name, value), { key: `example ${name}` });
  const settings = isObject(property) ? property : {};

  return (
    <li className={open ? "vb-field open" : "vb-field"}>
      <div className="vb-field-head" data-pointer={toPointer(path)}>
        <TextBox
          label="Input name"
          hideLabel
          className="vb-name"
          code
          path={[...path, "$name"]}
          value={name}
          autoFocus={isNew}
          problemOf={(next) => {
            const problem = inputNameProblem(next, others);
            return problem && `${problem} Still saved as “${name}”.`;
          }}
          onChange={(to) => edit(renameInput(definition, name, to), { key: "rename input" })}
        />
        <div className="vb-line">
          {type ? (
            <Choice
              label={`${name}: type`}
              hideLabel
              className="vb-method"
              path={[...path, "type"]}
              value={type}
              options={INPUT_TYPES.map((t) => ({ value: t.type, label: t.label }))}
              onChange={(to) => edit(setInputType(definition, name, to as InputType))}
            />
          ) : (
            <span className="code-pill">custom</span>
          )}
          {type === "boolean" ? (
            <Choice
              label={`${name}: example value`}
              hideLabel
              className="vb-grow"
              path={["exampleInputs", name]}
              value={plainText(input.example)}
              options={[
                { value: "", label: "No example" },
                { value: "true", label: "Yes" },
                { value: "false", label: "No" },
              ]}
              onChange={(next) => setExample(readInputValue(type, next))}
            />
          ) : (
            <TextBox
              label={`${name}: example value`}
              hideLabel
              className="vb-grow"
              path={["exampleInputs", name]}
              value={showInput(type, input.example)}
              stored={(text) => showInput(type, readInputValue(type, text))}
              placeholder="Example value"
              inputMode={type === "integer" ? "numeric" : type === "number" ? "decimal" : undefined}
              onChange={(next) => setExample(readInputValue(type, next))}
            />
          )}
        </div>
        <Toggle
          open={open}
          onToggle={() => setOpen((v) => !v)}
          controls={id}
          label={`Options for ${name}`}
          className="vb-field-toggle"
        />
      </div>
      <IssuesAt path={path} />
      {open && (
        <div className="vb-options" id={id}>
          <label className="check inline">
            <input
              type="checkbox"
              checked={input.required}
              onChange={(e) => edit(setInputRequired(definition, name, e.target.checked))}
            />
            Required
          </label>
          {isObject(property) && (
            <div className="vb-grid">
              <TextBox
                label="Description"
                path={[...path, "description"]}
                value={plainText(settings.description)}
                placeholder="Shown next to the input"
                onChange={(next) =>
                  edit(setInputProperty(definition, name, "description", next), {
                    key: `description ${name}`,
                  })
                }
              />
              <TextBox
                label="Default when left out"
                path={[...path, "default"]}
                value={showInput(type, settings.default)}
                stored={(text) => showInput(type, readInputValue(type, text))}
                onChange={(next) =>
                  edit(setInputProperty(definition, name, "default", readInputValue(type, next)), {
                    key: `default ${name}`,
                  })
                }
              />
            </div>
          )}
          <OtherSettings path={path} value={property} keys={input.other} label={name} />
          <div className="vb-actions">
            <button
              type="button"
              className="ghost small vb-danger"
              onClick={() =>
                edit(removeInput(definition, name), { notice: `Removed the input ${name}` })
              }
            >
              Remove
            </button>
            <CodeToggle path={path} value={property} label={name} />
          </div>
        </div>
      )}
    </li>
  );
}

/** An input's value in a text box; text inputs show text even when it looks like a number. */
function showInput(type: InputType | null, value: unknown): string {
  if (value === undefined) return "";
  return type !== null && typeof value === "string" ? value : formatLiteral(value);
}

// ---------------------------------------------------------------------------

export function ExtractSection() {
  const { definition, edit } = useBuilder();
  const { extract } = definition;
  const path = ["extract"];
  const [open, setOpen] = useState(false);
  const id = useId();
  if (!isObject(extract)) {
    return (
      <Section title="What to collect">
        {extract === undefined ? (
          <button
            type="button"
            className="small"
            onClick={() => edit([setTop("extract", { fields: {} })])}
          >
            + Add fields
          </button>
        ) : (
          <CodePart path={path} value={extract} label="What to collect" />
        )}
        <IssuesAt path={path} deep />
      </Section>
    );
  }
  const context = sourceContext(getAt(definition, ["source", "type"]));
  const method = methodOf(extract);
  const returns = returnsOf(extract);
  const list = extract.all === true;
  const selects = method !== null && !(method === "context" && returns === "object");
  return (
    <Section title="What to collect">
      {method !== null && (
        <div className="vb-root">
          <Choice
            label="Each run returns"
            path={["extract", "all"]}
            value={returns}
            options={(Object.keys(RETURNS_LABELS) as Returns[]).map((value) => ({
              value,
              label: RETURNS_LABELS[value],
            }))}
            onChange={(to) =>
              edit(
                setReturns(path, extract, to as Returns, context, definition),
                isObject(extract.fields) &&
                  Object.keys(extract.fields).length > 0 &&
                  (to === "value" || to === "list")
                  ? { notice: "Removed the fields" }
                  : undefined,
              )
            }
          />
          {selects && (
            <div className="vb-control vb-grow">
              <span className="vb-label">
                {returns === "objects"
                  ? "One object for each"
                  : list
                    ? "Each match of"
                    : "Found with"}
              </span>
              <ExtractorLine
                path={path}
                extractor={extract}
                context={context}
                label={returns === "objects" ? "Each object" : "The result"}
              />
            </div>
          )}
        </div>
      )}
      <IssuesAt path={path} />
      {isObject(extract.fields) && (
        <FieldList
          path={path}
          extractor={extract}
          context={method === null ? context : fieldsContext(extract, context, definition)}
          result={list ? [null] : []}
        />
      )}
      {method === null ? (
        <ExtractorOptions
          path={path}
          extractor={extract}
          context={context}
          label="The result"
          result={null}
          root
        />
      ) : (
        <>
          <OtherSettings
            path={path}
            value={extract}
            keys={otherExtractorKeys(extract)}
            label="What to collect"
          />
          <div>
            <Toggle open={open} onToggle={() => setOpen((v) => !v)} controls={id}>
              Options for the whole result
            </Toggle>
            {open && (
              <div className="vb-options" id={id}>
                <ExtractorOptions
                  path={path}
                  extractor={extract}
                  context={context}
                  label="the result"
                  result={null}
                  root
                />
              </div>
            )}
          </div>
        </>
      )}
    </Section>
  );
}

// ---------------------------------------------------------------------------

export function PagesSection() {
  const { definition, edit } = useBuilder();
  const path = ["source", "pagination"];
  if (!isObject(definition.source)) return null;
  const type = paginationOf(definition);
  const pagination = getAt(definition, path);
  if (type === null) {
    return (
      <Section title="More pages">
        <CodePart path={path} value={pagination} label="Pagination" />
        <IssuesAt path={path} deep />
      </Section>
    );
  }
  const context = sourceContext(definition.source.type);
  const settings = isObject(pagination) ? pagination : {};
  const number = (key: "start" | "step" | "maxPages", label: string, placeholder: string) => (
    <TextBox
      label={label}
      inputMode="numeric"
      path={[...path, key]}
      value={plainText(settings[key])}
      placeholder={placeholder}
      onChange={(next) =>
        edit(setPaginationNumber(definition, key, next), { key: `pagination ${key}` })
      }
    />
  );
  const variable = typeof settings.variable === "string" ? settings.variable : "";
  const url = getAt(definition, ["source", "url"]);
  const unused =
    variable !== "" &&
    typeof url === "string" &&
    definition.source.type !== "graphql" &&
    !templateVariables(url).some((v) => v.name === variable);
  return (
    <Section title="More pages">
      <div className="vb-grid">
        <Choice
          label="Pagination"
          path={[...path, "type"]}
          value={type}
          options={(Object.keys(PAGINATION_LABELS) as PaginationType[]).map((value) => ({
            value,
            label: PAGINATION_LABELS[value],
          }))}
          onChange={(to) => edit(setPaginationType(definition, to as PaginationType))}
        />
        {(type === "increment" || type === "cursor") && (
          <TextBox
            label="Goes in the address as"
            code
            path={[...path, "variable"]}
            value={variable}
            problemOf={(next) => {
              const problem = inputNameProblem(next, []);
              return problem && "Use letters, digits and _.";
            }}
            onChange={(next) =>
              edit(setPaginationVariable(definition, next), { key: "pagination variable" })
            }
          />
        )}
        {type === "increment" && number("start", "Starts at", "1")}
        {type === "increment" && number("step", "Goes up by", "1")}
        {type !== "none" && number("maxPages", "At most this many pages", "10")}
      </div>
      {(type === "next" || type === "cursor") && (
        <div className="vb-block">
          <h4>{type === "next" ? "The link to the next page" : "The cursor for the next page"}</h4>
          {isObject(settings[type]) ? (
            <ExtractorItem
              path={[...path, type]}
              extractor={settings[type]}
              context={context}
              label={type === "next" ? "Next page link" : "Cursor"}
            />
          ) : (
            <CodePart path={[...path, type]} value={settings[type]} label="Next page" />
          )}
        </div>
      )}
      {unused && (
        <div className="vb-notice">
          <span>
            The address does not use <code>{`{${variable}}`}</code>, so every page would be the
            same.
          </span>
          <button
            type="button"
            className="small"
            onClick={() => edit([setSource(["source"], "url", addQueryVariable(url, variable))])}
          >
            Add it to the address
          </button>
        </div>
      )}
      <IssuesAt path={path} />
      {isObject(pagination) && (
        <OtherSettings
          path={path}
          value={pagination}
          keys={otherPaginationKeys(pagination)}
          label="Pagination"
        />
      )}
    </Section>
  );
}

// ---------------------------------------------------------------------------

export function AdvancedSection({ onOpenCode }: { onOpenCode: () => void }) {
  const { definition, edit } = useBuilder();
  const keys = otherTopKeys(definition);
  const addable = Object.entries(TOP_ADVANCED).filter(
    ([key, { starter }]) => starter !== undefined && !Object.hasOwn(definition, key),
  );
  // Required, so a definition without one gets asked for it here.
  const covers = [...new Set([...keys, "example"])].map((key) => [key]);
  return (
    <FoldedSection
      title="Advanced"
      summary={keys.length === 0 ? "Nothing set" : keys.join(", ")}
      covers={covers}
    >
      <p className="vb-hint">
        Settings without a form, edited as code here or in the{" "}
        <button type="button" className="vb-link" onClick={onOpenCode}>
          code view
        </button>
        .
      </p>
      <ul className="vb-advanced">
        {keys.map((key) => (
          <li key={key} data-pointer={toPointer([key])}>
            <div className="vb-advanced-head">
              <code>{key}</code>
              <span className="vb-hint">{TOP_ADVANCED[key]?.hint ?? "Kept as it is"}</span>
              <span className="vb-advanced-actions">
                {key !== "example" && (
                  <RemoveButton
                    label={`Remove ${key}`}
                    onClick={() =>
                      edit([{ op: "remove", path: [key] }], { notice: `Removed ${key}` })
                    }
                  />
                )}
              </span>
              <CodeToggle path={[key]} value={definition[key]} label={key} />
            </div>
            <IssuesAt path={[key]} deep />
          </li>
        ))}
      </ul>
      {!Object.hasOwn(definition, "example") && <IssuesAt path={["example"]} />}
      {addable.length > 0 && (
        <select
          aria-label="Add an advanced setting"
          value=""
          onChange={(e) => edit([setTop(e.target.value, TOP_ADVANCED[e.target.value]!.starter)])}
        >
          <option value="">+ Add a setting…</option>
          {addable.map(([key, { hint }]) => (
            <option key={key} value={key}>
              {key}: {hint}
            </option>
          ))}
        </select>
      )}
    </FoldedSection>
  );
}
