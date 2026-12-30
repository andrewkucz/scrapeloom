import type { ScraperCheckStatus } from "@scrapeloom/core";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { SerializedError } from "../../server/types.ts";

export function formatNumber(n: number): string {
  return n.toLocaleString("en-US");
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} kB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function formatMs(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)} s`;
}

export function plural(n: number, word: string, many = `${word}s`): string {
  return `${formatNumber(n)} ${n === 1 ? word : many}`;
}

/** A structured ScrapeLoom error: code, message, and any issues or block details. */
export function ErrorBox({ error, title }: { error: SerializedError; title?: string }) {
  return (
    <div className="error-box" role="alert">
      <div className="error-head">
        <span className="code-pill danger">{error.code}</span>
        {title && <strong>{title}</strong>}
        <span className="muted">{error.name}</span>
      </div>
      <p>{error.message}</p>
      {error.provider && (
        <p className="muted">
          Bot protection: <strong>{error.provider}</strong>
          {error.reason && ` (${error.reason})`}
        </p>
      )}
      {error.issues && error.issues.length > 0 && (
        <ul className="issues">
          {error.issues.map((issue, i) => (
            <li key={i}>
              {issue.line !== undefined && (
                <span className="code-pill">
                  {issue.line}:{issue.column ?? 1}
                </span>
              )}
              {issue.pointer !== undefined && issue.pointer !== "" && <code>{issue.pointer}</code>}{" "}
              {issue.message}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const STATUS_HINTS: Record<ScraperCheckStatus, string> = {
  ok: "Output matches the example",
  degraded: "Still matches, but coverage or warnings are slipping",
  broken: "Output no longer matches the example",
  blocked: "The site refused the client",
  unreachable: "The site could not be reached",
  invalid: "The check could not run as configured",
};

export function StatusBadge({ status }: { status: ScraperCheckStatus }) {
  return (
    <span className={`status-badge status-${status}`} title={STATUS_HINTS[status]}>
      {status}
    </span>
  );
}

/** A check status as a coloured dot, where a badge would be too loud. */
export function StatusDot({ status }: { status: ScraperCheckStatus }) {
  const label = `${status}: ${STATUS_HINTS[status]}`;
  return (
    <span className={`status-dot dot-${status}`} role="img" aria-label={label} title={label} />
  );
}

/** A labelled 0–1 bar. */
export function CoverageBar({ value }: { value: number }) {
  const pct = Math.round(value * 100);
  const tone = value >= 0.9 ? "good" : value >= 0.5 ? "warn" : "bad";
  return (
    <span className={`coverage coverage-${tone}`} title={`${pct}%`}>
      <span className="coverage-track">
        <span className="coverage-fill" style={{ width: `${pct}%` }} />
      </span>
      <span className="coverage-label">{pct}%</span>
    </span>
  );
}

export function CopyButton({
  text,
  label = "Copy",
  ghost = false,
  title,
}: {
  text: string;
  label?: string;
  ghost?: boolean;
  title?: string;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1400);
    return () => clearTimeout(t);
  }, [copied]);
  return (
    <button
      type="button"
      className={ghost ? "ghost small" : "small"}
      title={title}
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => setCopied(true));
      }}
    >
      {copied ? "Copied" : label}
    </button>
  );
}

/** Rows of `Name: value` header inputs. */
export function HeadersEditor({
  value,
  onChange,
}: {
  value: [string, string][];
  onChange: (rows: [string, string][]) => void;
}) {
  const rows = [...value, ["", ""] as [string, string]];
  const update = (i: number, row: [string, string]) => {
    const next = rows.map((r, j) => (j === i ? row : r));
    onChange(next.filter(([name, v]) => name.trim() !== "" || v !== ""));
  };
  return (
    <div className="headers-editor">
      {rows.map(([name, v], i) => (
        <div className="header-row" key={i}>
          <input
            placeholder="Header"
            value={name}
            aria-label="Header name"
            onChange={(e) => update(i, [e.target.value, v])}
          />
          <input
            placeholder="Value"
            value={v}
            aria-label="Header value"
            onChange={(e) => update(i, [name, e.target.value])}
          />
        </div>
      ))}
    </div>
  );
}

export function headersRecord(rows: [string, string][]): Record<string, string> {
  return Object.fromEntries(
    rows.filter(([name]) => name.trim() !== "").map(([n, v]) => [n.trim(), v]),
  );
}

/** A modal on the native `<dialog>` element: Escape and backdrop clicks close it. */
export function Dialog({
  title,
  subtitle,
  actions,
  size = "large",
  onClose,
  children,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  /** `large` fills most of the screen (editors, results), `full` all of it; `form` fits its content. */
  size?: "large" | "full" | "form";
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    if (!dialog.open) dialog.showModal();
    return () => {
      if (dialog.open) dialog.close();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={size === "large" ? "dialog" : `dialog dialog-${size}`}
      // Escape: let React unmount the dialog rather than closing it natively.
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
    >
      <div className="dialog-inner">
        <header className="dialog-head">
          <div className="dialog-title">
            <h2>{title}</h2>
            {subtitle && <div className="muted dialog-subtitle">{subtitle}</div>}
          </div>
          <div className="dialog-actions">
            {actions}
            <button type="button" className="ghost" onClick={onClose} aria-label="Close">
              ✕
            </button>
          </div>
        </header>
        <div className="dialog-body">{children}</div>
      </div>
    </dialog>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}
