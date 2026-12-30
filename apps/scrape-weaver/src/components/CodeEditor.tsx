import { html } from "@codemirror/lang-html";
import { json } from "@codemirror/lang-json";
import { xml } from "@codemirror/lang-xml";
import { yaml } from "@codemirror/lang-yaml";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { lintGutter, setDiagnostics, type Diagnostic } from "@codemirror/lint";
import { openSearchPanel, SearchQuery, setSearchQuery } from "@codemirror/search";
import { Annotation, Compartment, EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { basicSetup } from "codemirror";
import { useEffect, useRef } from "react";

export type EditorLanguage = "json" | "yaml" | "html" | "xml" | "text";

/** A problem to underline, by 1-based line and column. */
export interface EditorIssue {
  message: string;
  line?: number;
  column?: number;
  severity?: "error" | "warning" | "info";
}

const LANGUAGES: Record<EditorLanguage, () => Extension> = {
  json: () => json(),
  yaml: () => yaml(),
  html: () => html(),
  xml: () => xml(),
  text: () => [],
};

// Colors come from CSS variables, so the editor follows the light/dark theme.
const highlight = HighlightStyle.define([
  { tag: [tags.propertyName, tags.definition(tags.propertyName)], color: "var(--syn-key)" },
  { tag: [tags.string, tags.special(tags.string)], color: "var(--syn-string)" },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], color: "var(--syn-literal)" },
  { tag: [tags.keyword, tags.tagName], color: "var(--syn-keyword)" },
  { tag: [tags.attributeName], color: "var(--syn-key)" },
  { tag: [tags.comment, tags.meta], color: "var(--muted)", fontStyle: "italic" },
  { tag: [tags.punctuation, tags.bracket, tags.separator], color: "var(--muted)" },
]);

const theme = EditorView.theme({
  "&": { height: "100%", fontSize: "12.5px", backgroundColor: "var(--code-bg)" },
  ".cm-scroller": { fontFamily: "var(--mono)", lineHeight: "1.55" },
  ".cm-content": { caretColor: "var(--text-h)" },
  ".cm-gutters": {
    backgroundColor: "var(--code-bg)",
    color: "var(--muted)",
    borderRight: "1px solid var(--border)",
  },
  ".cm-activeLine, .cm-activeLineGutter": { backgroundColor: "var(--active-line)" },
  "&.cm-focused": { outline: "none" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": {
    backgroundColor: "var(--selection) !important",
  },
  ".cm-searchMatch": { backgroundColor: "var(--mark-soft)", outline: "1px solid var(--mark)" },
  ".cm-searchMatch-selected": { backgroundColor: "var(--mark)" },
  ".cm-panels": { backgroundColor: "var(--panel)", color: "var(--text)" },
  ".cm-panels input, .cm-panels button": { fontSize: "12px" },
  ".cm-tooltip": {
    backgroundColor: "var(--panel)",
    border: "1px solid var(--border)",
    borderRadius: "6px",
  },
  ".cm-foldPlaceholder": {
    backgroundColor: "var(--accent-bg)",
    border: "none",
    color: "var(--accent)",
  },
});

/** Marks text that came in through `value`, not from someone editing. */
const replaced = Annotation.define<true>();

function toDiagnostics(state: EditorState, issues: readonly EditorIssue[]): Diagnostic[] {
  const { doc } = state;
  return issues.map((issue) => {
    const line = doc.line(Math.min(Math.max(issue.line ?? 1, 1), doc.lines));
    const from = Math.min(line.from + Math.max((issue.column ?? 1) - 1, 0), line.to);
    // Underline to the end of the token (or the line), at least one character.
    const rest = doc.sliceString(from, line.to);
    const token = /^[^\s,:]+/.exec(rest)?.[0].length ?? 0;
    const to = Math.min(Math.max(from + token, from + 1), doc.length);
    return { from, to, severity: issue.severity ?? "error", message: issue.message };
  });
}

interface Props {
  value: string;
  language: EditorLanguage;
  /** Called for edits made in the editor, not when `value` changes. */
  onChange?: (value: string) => void;
  readOnly?: boolean;
  issues?: readonly EditorIssue[];
  /** Opens the search panel with this query, highlighting every match. */
  search?: string;
  /** Scrolls this 1-based line into view and selects it. */
  line?: number;
  className?: string;
  ariaLabel?: string;
}

export function CodeEditor({
  value,
  language,
  onChange,
  readOnly = false,
  issues,
  search,
  line,
  className,
  ariaLabel,
}: Props) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const languageSlot = useRef(new Compartment());
  const readOnlySlot = useRef(new Compartment());
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  // Created once; props flow in through the effects below.
  useEffect(() => {
    const editor = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: value,
        extensions: [
          basicSetup,
          syntaxHighlighting(highlight),
          theme,
          lintGutter(),
          EditorView.lineWrapping,
          EditorView.contentAttributes.of({ "aria-label": ariaLabel ?? "Code editor" }),
          languageSlot.current.of(LANGUAGES[language]()),
          readOnlySlot.current.of([
            EditorState.readOnly.of(readOnly),
            EditorView.editable.of(!readOnly),
          ]),
          EditorView.updateListener.of((update) => {
            if (!update.docChanged || update.transactions.some((t) => t.annotation(replaced))) {
              return;
            }
            onChangeRef.current?.(update.state.doc.toString());
          }),
        ],
      }),
    });
    view.current = editor;
    return () => {
      editor.destroy();
      view.current = null;
    };
  }, []);

  // Text replaced from outside (loading a definition, converting formats).
  useEffect(() => {
    const editor = view.current;
    if (!editor || editor.state.doc.toString() === value) return;
    editor.dispatch({
      changes: { from: 0, to: editor.state.doc.length, insert: value },
      annotations: replaced.of(true),
    });
  }, [value]);

  useEffect(() => {
    view.current?.dispatch({ effects: languageSlot.current.reconfigure(LANGUAGES[language]()) });
  }, [language]);

  useEffect(() => {
    view.current?.dispatch({
      effects: readOnlySlot.current.reconfigure([
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly),
      ]),
    });
  }, [readOnly]);

  useEffect(() => {
    const editor = view.current;
    if (!editor || !issues) return;
    editor.dispatch(setDiagnostics(editor.state, toDiagnostics(editor.state, issues)));
  }, [issues]);

  useEffect(() => {
    const editor = view.current;
    if (!editor || !search) return;
    // Open first: opening the panel seeds the query from the selection.
    openSearchPanel(editor);
    editor.dispatch({
      effects: setSearchQuery.of(new SearchQuery({ search, caseSensitive: false })),
    });
  }, [search]);

  useEffect(() => {
    const editor = view.current;
    if (!editor || !line) return;
    const target = editor.state.doc.line(Math.min(line, editor.state.doc.lines));
    editor.dispatch({
      selection: { anchor: target.from, head: target.to },
      effects: EditorView.scrollIntoView(target.from, { y: "center" }),
    });
  }, [line]);

  return <div ref={host} className={className ? `code-editor ${className}` : "code-editor"} />;
}
