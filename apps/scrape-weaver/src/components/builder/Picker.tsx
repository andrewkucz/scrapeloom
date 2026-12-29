import { type FormEvent, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { errorDetails, isCancellation } from "../../api.ts";
import { describeExtractor, fieldNameProblem, setSource, takeOf } from "../../lib/builder.ts";
import {
  dataName,
  dataOptions,
  type DataPath,
  dataPointer,
  previewData,
  searchData,
  selectData,
} from "../../lib/pick/data.ts";
import {
  describeElement,
  elementOptions,
  inScripts,
  queryAll,
  searchElements,
  selectElements,
  suggestName,
  takesOf,
} from "../../lib/pick/html.ts";
import {
  addPick,
  becomesRoot,
  containersOf,
  optionsFor,
  type PickOption,
  replacePick,
  scopeChain,
  scopeOf,
} from "../../lib/pick/scope.ts";
import { deepEqual, getAt, isObject, type Path } from "../../lib/textEdits.ts";
import { Dialog, ErrorBox, plural } from "../common.tsx";
import { JobStatus } from "../JobStatus.tsx";
import { type PickRequest, useBuilder } from "./context.ts";
import { DataTree } from "./DataTree.tsx";
import { PageFrame } from "./PageFrame.tsx";
import type { PickerPage } from "./usePickerPage.ts";
import "../../picker.css";

const NONE: never[] = [];

/** The page a scraper reads, to choose what it collects by clicking or searching. */
export function Picker({
  request,
  page,
  onClose,
}: {
  request: PickRequest;
  page: PickerPage;
  onClose: () => void;
}) {
  const { definition, edit } = useBuilder();
  const address = getAt(definition, ["source", "url"]);
  const blank = typeof address !== "string" || address.trim() === "";
  const { load, key } = page;
  useEffect(() => {
    if (!blank) load();
  }, [key, blank]);

  const title =
    "target" in request ? (
      <>
        Pick <em>{request.label}</em> from the page
      </>
    ) : (
      "Pick from the page"
    );
  return (
    <Dialog
      title={title}
      subtitle={page.page?.url}
      size="full"
      onClose={onClose}
      actions={
        <button
          type="button"
          className="small"
          disabled={blank || page.pending}
          onClick={() => load({ again: true })}
        >
          Reload page
        </button>
      }
    >
      {blank ? (
        <AddressForm onSubmit={(url) => edit([setSource(["source"], "url", url)])} />
      ) : page.pending ? (
        <div className="pk-message">
          <JobStatus progress={page.progress} running="Loading the page…" onCancel={onClose} />
        </div>
      ) : page.error && !isCancellation(page.error) ? (
        <div className="pk-message">
          <ErrorBox error={errorDetails(page.error)} title="The page did not load" />
        </div>
      ) : page.page ? (
        <PagePicker
          key={page.key + page.page.url}
          request={request}
          content={page.page.page}
          url={page.page.url}
          onClose={onClose}
        />
      ) : (
        <div className="pk-message">
          {page.empty ? "The page came back empty, so there is nothing to pick." : "Loading…"}
        </div>
      )}
    </Dialog>
  );
}

function AddressForm({ onSubmit }: { onSubmit: (url: string) => void }) {
  const [url, setUrl] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const text = url.trim();
    if (text !== "") onSubmit(/^[a-z][a-z\d+.-]*:/i.test(text) ? text : `https://${text}`);
  };
  return (
    <form className="pk-message pk-address" onSubmit={submit}>
      <label htmlFor="pk-address">Which page or API should it read?</label>
      <div className="pk-row">
        <input
          id="pk-address"
          type="text"
          inputMode="url"
          autoFocus
          spellCheck={false}
          placeholder="https://example.com/products"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
        />
        <button type="submit" className="primary" disabled={url.trim() === ""}>
          Load
        </button>
      </div>
    </form>
  );
}

type Target = Element | DataPath;
const isElement = (target: Target): target is Element => !Array.isArray(target);

