import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { AiButton } from "../Ai.tsx";
import type { DefinitionFormat } from "../../../server/types.ts";
import { BLANK_DEFINITION } from "../../lib/builder.ts";
import { toText } from "../../lib/definitionText.ts";
import { getAt, isObject, type JsonObject, parseText } from "../../lib/textEdits.ts";
import { type BuilderState, BuilderContext, type PickRequest, type PickStart } from "./context.ts";
import {
  AdvancedSection,
  BasicsSection,
  ExtractSection,
  InputsSection,
  PagesSection,
  SourceSection,
} from "./sections.tsx";
import { type RunWith, usePickerPage } from "./usePickerPage.ts";
import "../../builder.css";

const Picker = lazy(() => import("./Picker.tsx").then((m) => ({ default: m.Picker })));

/**
 * Edits a definition with forms. It holds no definition of its own: it reads
 * the text, and every change is an edit to that text.
 */
export function VisualBuilder({
  text,
  format,
  issues,
  edit,
  resultOf,
  reveal,
  onReplace,
  onOpenCode,
  onOpenExamples,
  onBuildWithAi,
  runWith,
  openPicker,
  onPickerOpened,
}: Omit<BuilderState, "definition" | "pick"> & {
  text: string;
  format: DefinitionFormat;
  /** Starts over with this text, for a document with nothing in it. */
  onReplace: (text: string) => void;
  onOpenCode: () => void;
  onOpenExamples: () => void;
  onBuildWithAi: () => void;
  /** What a run would use, to load the page the same way for the picker. */
  runWith: RunWith;
  /** Opens the page picker here once, then calls `onPickerOpened`. */
  openPicker: PickStart | null;
  onPickerOpened: () => void;
}) {
  const parsed = useMemo((): { definition: JsonObject } | { problem: string; blank: boolean } => {
    const blank = text.trim() === "";
    try {
      const value = parseText(text, format);
      if (isObject(value)) return { definition: value };
      return { problem: "The text is not a definition.", blank: blank || value === null };
    } catch (error) {
      return { problem: error instanceof Error ? error.message.split("\n")[0]! : "", blank };
    }
  }, [text, format]);
  const definition = "definition" in parsed ? parsed.definition : null;

  const [picking, setPicking] = useState<PickRequest | null>(null);
  const page = usePickerPage(definition, runWith);
  useEffect(() => {
    if (!openPicker) return;
    setPicking({ scope: ["extract"], start: openPicker });
    onPickerOpened();
  }, [openPicker, onPickerOpened]);

  const state = useMemo(
    (): BuilderState | null =>
      definition && { definition, format, issues, edit, resultOf, reveal, pick: setPicking },
    [definition, format, issues, edit, resultOf, reveal],
  );

  // Scroll to an issue once the parts around it have opened.
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!reveal) return;
    const timer = setTimeout(() => {
      const parts = [...(root.current?.querySelectorAll<HTMLElement>("[data-pointer]") ?? [])];
      const { pointer } = reveal;
      const nearest = parts
        .filter((part) => `${pointer}/`.startsWith(`${part.dataset.pointer}/`))
        .sort((a, b) => a.dataset.pointer!.length - b.dataset.pointer!.length)
        .at(-1);
      nearest?.scrollIntoView({ block: "center" });
      nearest
        ?.querySelector<HTMLElement>("input, select, textarea, button")
        ?.focus({ preventScroll: true });
    }, 50);
    return () => clearTimeout(timer);
  }, [reveal]);

  // Starting over replaces the button that had the focus.
  const started = useRef(false);
  useEffect(() => {
    if (!state || !started.current) return;
    started.current = false;
    root.current?.querySelector<HTMLElement>("input")?.focus();
  }, [state]);

  if (!state) {
    const { problem, blank } = parsed as { problem: string; blank: boolean };
    return (
      <div className="vb vb-unreadable">
        {blank ? (
          <>
            <strong>There is no definition yet</strong>
            <button
              type="button"
              className="primary"
              onClick={() => {
                started.current = true;
                onReplace(toText(BLANK_DEFINITION, format));
              }}
            >
              Start a new scraper
            </button>
          </>
        ) : (
          <>
            <strong>This {format.toUpperCase()} cannot be read, so it cannot be shown here</strong>
            <span className="vb-hint">{problem}</span>
            <button type="button" className="primary" onClick={onOpenCode}>
              Fix it in the code view
            </button>
            <span className="vb-hint">Nothing has been changed.</span>
          </>
        )}
      </div>
    );
  }
  return (
    <BuilderContext value={state}>
      <div className="vb" ref={root}>
        {untouched(state.definition) && (
          <div className="vb-start">
            <span>Fill in the form, or change a scraper that already works.</span>
            <span className="vb-start-actions">
              <button type="button" className="small" onClick={onOpenExamples}>
                Start from an example…
              </button>
              <AiButton small onClick={onBuildWithAi}>
                Build it with AI
              </AiButton>
            </span>
          </div>
        )}
        <BasicsSection />
        <SourceSection />
        <InputsSection />
        <ExtractSection />
        <PagesSection />
        <AdvancedSection onOpenCode={onOpenCode} />
      </div>
      {picking && (
        <Suspense fallback={null}>
          <Picker request={picking} page={page} onClose={() => setPicking(null)} />
        </Suspense>
      )}
    </BuilderContext>
  );
}

/** Whether nothing says yet what to scrape. */
function untouched(definition: JsonObject): boolean {
  const url = getAt(definition, ["source", "url"]);
  const fields = getAt(definition, ["extract", "fields"]);
  return url === "" && isObject(fields) && Object.keys(fields).length === 0;
}
