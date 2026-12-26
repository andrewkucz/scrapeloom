import type { ConnectionStatus } from "@scrapeloom/client";
import type { ReactNode } from "react";
import { CONNECTION_STATUS } from "../lib/connections-api.ts";
import { CopyButton } from "./common.tsx";

/** A token or other secret that is shown once, with a copy button. */
export function OneTimeSecret({
  label,
  value,
  onDone,
  children,
}: {
  label: string;
  value: string;
  onDone: () => void;
  children?: ReactNode;
}) {
  return (
    <div className="secret-box" role="status">
      <div className="section-row">
        <strong>{label}</strong>
        <span className="muted small-text">
          Copy it now: Scrape Weaver keeps only a hash, so it can't show it again.
        </span>
      </div>
      <div className="secret-row">
        <code className="secret-value">{value}</code>
        <CopyButton text={value} />
      </div>
      {children}
      <div className="form-actions">
        <button type="button" className="small" onClick={onDone}>
          I've copied it
        </button>
      </div>
    </div>
  );
}

const STATUS_CLASS: Record<ConnectionStatus, string> = {
  ready: "status-ok",
  signed_out: "status-unreachable",
  expired: "status-degraded",
  error: "status-error",
  needs_reauth: "status-error",
};

export function ConnectionStatusBadge({ status }: { status: ConnectionStatus }) {
  return (
    <span className={`status-badge ${STATUS_CLASS[status]}`} title={CONNECTION_STATUS[status].hint}>
      {CONNECTION_STATUS[status].label}
    </span>
  );
}

/** A success or info message the person can dismiss. */
export function Notice({
  tone = "ok",
  children,
  onDismiss,
}: {
  tone?: "ok" | "info";
  children: ReactNode;
  onDismiss?: () => void;
}) {
  return (
    <div className={`notice-box notice-${tone}`} role="status">
      <div>{children}</div>
      {onDismiss && (
        <button type="button" className="ghost small" onClick={onDismiss} aria-label="Dismiss">
          ✕
        </button>
      )}
    </div>
  );
}

/** Rows of `term: value`, skipping empty values. */
export function Facts({ rows }: { rows: [string, ReactNode][] }) {
  const shown = rows.filter(([, value]) => value !== null && value !== undefined && value !== "");
  return (
    <dl className="facts">
      {shown.map(([term, value]) => (
        <div key={term} className="fact">
          <dt>{term}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** A shell command or code sample with a copy button. */
export function Snippet({ code, label }: { code: string; label: string }) {
  return (
    <div className="snippet-wrap">
      <pre className="snippet" aria-label={label}>
        {code}
      </pre>
      <div className="snippet-copy">
        <CopyButton text={code} />
      </div>
    </div>
  );
}