function PagePicker({
  request,
  content,
  url,
  onClose,
}: {
  request: PickRequest;
  content: unknown;
  url: string;
  onClose: () => void;
}) {
  const { definition, edit } = useBuilder();
  const markup = typeof content === "string" && getAt(definition, ["source", "type"]) === "html";
  const [document, setDocument] = useState<Document | null>(null);
  const [scope, setScope] = useState<Path>("scope" in request ? request.scope : ["extract"]);
  const targetPath = "target" in request ? request.target : null;
  const target = targetPath && getAt(definition, targetPath);
  const targetExtractor = isObject(target) ? target : null;
  const structured =
    targetExtractor !== null &&
    (targetExtractor.fields !== undefined || targetExtractor.extract !== undefined);

  // --- Where picks are read from ----------------------------------------------
  const chain = useMemo(
    () => scopeChain(definition, targetPath ? (scopeOf(targetPath) ?? null) : scope),
    [definition, scope, targetPath],
  );
  const containers = useMemo((): Target[] => {
    if (!chain) return [];
    if (!markup) return containersOf<DataPath>([], chain, (c, e) => selectData(content, c, e));
    return document
      ? containersOf<Document | Element>(document, chain, selectElements).filter(
          (container): container is Element => container !== document,
        )
      : [];
  }, [chain, markup, document, content]);
  const elements = containers as Element[];
  const wholePage = !chain?.some((extractor) => "css" in extractor || "path" in extractor);
  const roots = useMemo(
    (): (Document | Element)[] => (wholePage && document ? [document] : elements),
    [wholePage, document, elements],
  );
  const places = containers as DataPath[];
  const repeated = chain?.findLast((extractor) => extractor.all === true);

  // Undone while picking inside it: go back to the whole page.
  const gone = !targetPath && getAt(definition, scope) === undefined;
  useEffect(() => {
    if (gone) setScope(["extract"]);
  }, [gone]);

  // --- The choice -------------------------------------------------------------
  const [picked, setPicked] = useState<Target | null>(null);
  const [take, setTake] = useState("value:text");
  const [choice, setChoice] = useState("one");
  const [name, setName] = useState<string | null>(null);
  const [focus, setFocus] = useState<{ element: Element } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const panel = useRef<HTMLDivElement>(null);

  const select = (next: Target, wanted?: string) => {
    setPicked(next);
    setName(null);
    setMessage(null);
    if (isElement(next)) {
      const takes = takesOf(next, url);
      const current = targetExtractor && !structured ? takeOf(targetExtractor) : undefined;
      const keep = takes.find((t) => t.value === (wanted ?? current));
      setTake((keep ?? takes[0])?.value ?? "value:text");
    }
  };

  // Changing a selector starts from what it finds now.
  const started = useRef(false);
  useEffect(() => {
    if (started.current || !targetExtractor || (markup && !document)) return;
    started.current = true;
    if (markup) {
      const [first] = roots.flatMap((root) => selectElements(root, targetExtractor));
      if (!first) return;
      select(first);
      setFocus({ element: first });
    } else {
      const [first] = places.flatMap((place) => selectData(content, place, targetExtractor));
      if (first && first.length > 0) select(first);
    }
  }, [document, targetExtractor]);

  const takes = useMemo(
    () => (picked && isElement(picked) ? takesOf(picked, url) : NONE),
    [picked, url],
  );
  const all = useMemo((): PickOption[] => {
    if (!picked) return NONE;
    return isElement(picked)
      ? elementOptions(roots, picked, take, url)
      : dataOptions(content, places, picked);
  }, [picked, roots, places, take, url, content]);
  const options = targetExtractor ? optionsFor(targetExtractor, all) : all;
  const option = options.find((o) => o.id === choice) ?? options[0];
  // The last kind of choice carries over to the next pick, not one particular list.
  useEffect(() => {
    if (options.length > 0 && !options.some((o) => o.id === choice)) setChoice(options[0]!.id);
  }, [options, choice]);

  /** What the choice (or, with nothing picked, the current selector) collects on this page. */
  const collected = useMemo((): Target[] => {
    const extractor = option ? option.extractor : targetExtractor;
    if (!extractor) return NONE;
    if (markup) {
      const items = option?.item
        ? roots.flatMap((root) => queryAll(root, String(option.item!.css)))
        : roots;
      if (option?.item && structured) return items as Element[];
      return items.flatMap((item) => {
        const found = selectElements(item, extractor);
        return extractor.all === true ? found : found.slice(0, 1);
      });
    }
    const items = option?.item
      ? places.flatMap((place) => selectData(content, place, option.item!))
      : places;
    if (option?.item && (structured || option.fields)) return items;
    return items.flatMap((item) => selectData(content, item, extractor));
  }, [option, targetExtractor, markup, roots, places, content, structured]);
  const highlightItems = useMemo(
    () =>
      markup && option?.item && !structured
        ? roots.flatMap((root) => queryAll(root, String(option.item!.css)))
        : wholePage
          ? NONE
          : elements,
    [markup, option, structured, roots, wholePage, elements],
  );

  // --- Adding -----------------------------------------------------------------
  const into = getAt(definition, scope);
  const existing = isObject(into) && isObject(into.fields) ? Object.keys(into.fields) : [];
  const suggested = !picked ? "" : isElement(picked) ? suggestName(picked, take) : dataName(picked);
  // Fields of a new list only clash with each other.
  const taken = option?.kind === "objects" ? NONE : existing;
  const free = useMemo(() => {
    if (!taken.includes(suggested)) return suggested;
    for (let i = 2; ; i++) if (!taken.includes(`${suggested}${i}`)) return `${suggested}${i}`;
  }, [taken.join("\n"), suggested]);
  const already =
    option && option.kind !== "objects"
      ? existing.find((field) => deepEqual(getAt(into, ["fields", field]), option.extractor))
      : undefined;
  const finalName = name ?? free;
  const problem = option?.fields ? undefined : fieldNameProblem(finalName, taken);

  const confirm = (e?: FormEvent) => {
    e?.preventDefault();
    if (!option || (!targetPath && problem)) return;
    if (targetPath && targetExtractor) {
      if (
        edit(
          replacePick(
            targetPath,
            targetExtractor,
            option,
            picked && isElement(picked) ? take : null,
          ),
        )
      ) {
        onClose();
      }
      return;
    }
    const result = addPick(definition, scope, finalName, option);
    if (!edit(result.edits)) {
      setMessage("That could not be added here. Use the code view.");
      return;
    }
    setScope(result.scope);
    setPicked(null);
    setName(null);
    setChoice("one");
    setMessage(
      `Added ${result.added.join(", ")}. ${
        option.kind === "objects"
          ? "Now pick more from any one of the highlighted parts."
          : "Pick the next thing, or close when you are done."
      }`,
    );
  };

  // --- Search -----------------------------------------------------------------
  const [query, setQuery] = useState("");
  const deferred = useDeferredValue(query);
  const results = useMemo(() => {
    if (deferred.trim() === "") return null;
    if (!markup) {
      const { hits, total } = searchData(content, places, deferred);
      return {
        total,
        hits: hits.map(({ path, text }) => ({
          target: path as Target,
          take: undefined as string | undefined,
          where: dataPointer(path),
          text,
        })),
      };
    }
    const { hits, total } = searchElements(roots, deferred);
    return {
      total,
      hits: hits.map((hit) => ({
        target: hit.element as Target,
        take: hit.take as string | undefined,
        where:
          describeElement(hit.element) +
          (hit.take.startsWith("attr:") ? ` ${hit.take.slice(5)}` : ""),
        text: hit.text,
      })),
    };
  }, [deferred, markup, content, places, roots]);
  const bySelector = useMemo(() => {
    const selector = deferred.trim();
    // A plain word is a valid selector too; only offer what looks meant as one.
    if (!markup || !/[.#[>:]|^(?:h[1-6]|a|p|li|tr|td|img|table|article|section)$/.test(selector)) {
      return NONE;
    }
    return roots.flatMap((root) => queryAll(root, selector));
  }, [deferred, markup, roots]);
  const go = (next: Target, wanted?: string) => {
    select(next, wanted);
    if (isElement(next)) setFocus({ element: next });
  };
  const at = results?.hits.findIndex((hit) => hit.target === picked) ?? -1;
  const step = (by: number) => {
    const hits = results?.hits ?? [];
    const hit = hits.at((at === -1 ? (by > 0 ? 0 : -1) : at + by) % hits.length);
    if (hit) go(hit.target, hit.take);
  };

  // --- Rendering ----------------------------------------------------------------
  const trail: Element[] = [];
  if (picked && isElement(picked)) {
    for (let e: Element | null = picked; e && trail.length < 5; e = e.parentElement) {
      if (["html", "body"].includes(e.localName)) break;
      if (!wholePage && !elements.some((item) => item.contains(e))) break;
      trail.unshift(e);
    }
  }
  const pageText = document?.body.textContent?.replace(/\s+/g, "").length ?? Infinity;
  const matchPointers = useMemo(
    () => new Set(markup ? [] : (collected as DataPath[]).map(dataPointer)),
    [markup, collected],
  );
  const scopePointers = useMemo(
    () => new Set(markup || wholePage ? [] : places.map(dataPointer)),
    [markup, wholePage, places],
  );
  const nothingRepeats = !wholePage && containers.length === 0 && (!markup || document !== null);
  const noun = markup ? "page" : "data";

  return (
    <div className="pk">
      <div className="pk-page">
        {markup ? (
          <PageFrame
            html={content}
            url={url}
            onReady={setDocument}
            onPick={select}
            scopes={highlightItems}
            matches={collected as Element[]}
            selected={picked as Element | null}
            focus={focus}
          />
        ) : (
          <DataTree
            data={content}
            selected={picked as DataPath | null}
            matches={matchPointers}
            scopes={scopePointers}
            onPick={select}
          />
        )}
      </div>

      <div className="pk-panel" ref={panel}>
        <div className="pk-search">
          <input
            type="search"
            className="search"
            // On a phone the keyboard would cover the page.
            autoFocus={matchMedia("(pointer: fine)").matches}
            placeholder={
              markup ? "Search text, links or a CSS selector" : "Search names and values"
            }
            aria-label={`Search the ${noun}`}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                step(e.shiftKey ? -1 : 1);
              } else if (e.key === "Escape" && query !== "") {
                e.preventDefault();
                setQuery("");
              }
            }}
          />
          {results && (
            <div className="pk-results">
              {bySelector.length > 0 && (
                <button type="button" className="pk-hit" onClick={() => go(bySelector[0]!)}>
                  <span className="pk-hit-text">
                    {plural(bySelector.length, "element")} for this selector
                  </span>
                  <code>{deferred.trim()}</code>
                </button>
              )}
              {results.hits.map((hit, i) => (
                <button
                  key={i}
                  type="button"
                  className={i === at ? "pk-hit active" : "pk-hit"}
                  aria-current={i === at || undefined}
                  onClick={() => go(hit.target, hit.take)}
                >
                  <Match text={hit.text} query={deferred} />
                  <code>{hit.where}</code>
                </button>
              ))}
              {results.total > results.hits.length && (
                <span className="vb-hint">
                  The first {results.hits.length} of {results.total}
                </span>
              )}
              {results.total === 0 && bySelector.length === 0 && (
                <p className="vb-hint">
                  Nothing here says “{deferred.trim()}”.{" "}
                  {document && inScripts(document, deferred)
                    ? "It is in data inside the page’s scripts: change the type to “Data inside a page” to pick it."
                    : markup
                      ? "If you see it in your browser, scripts add it later: the Network tab in Inspect can find where it comes from."
                      : ""}
                </p>
              )}
            </div>
          )}
        </div>

        <div className="pk-scope">
          {targetPath ? (
            <span>Click what this should find instead.</span>
          ) : nothingRepeats ? (
            <span className="warn-text">
              {repeated ? "The repeated part" : "The part these fields are in"} is not on this page,
              so nothing can be picked inside it. Change its selector first.
            </span>
          ) : wholePage ? (
            <span>Picking from the whole {noun}.</span>
          ) : (
            <span>
              Picking inside {containers.length === 1 ? "" : "each of "}
              <strong>{plural(containers.length, markup ? "part" : "item")}</strong>{" "}
              {repeated && <code>{String(repeated.css ?? repeated.path)}</code>}
            </span>
          )}
          {!targetPath && scope.length > 1 && (
            <button
              type="button"
              className="ghost small"
              onClick={() => {
                setScope(scope.slice(0, -2));
                setPicked(null);
              }}
            >
              ↑ Leave this list
            </button>
          )}
        </div>

        <div className="pk-live" role="status">
          {message}
        </div>

        {picked && options.length === 0 ? (
          <p className="vb-hint">
            {all.length === 0
              ? "That is outside the highlighted parts, which is where these fields are read from."
              : "Nothing repeats around this. Pick something inside one of the repeated parts."}
          </p>
        ) : picked && option ? (
          <form className="pk-choice" onSubmit={confirm}>
            {trail.length > 1 && (
              <nav className="pk-trail" aria-label="Around the element">
                {trail.map((element) => (
                  <button
                    key={trail.indexOf(element)}
                    type="button"
                    className={element === picked ? "active" : ""}
                    aria-current={element === picked || undefined}
                    title={element === picked ? undefined : "Pick this instead"}
                    onClick={() => select(element)}
                  >
                    {describeElement(element)}
                  </button>
                ))}
              </nav>
            )}

            {takes.length > 0 && !structured && (
              <fieldset className="pk-takes">
                <legend>Take its</legend>
                {takes.map((t) => (
                  <label key={t.value} className={t.value === take ? "pk-take active" : "pk-take"}>
                    <input
                      type="radio"
                      name="pk-take"
                      checked={t.value === take}
                      onChange={() => {
                        setTake(t.value);
                        setName(null);
                      }}
                    />
                    <strong>{t.label}</strong>
                    <span>{t.sample}</span>
                  </label>
                ))}
              </fieldset>
            )}

            {options.length > 1 && (
              <fieldset className="pk-takes">
                <legend>Collect</legend>
                {options.map((o) => (
                  <label key={o.id} className={o === option ? "pk-take active" : "pk-take"}>
                    <input
                      type="radio"
                      name="pk-option"
                      checked={o === option}
                      onChange={() => setChoice(o.id)}
                    />
                    <strong>{optionLabel(o, repeated !== undefined)}</strong>
                    <span>{optionDetail(o)}</span>
                  </label>
                ))}
              </fieldset>
            )}

            <div className="pk-finds">
              <code>
                {describeExtractor(option.item && structured ? option.item : option.extractor)}
              </code>
              {option.found < option.total && (
                <span className="warn-text">
                  In {option.found} of {option.total}; the others stay empty
                </span>
              )}
              {!structured && !option.fields && (
                <ul>
                  {option.samples.slice(0, 3).map((sample, i) => (
                    <li key={i}>{previewData(sample).slice(0, 120) || "(empty)"}</li>
                  ))}
                </ul>
              )}
            </div>

            {targetPath ? (
              <button type="submit" className="primary">
                Use this
              </button>
            ) : option.fields ? (
              <>
                <span className="vb-hint">Fields: {Object.keys(option.fields).join(", ")}</span>
                <button type="submit" className="primary">
                  Add {plural(Object.keys(option.fields).length, "field")}
                </button>
              </>
            ) : (
              <>
                <label className="pk-name">
                  <span>Field name</span>
                  <input
                    type="text"
                    className="mono"
                    spellCheck={false}
                    autoComplete="off"
                    value={finalName}
                    aria-invalid={problem !== undefined || undefined}
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>
                {already && <span className="vb-hint">Already collected as “{already}”.</span>}
                {problem && <span className="vb-issue">{problem}</span>}
                <button type="submit" className="primary" disabled={problem !== undefined}>
                  {option.kind === "objects"
                    ? becomesRoot(definition, scope)
                      ? "Start this list"
                      : "Add as a list"
                    : "Add field"}
                </button>
              </>
            )}
          </form>
        ) : (
          !message &&
          !nothingRepeats && (
            <p className="vb-hint">
              {markup
                ? "Click anything on the page, or search for something you can see on it."
                : "Click a value, or search for one."}
              {pageText < 200 &&
                " This page has very little text before its scripts run. The Network tab in Inspect can show the API behind it."}
            </p>
          )
        )}

        {!targetPath && existing.length > 0 && (
          <div className="pk-added">
            <h3>Collected {scope.length > 1 || repeated ? "for each" : "so far"}</h3>
            <ul>
              {existing.map((field) => (
                <li key={field}>
                  <code>{field}</code>
                  <span>{describeExtractor(getAt(into, ["fields", field]))}</span>
                  <button
                    type="button"
                    className="ghost small vb-icon"
                    aria-label={`Remove ${field}`}
                    title={`Remove ${field}`}
                    onClick={() => {
                      if (edit([{ op: "remove", path: [...scope, "fields", field] }])) {
                        setMessage(`Removed ${field}.`);
                      }
                    }}
                  >
                    ✕
                  </button>
                </li>
              ))}
            </ul>
            <button type="button" onClick={onClose}>
              Done
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function optionLabel(option: PickOption, inList: boolean): string {
  switch (option.kind) {
    case "one":
      return inList ? "One value per item" : "Just this one";
    case "list":
      return `All ${option.found} like it`;
    case "objects":
      return option.fields
        ? `All ${option.total} items, with their fields`
        : `An object for each of ${option.total}`;
  }
}

function optionDetail(option: PickOption): string {
  switch (option.kind) {
    case "one":
      return "A single value";
    case "list":
      return "A list of values";
    case "objects":
      return `Each ${describeExtractor(option.item)}, to add more fields to`;
  }
}

/** The text around the first match, with the match marked. */
function Match({ text, query }: { text: string; query: string }) {
  const needle = query.trim().replace(/\s+/g, " ").toLowerCase();
  const i = text.toLowerCase().indexOf(needle);
  if (i === -1) return <span className="pk-hit-text">{text.slice(0, 100)}</span>;
  const from = Math.max(0, i - 30);
  return (
    <span className="pk-hit-text">
      {from > 0 && "…"}
      {text.slice(from, i)}
      <mark>{text.slice(i, i + needle.length)}</mark>
      {text.slice(i + needle.length, i + needle.length + 80)}
    </span>
  );
}
