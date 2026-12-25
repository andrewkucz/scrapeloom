import { useDeferredValue, useMemo, useState, type ReactNode } from "react";
import type { Payload, PayloadKind } from "../../server/types.ts";
import { CodeEditor } from "./CodeEditor.tsx";
import { CopyButton, Dialog, Empty, formatBytes, formatNumber, plural } from "./common.tsx";

const KIND_LABELS: Record<PayloadKind, string> = {
  embedded: "Embedded data",
  rsc: "RSC",
  metadata: "Metadata",
  response: "Responses",
  network: "Network",
  rendered: "Rendered DOM",
};
const KINDS = Object.keys(KIND_LABELS) as PayloadKind[];

/** Lines shown per payload in search results. */
const SNIPPETS_PER_PAYLOAD = 4;
const MAX_SNIPPET_CHARS = 220;

interface Snippet {
  line: number;
  text: string;
}

interface Match {
  payload: Payload;
  count: number;
  snippets: Snippet[];
}

function searchPayload(payload: Payload, needle: string): Match | null {
  const haystack = payload.text.toLowerCase();
  let count = 0;
  const snippets: Snippet[] = [];
  let lastLine = -1;
  for (
    let i = haystack.indexOf(needle);
    i !== -1;
    i = haystack.indexOf(needle, i + needle.length)
  ) {
    count++;
    if (snippets.length >= SNIPPETS_PER_PAYLOAD) continue;
    const start = payload.text.lastIndexOf("\n", i) + 1;
    const end = payload.text.indexOf("\n", i);
    const line = countNewlines(payload.text, start) + 1;
    if (line === lastLine) continue;
    lastLine = line;
    let text = payload.text.slice(start, end === -1 ? undefined : end).trim();
    if (text.length > MAX_SNIPPET_CHARS) {
      const at = text.toLowerCase().indexOf(needle);
      const from = Math.max(0, at - 80);
      text = `${from > 0 ? "…" : ""}${text.slice(from, from + MAX_SNIPPET_CHARS)}…`;
    }
    snippets.push({ line, text });
  }
  return count > 0 ? { payload, count, snippets } : null;
}

function countNewlines(text: string, until: number): number {
  let n = 0;
  for (let i = text.indexOf("\n"); i !== -1 && i < until; i = text.indexOf("\n", i + 1)) n++;
  return n;
}

function Highlight({ text, needle }: { text: string; needle: string }) {
  if (!needle) return <>{text}</>;
  const parts: ReactNode[] = [];
  const lower = text.toLowerCase();
  let from = 0;
  for (let i = lower.indexOf(needle); i !== -1; i = lower.indexOf(needle, i + needle.length)) {
    parts.push(text.slice(from, i), <mark key={i}>{text.slice(i, i + needle.length)}</mark>);
    from = i + needle.length;
  }
  parts.push(text.slice(from));
  return <>{parts}</>;
}

export function PayloadExplorer({ payloads }: { payloads: Payload[] }) {
  const [query, setQuery] = useState("");
  const [kinds, setKinds] = useState<PayloadKind[]>(KINDS);
  const [open, setOpen] = useState<{ payload: Payload; line?: number } | null>(null);
  const deferred = useDeferredValue(query.trim().toLowerCase());

  const visible = useMemo(() => payloads.filter((p) => kinds.includes(p.kind)), [payloads, kinds]);
  const matches = useMemo(
    () =>
      deferred
        ? visible.map((p) => searchPayload(p, deferred)).filter((m): m is Match => m !== null)
        : null,
    [visible, deferred],
  );
  const counts = useMemo(() => {
    const out = Object.fromEntries(KINDS.map((k) => [k, 0])) as Record<PayloadKind, number>;
    for (const p of payloads) out[p.kind]++;
    return out;
  }, [payloads]);

  const toggle = (kind: PayloadKind) =>
    setKinds((prev) =>
      prev.includes(kind)
        ? prev.filter((k) => k !== kind)
        : KINDS.filter((k) => k === kind || prev.includes(k)),
    );

  return (
    <div className="payloads">
      <div className="toolbar">
        <input
          type="search"
          className="search"
          placeholder="Search every payload and response body…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="Search payloads"
        />
        <div className="chips">
          {KINDS.filter((k) => counts[k] > 0).map((kind) => (
            <button
              key={kind}
              type="button"
              className={kinds.includes(kind) ? "chip active" : "chip"}
              aria-pressed={kinds.includes(kind)}
              onClick={() => toggle(kind)}
            >
              <span className={`dot dot-${kind}`} />
              {KIND_LABELS[kind]}
              <span className="chip-count">{counts[kind]}</span>
            </button>
          ))}
        </div>
        {matches && (
          <span className="muted">
            {plural(
              matches.reduce((n, m) => n + m.count, 0),
              "match",
              "matches",
            )}{" "}
            in {plural(matches.length, "payload")}
          </span>
        )}
      </div>

      {visible.length === 0 && <Empty>No payloads of the selected kinds.</Empty>}
      {matches?.length === 0 && <Empty>Nothing matches “{query}”.</Empty>}

      <ul className="payload-list">
        {(
          matches ?? visible.map((payload) => ({ payload, count: 0, snippets: [] as Snippet[] }))
        ).map(({ payload, count, snippets }) => (
          <li key={payload.id} className="payload">
            <button type="button" className="payload-head" onClick={() => setOpen({ payload })}>
              <span className={`dot dot-${payload.kind}`} />
              <span className="payload-label">{payload.label}</span>
              <span className="payload-detail">{payload.detail}</span>
              <span className="payload-meta">
                {count > 0 && <span className="chip-count">{formatNumber(count)}</span>}
                {formatNumber(payload.lines)} lines · {formatBytes(payload.text.length)}
              </span>
            </button>
            {snippets.length > 0 && (
              <ol className="snippets">
                {snippets.map((s) => (
                  <li key={s.line}>
                    <button type="button" onClick={() => setOpen({ payload, line: s.line })}>
                      <span className="line-no">{s.line}</span>
                      <code>
                        <Highlight text={s.text} needle={deferred} />
                      </code>
                    </button>
                  </li>
                ))}
              </ol>
            )}
          </li>
        ))}
      </ul>

      {open && (
        <Dialog
          title={open.payload.label}
          subtitle={open.payload.detail}
          onClose={() => setOpen(null)}
          actions={<CopyButton text={open.payload.text} />}
        >
          <CodeEditor
            className="dialog-editor"
            value={open.payload.text}
            language={open.payload.language}
            readOnly
            search={deferred || undefined}
            line={open.line}
            ariaLabel={open.payload.label}
          />
        </Dialog>
      )}
    </div>
  );
}
