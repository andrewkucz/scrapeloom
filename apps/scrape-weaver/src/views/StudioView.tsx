import type { DefinitionIssue } from "@scrapeloom/core";
import { useQuery } from "@tanstack/react-query";
import {
  type Dispatch,
  type KeyboardEvent,
  type SetStateAction,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { DefinitionFormat, ScraperDetail } from "../../server/types.ts";
import { ApiError, errorDetails, isCancellation, validateDefinition } from "../api.ts";
import type { EditOptions, PickStart } from "../components/builder/context.ts";
import { AiIcon } from "../components/Ai.tsx";
import { VisualBuilder } from "../components/builder/VisualBuilder.tsx";
import { Menu, type MenuItem } from "../components/Menu.tsx";
import { PresetsDialog } from "../components/PresetsDialog.tsx";
import { LibraryDialog } from "../components/LibraryDialog.tsx";
import { SaveDialog } from "../components/SaveDialog.tsx";
import { useAi } from "../lib/ai.ts";
import { Link } from "../lib/router.tsx";
import {
  createScraper,
  getScraper,
  updateScraper,
  useInvalidateScrapers,
} from "../lib/scrapers.ts";
import { CodeEditor, type EditorIssue } from "../components/CodeEditor.tsx";
import {
  CopyButton,
  Empty,
  ErrorBox,
  formatMs,
  HeadersEditor,
  headersRecord,
  plural,
  StatusDot,
} from "../components/common.tsx";
import {
  followExamples,
  fromValues,
  InputsForm,
  toValues,
  type InputsSchema,
  type InputValues,
} from "../components/InputsForm.tsx";
import { FieldsPanel, HealthPanel, LogPanel, OutputPanel } from "../components/RunResults.tsx";
import {
  convert,
  parameterizeUrl,
  parseLoose,
  setProperty,
  toText,
} from "../lib/definitionText.ts";
import { BLANK_DEFINITION, fieldResult, type ResultPath, sameExtraction } from "../lib/builder.ts";
import { useStoredState } from "../lib/storage.ts";
import { type Edit, isObject, type JsonObject, type Path } from "../lib/textEdits.ts";
import { useTextHistory } from "../lib/useTextHistory.ts";
import { useDebounced } from "../lib/useDebounced.ts";
import { useJob } from "../lib/useJob.ts";
import { JobStatus } from "../components/JobStatus.tsx";

export interface StudioDraft {
  text: string;
  format: DefinitionFormat;
  /** The saved scraper this draft came from, and the text as last saved. */
  scraper?: {
    id: string;
    title: string;
    description: string;
    revision: number;
    mine: boolean;
    savedText: string;
    savedFormat: DefinitionFormat;
  };
}

/** A draft that edits a saved scraper. */
export function draftFromScraper(scraper: ScraperDetail): StudioDraft {
  return {
    text: scraper.text,
    format: scraper.format,
    scraper: {
      id: scraper.id,
      title: scraper.title,
      description: scraper.description,
      revision: scraper.revision,
      mine: scraper.mine,
      savedText: scraper.text,
      savedFormat: scraper.format,
    },
  };
}

/** Inputs handed over by another view, applied once per `nonce`. */
export interface StudioPreset {
  url?: string;
  inputs?: Record<string, unknown>;
  /** Opens the page picker, starting here. */
  pick?: PickStart;
  nonce: number;
}

const NO_ISSUES: DefinitionIssue[] = [];

type ResultTab = "output" | "fields" | "log" | "health";
type InputMode = "inputs" | "url";

interface LooseDefinition {
  name?: string;
  description?: string;
  inputs?: InputsSchema;
  exampleInputs?: Record<string, unknown>;
  exampleUrl?: string;
  source?: { url?: unknown };
}

export function StudioView({
  draft,
  onDraftChange,
  preset,
  onBuildWithAi,
}: {
  draft: StudioDraft;
  onDraftChange: Dispatch<SetStateAction<StudioDraft>>;
  preset: StudioPreset | null;
  onBuildWithAi: () => void;
}) {
  const { text, format } = draft;
  const setText = useCallback(
    (next: string) => onDraftChange((current) => ({ ...current, text: next })),
    [onDraftChange],
  );
  const [view, setView] = useStoredState<"visual" | "code">("playground:studioView", "visual");

  // --- Parsing and validation -------------------------------------------------
  const loose = useMemo(() => {
    const value = parseLoose(text, format);
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as LooseDefinition)
      : undefined;
  }, [text, format]);
  // Keep the last definition that parsed, so the inputs form doesn't flicker while typing.
  const [lastGood, setLastGood] = useState<LooseDefinition | undefined>(loose);
  useEffect(() => {
    if (loose) setLastGood(loose);
  }, [loose]);
  const definition = loose ?? lastGood;

  const debounced = useDebounced(draft, 350);
  const validation = useQuery({
    queryKey: ["validate", debounced],
    queryFn: ({ signal }) => validateDefinition(debounced, signal),
    placeholderData: (previous) => previous,
  });
  const issues: EditorIssue[] = useMemo(
    () =>
      (validation.data?.issues ?? []).map((issue) => ({
        message: issue.pointer ? `${issue.pointer}: ${issue.message}` : issue.message,
        line: issue.line,
        column: issue.column,
      })),
    [validation.data],
  );
  const stale = debounced !== draft || validation.isFetching;

  // --- Inputs -----------------------------------------------------------------
  const [mode, setMode] = useState<InputMode>("inputs");
  const [values, setValues] = useState<InputValues>(() =>
    toValues(definition?.inputs, definition?.exampleInputs),
  );
  const [url, setUrl] = useState(definition?.exampleUrl ?? "");
  const name = definition?.name;

  // Example inputs edited in the definition show up in the form, except over values typed there.
  const formDefinition = useRef(definition);
  useEffect(() => {
    const before = formDefinition.current;
    formDefinition.current = definition;
    if (before && definition && before !== definition) {
      setValues((current) => followExamples(current, before, definition));
    }
  }, [definition]);

  /** Where to open the page picker, until the visual builder has opened it. */
  const [openPicker, setOpenPicker] = useState<PickStart | null>(null);
  const onPickerOpened = useCallback(() => setOpenPicker(null), []);

  // A different definition: start from its examples, or from what another view handed over.
  const [appliedPreset, setAppliedPreset] = useState(preset?.nonce);
  const [loads, setLoads] = useState(0);
  const appliedLoads = useRef(loads);
  useEffect(() => {
    if (preset && preset.nonce !== appliedPreset) {
      setAppliedPreset(preset.nonce);
      setValues(toValues(definition?.inputs, preset.inputs ?? definition?.exampleInputs));
      setUrl(preset.url ?? definition?.exampleUrl ?? "");
      setMode(preset.inputs || !preset.url ? "inputs" : "url");
      setOpenPicker(preset.pick ?? null);
      setNotice(null);
      if (preset.pick) setView("visual");
      return;
    }
    const loaded = appliedLoads.current !== loads;
    appliedLoads.current = loads;
    // Typing a new name in the visual builder is not another definition.
    if (!loaded && view === "visual") return;
    setValues(toValues(definition?.inputs, definition?.exampleInputs));
    setUrl(definition?.exampleUrl ?? "");
  }, [name, preset?.nonce, loads]);

  const fillExamples = () => {
    setValues(toValues(definition?.inputs, definition?.exampleInputs));
    setUrl(definition?.exampleUrl ?? "");
  };

  // --- Run and check ----------------------------------------------------------
  const [trace, setTrace] = useStoredState("playground:trace", true);
  const [checkMode, setCheckMode] = useStoredState<"shape" | "subset" | "exact">(
    "playground:checkMode",
    "shape",
  );
  const [minCoverage, setMinCoverage] = useStoredState<string>("playground:minCoverage", "");
  const [headers, setHeaders] = useStoredState<[string, string][]>("playground:headers", []);
  const [showHeaders, setShowHeaders] = useState(false);
  const [tab, setTab] = useState<ResultTab>("output");

  const run = useJob("run", { onSuccess: () => setTab((t) => (t === "health" ? "output" : t)) });
  const check = useJob("check", { onSuccess: () => setTab("health") });
  /** The definition the last run used, to tell which of its results still apply. */
  const [ran, setRan] = useState<JsonObject>();
  const runWith = useMemo(
    () => ({
      ...(mode === "url" ? { url } : { inputs: fromValues(definition?.inputs, values) }),
      headers: headersRecord(headers),
    }),
    [mode, url, definition?.inputs, values, headers],
  );
  const startRun = () => {
    setRan(isObject(loose) ? loose : undefined);
    run.mutate({ text, format, ...runWith, trace });
  };
  const startCheck = () =>
    check.mutate({
      text,
      format,
      mode: checkMode,
      ...(minCoverage !== "" ? { minCoverage: Number(minCoverage) } : {}),
      headers: headersRecord(headers),
    });

  const saveAsExample = () => {
    const data = run.data?.report.data;
    let next = setProperty(text, format, "example", data ?? null);
    if (next === undefined) return;
    next =
      mode === "url"
        ? setProperty(next, format, "exampleUrl", url)
        : setProperty(next, format, "exampleInputs", fromValues(definition?.inputs, values));
    if (next === undefined) return;
    setText(next);
    setNotice(null);
  };

  // --- Format and library -----------------------------------------------------
  const switchFormat = (to: DefinitionFormat) => {
    const converted = convert(text, format, to);
    if (converted !== undefined) {
      onDraftChange((current) => ({ ...current, text: converted, format: to }));
    }
  };

  // --- Saving to the account ------------------------------------------------
  const [showLibrary, setShowLibrary] = useState(false);
  const [saveAsNew, setSaveAsNew] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<unknown>(null);
  const invalidateScrapers = useInvalidateScrapers();
  const linked = draft.scraper?.mine ? draft.scraper : undefined;
  const unsaved = !linked || linked.savedText !== text || linked.savedFormat !== format;

  /** Records what was saved, keeping anything typed while the request was out. */
  const markSaved = (saved: ScraperDetail, savedText: string, savedFormat: DefinitionFormat) => {
    const next = draftFromScraper(saved).scraper!;
    onDraftChange((current) => ({ ...current, scraper: { ...next, savedText, savedFormat } }));
    void invalidateScrapers();
  };

  const save = async ({ force = false } = {}) => {
    if (!linked) {
      setSaveAsNew(true);
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const saved = await updateScraper(linked.id, {
        text,
        format,
        ...(force ? {} : { baseRevision: linked.revision }),
      });
      markSaved(saved, text, format);
    } catch (error) {
      setSaveError(error);
    } finally {
      setSaving(false);
    }
  };
  const conflict = saveError instanceof ApiError && saveError.details.code === "CONFLICT";

  const openSaved = async (id: string) => {
    const scraper = await getScraper(id);
    onDraftChange(draftFromScraper(scraper));
    setLoads((n) => n + 1);
    setShowLibrary(false);
    setSaveError(null);
    setNotice(null);
  };

  const parameterized = useMemo(() => parameterizeUrl(text, format), [text, format]);

  // --- Visual builder ---------------------------------------------------------
  const history = useTextHistory(text, format, setText);
  const [notice, setNotice] = useState<{ message: string; undo?: () => void } | null>(null);
  const [reveal, setReveal] = useState<{ pointer: string } | null>(null);
  const { edit: editText, undo: undoText } = history;
  const edit = useCallback(
    (edits: readonly Edit[], options: EditOptions = {}) => {
      const done = editText(edits, options.key);
      setNotice(
        !done
          ? {
              message:
                "That can't be changed here without changing something else. Use the code view.",
            }
          : options.notice
            ? { message: options.notice, undo: undoText }
            : null,
      );
      return done;
    },
    [editText, undoText],
  );
  const step = (move: () => void) => {
    move();
    setNotice(null);
  };
  const [showPresets, setShowPresets] = useState(false);
  /** Starts another definition, with a way back to unsaved work. */
  const startFrom = (next: unknown, message: string) => {
    const before = draft;
    onDraftChange({ text: toText(next, format), format });
    setLoads((n) => n + 1);
    setMode("inputs");
    setTab("output");
    setSaveError(null);
    run.cancel();
    check.cancel();
    setNotice(
      unsaved && text.trim() !== "" && text !== toText(BLANK_DEFINITION, format)
        ? {
            message,
            undo: () => {
              onDraftChange(before);
              setLoads((n) => n + 1);
            },
          }
        : null,
    );
  };
  const ai = useAi();
  const newItems: MenuItem[] = [
    {
      label: "Blank scraper",
      onSelect: () => startFrom(BLANK_DEFINITION, "Started a new scraper."),
    },
    {
      label: "From an example…",
      hint: "A small working scraper for each common kind of source",
      onSelect: () => setShowPresets(true),
    },
  ];
  if (ai.enabled) {
    newItems.push({
      label: (
        <>
          <AiIcon /> With AI
        </>
      ),
      hint:
        ai.left === 0
          ? "You have used today's AI generations"
          : "Name a page and what you want from it; AI writes the definition",
      disabled: ai.left === 0,
      onSelect: onBuildWithAi,
    });
  }

  const onEditorKeyDown = (e: KeyboardEvent) => {
    if (view !== "visual" || !(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "z") return;
    // Text boxes and code editors undo their own typing.
    if (e.target instanceof Element && e.target.closest("input, textarea, .cm-editor")) return;
    e.preventDefault();
    step(e.shiftKey ? history.redo : history.undo);
  };

  // Half-typed code can have any value as its name.
  const displayName = typeof name === "string" && name.trim() !== "" ? name : "Untitled scraper";

  const report = run.data?.report;
  const resultOf = useCallback(
    (path: Path, result: ResultPath) =>
      report && ran && isObject(loose) && sameExtraction(ran, loose, path)
        ? fieldResult(report, result)
        : undefined,
    [report, ran, loose],
  );
  const warnings = report?.diagnostics.filter((d) => d.level === "warning").length ?? 0;

  const resultTabs: [ResultTab, string, number | null][] = [
    ["output", "Output", null],
    ["fields", "Fields", report?.fields.length ?? null],
    ["log", "Log", report?.diagnostics.length ?? null],
    ["health", "Health", null],
  ];

  return (
    <div className="studio">
      <section
        className={view === "visual" ? "studio-editor visual panel" : "studio-editor panel"}
        onKeyDown={onEditorKeyDown}
      >
        <header className="editor-head">
          <div className="editor-document">
            <div className="definition-title">
              {draft.scraper ? (
                <Link
                  className="definition-name"
                  to={`/app/scrapers/${draft.scraper.id}`}
                  title={`${draft.scraper.title}: open the scraper's page`}
                >
                  {draft.scraper.title}
                </Link>
              ) : (
                <span className="definition-name" title={displayName}>
                  {displayName}
                </span>
              )}
              <span className="definition-state">
                {linked
                  ? `Revision ${linked.revision} · ${unsaved ? "unsaved changes" : "saved"}`
                  : "Not saved to your scrapers"}
              </span>
            </div>
            <div className="document-actions">
              <Menu label="New" items={newItems} />
              <button type="button" className="small" onClick={() => setShowLibrary(true)}>
                Open…
              </button>
              <div className="save-group">
                <button
                  type="button"
                  className={unsaved && linked ? "small primary" : "small"}
                  onClick={() => void save()}
                  disabled={saving || (linked !== undefined && !unsaved)}
                  title={
                    linked
                      ? `Save revision ${linked.revision + 1} of "${linked.title}"`
                      : "Save to your scrapers"
                  }
                >
                  {saving ? "Saving…" : linked ? "Save" : "Save…"}
                </button>
                {linked && (
                  <Menu
                    label=""
                    ariaLabel="More ways to save"
                    className={unsaved ? "small primary" : "small"}
                    items={[
                      {
                        label: "Save as new…",
                        hint: "Makes another scraper and leaves this one as it was saved",
                        onSelect: () => setSaveAsNew(true),
                      },
                    ]}
                  />
                )}
              </div>
            </div>
          </div>
          <div className="editor-toolbar">
            <div className="segmented" role="group" aria-label="Edit with">
              <button
                type="button"
                className={view === "visual" ? "active" : ""}
                aria-pressed={view === "visual"}
                onClick={() => setView("visual")}
              >
                Visual
              </button>
              <button
                type="button"
                className={view === "code" ? "active" : ""}
                aria-pressed={view === "code"}
                onClick={() => setView("code")}
                title="Edit the definition as JSON or YAML"
              >
                Code
              </button>
            </div>
            {view === "code" && (
              <div className="segmented" role="group" aria-label="Definition format">
                {(["json", "yaml"] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    className={format === f ? "active" : ""}
                    aria-pressed={format === f}
                    disabled={format !== f && loose === undefined}
                    title={
                      format !== f && loose === undefined
                        ? "Fix the syntax first"
                        : `Edit as ${f.toUpperCase()}`
                    }
                    onClick={() => switchFormat(f)}
                  >
                    {f.toUpperCase()}
                  </button>
                ))}
              </div>
            )}
            <span className="spacer" />
            {view === "visual" && (
              <span className="undo-buttons">
                <button
                  type="button"
                  className="ghost small"
                  disabled={!history.canUndo}
                  onClick={() => step(history.undo)}
                >
                  Undo
                </button>
                <button
                  type="button"
                  className="ghost small"
                  disabled={!history.canRedo}
                  onClick={() => step(history.redo)}
                >
                  Redo
                </button>
              </span>
            )}
            {view === "code" && parameterized !== undefined && (
              <button
                type="button"
                className="small make-input"
                title="Replace the literal source URL with a {+url} template and a url input, so the definition works for any page like this one"
                onClick={() => {
                  const literal = definition?.source?.url;
                  setText(parameterized);
                  setNotice(null);
                  if (typeof literal === "string") setValues((v) => ({ ...v, url: literal }));
                  setMode("inputs");
                }}
              >
                Make URL an input
              </button>
            )}
            <CopyButton
              ghost
              text={text}
              title={`Copy the definition as ${format.toUpperCase()}`}
            />
          </div>
        </header>
        {saveError !== null && (
          <div className="warning-box save-error">
            {conflict ? (
              <>
                <span>{errorDetails(saveError).message}</span>
                <button type="button" className="small" onClick={() => void save({ force: true })}>
                  Save over it
                </button>
                <button type="button" className="small" onClick={() => setSaveAsNew(true)}>
                  Save as new…
                </button>
              </>
            ) : (
              <span>
                <strong>Not saved:</strong> {errorDetails(saveError).message}
              </span>
            )}
            <button type="button" className="ghost small" onClick={() => setSaveError(null)}>
              Dismiss
            </button>
          </div>
        )}
        {view === "visual" ? (
          <VisualBuilder
            text={text}
            format={format}
            issues={validation.data?.issues ?? NO_ISSUES}
            edit={edit}
            resultOf={resultOf}
            reveal={reveal}
            onReplace={setText}
            onOpenCode={() => setView("code")}
            onOpenExamples={() => setShowPresets(true)}
            onBuildWithAi={onBuildWithAi}
            runWith={runWith}
            openPicker={openPicker}
            onPickerOpened={onPickerOpened}
          />
        ) : (
          <CodeEditor
            className="definition-editor"
            value={text}
            language={format}
            onChange={(next) => {
              setText(next);
              setNotice(null);
            }}
            issues={issues}
            ariaLabel="Definition"
          />
        )}
        <div className="builder-notice" role="status">
          {notice && (
            <>
              <span>{notice.message}</span>
              {notice.undo && (
                <button type="button" className="small" onClick={() => step(notice.undo!)}>
                  Undo
                </button>
              )}
            </>
          )}
        </div>
        <div className={`validation-bar ${issues.length > 0 ? "has-issues" : ""}`}>
          {validation.isError ? (
            <span className="danger-text">
              Validation unavailable: {errorDetails(validation.error).message}
            </span>
          ) : issues.length > 0 ? (
            <span className="danger-text">
              {plural(issues.length, "issue")}: {issues[0]!.message}
              {issues[0]!.line !== undefined && view === "code" && ` (line ${issues[0]!.line})`}
            </span>
          ) : validation.data ? (
            <span className="ok-text">✓ Valid definition</span>
          ) : (
            <span className="muted">Validating…</span>
          )}
          {view === "visual" && loose && validation.data?.issues[0]?.pointer && (
            <button
              type="button"
              className="ghost small"
              onClick={() => setReveal({ pointer: validation.data.issues[0]!.pointer })}
            >
              Show
            </button>
          )}
          {stale && <span className="muted"> · checking…</span>}
          <span className="spacer" />
          <a
            className="muted"
            href="https://github.com/andrewkucz/scrapeloom/blob/main/docs/definitions.md"
            target="_blank"
            rel="noreferrer"
          >
            Definition reference ↗
          </a>
        </div>
      </section>

      <section className="studio-side">
        <div className="panel run-panel">
          <div className="run-head">
            <div className="segmented" role="group" aria-label="Run with">
              <button
                type="button"
                className={mode === "inputs" ? "active" : ""}
                onClick={() => setMode("inputs")}
              >
                Inputs
              </button>
              <button
                type="button"
                className={mode === "url" ? "active" : ""}
                onClick={() => setMode("url")}
                title="Turn a page URL into inputs via the definition's urlPattern, url input, or source URL template"
              >
                From URL
              </button>
            </div>
            <span className="spacer" />
            <button type="button" className="ghost small" onClick={fillExamples}>
              Use example inputs
            </button>
          </div>

          {mode === "inputs" ? (
            <InputsForm schema={definition?.inputs} values={values} onChange={setValues} />
          ) : (
            <div className="field">
              <label htmlFor="run-url">Page URL</label>
              <input
                id="run-url"
                type="text"
                inputMode="url"
                spellCheck={false}
                placeholder="https://…"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
              />
              <span className="muted small-text">
                Matched against <code>urlPattern</code>, then a <code>url</code> input, then the
                source URL template.
              </span>
            </div>
          )}

          <div className="run-options">
            <label className="check inline">
              <input type="checkbox" checked={trace} onChange={(e) => setTrace(e.target.checked)} />
              Trace fields
            </label>
            <button type="button" className="ghost small" onClick={() => setShowHeaders((v) => !v)}>
              Headers {headers.length > 0 && <span className="chip-count">{headers.length}</span>}{" "}
              {showHeaders ? "▴" : "▾"}
            </button>
          </div>
          {showHeaders && <HeadersEditor value={headers} onChange={setHeaders} />}

          <div className="run-actions">
            <button
              type="button"
              className="primary"
              disabled={run.isPending}
              onClick={startRun}
              title="runWithReport(): output plus coverage, trace, diagnostics and the request log"
            >
              {run.isPending ? "Running…" : "▶ Run"}
            </button>
            <div className="check-group">
              <button
                type="button"
                disabled={check.isPending}
                onClick={startCheck}
                title="checkScraper(): run with the definition's example inputs and compare against its example"
              >
                {check.isPending ? "Checking…" : "Health check"}
              </button>
              <select
                value={checkMode}
                onChange={(e) => setCheckMode(e.target.value as typeof checkMode)}
                aria-label="Comparison mode"
              >
                <option value="shape">shape</option>
                <option value="subset">subset</option>
                <option value="exact">exact</option>
              </select>
              <input
                type="number"
                min={0}
                max={1}
                step={0.05}
                placeholder="min cov."
                value={minCoverage}
                onChange={(e) => setMinCoverage(e.target.value)}
                aria-label="Minimum coverage"
                title="Minimum field coverage (0–1); below it the check is degraded"
              />
            </div>
          </div>
        </div>

        <div className="panel results">
          <nav className="subtabs" aria-label="Run results">
            {resultTabs.map(([key, label, count]) => (
              <button
                key={key}
                type="button"
                className={tab === key ? "subtab active" : "subtab"}
                onClick={() => setTab(key)}
              >
                {label}
                {count !== null && count > 0 && (
                  <span
                    className={key === "log" && warnings > 0 ? "chip-count warn" : "chip-count"}
                  >
                    {count}
                  </span>
                )}
                {key === "health" && check.data && <StatusDot status={check.data.result.status} />}
              </button>
            ))}
            {report && <span className="muted run-time">{formatMs(report.durationMs)}</span>}
          </nav>

          <div className="results-body">
            {tab === "health" ? (
              check.isPending ? (
                <JobStatus
                  progress={check.progress}
                  running="Running the health check against the live site…"
                  onCancel={check.cancel}
                />
              ) : check.isError && !isCancellation(check.error) ? (
                <ErrorBox error={errorDetails(check.error)} title="Check failed" />
              ) : check.data ? (
                <HealthPanel result={check.data.result} />
              ) : (
                <Empty>
                  <strong>Health check</strong> runs the definition with its{" "}
                  <code>exampleInputs</code> (or <code>exampleUrl</code>) against the live site and
                  compares the output with its <code>example</code>, reporting <code>ok</code>,{" "}
                  <code>degraded</code>, <code>broken</code>, <code>blocked</code>,{" "}
                  <code>unreachable</code> or <code>invalid</code>.
                </Empty>
              )
            ) : run.isPending ? (
              <JobStatus progress={run.progress} running="Running…" onCancel={run.cancel} />
            ) : run.isError && !isCancellation(run.error) ? (
              <ErrorBox error={errorDetails(run.error)} title="Run failed" />
            ) : !report ? (
              <Empty>
                Run the definition to see its output, field coverage and a trace of every field.
              </Empty>
            ) : tab === "output" ? (
              <OutputPanel data={report.data} onUseAsExample={saveAsExample} />
            ) : tab === "fields" ? (
              <FieldsPanel
                fields={report.fields}
                trace={report.trace}
                truncated={report.traceTruncated}
              />
            ) : (
              <LogPanel diagnostics={report.diagnostics} requests={report.requests} />
            )}
          </div>
        </div>
      </section>

      {showPresets && (
        <PresetsDialog
          onPick={(preset) => {
            setShowPresets(false);
            startFrom(preset.definition, `Opened the example “${preset.title}”.`);
          }}
          onClose={() => setShowPresets(false)}
        />
      )}
      {showLibrary && (
        <LibraryDialog
          onOpen={(scraper) => void openSaved(scraper.id)}
          onClose={() => setShowLibrary(false)}
        />
      )}
      {saveAsNew && (
        <SaveDialog
          initial={{
            title: draft.scraper && !linked ? draft.scraper.title : (name ?? ""),
            description: draft.scraper?.description ?? definition?.description ?? "",
            visibility: "private",
          }}
          definition={loose}
          heading={linked ? "Save as a new scraper" : "Save to your scrapers"}
          onSave={async (details) => {
            const saved = await createScraper({ text, format, ...details });
            markSaved(saved, text, format);
            setSaveAsNew(false);
            setSaveError(null);
          }}
          onClose={() => setSaveAsNew(false)}
        />
      )}
    </div>
  );
}
