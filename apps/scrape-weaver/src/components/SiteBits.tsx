import { type FormEvent, useState } from "react";
import type {
  Issue,
  SiteRunStatus,
  VersionSource,
  VersionStatus,
} from "../../server/sites/types.ts";
import { errorDetails } from "../api.ts";
import { Link } from "../lib/router.tsx";
import { RUN_STATUS_CLASS, VERSION_SOURCE_LABEL, VERSION_STATUS_CLASS } from "../lib/sites-api.ts";
import { AiIcon } from "./Ai.tsx";
import { CodeEditor } from "./CodeEditor.tsx";
import { Dialog, ErrorBox } from "./common.tsx";

/** An error from the sites API, with the way out for the errors that have one. */
export function SiteError({ error, title }: { error: unknown; title?: string }) {
  const details = errorDetails(error);
  return (
    <div>
      <ErrorBox error={details} title={title} />
      {details.code === "NO_BRIDGE" && (
        <p className="error-hint small-text">
          Start your bridge, or connect one in{" "}
          <Link to="/app/settings/bridge">Settings › Bridge</Link>.
        </p>
      )}
      {details.code === "SIGN_IN_REQUIRED" && (
        <p className="error-hint small-text">
          The login has no session yet: sign it in from the Logins section first.
        </p>
      )}
    </div>
  );
}

export function RunStatusBadge({ status }: { status: SiteRunStatus }) {
  return <span className={`status-badge ${RUN_STATUS_CLASS[status]}`}>{status}</span>;
}

export function VersionStatusBadge({ status }: { status: VersionStatus }) {
  return <span className={`status-badge ${VERSION_STATUS_CLASS[status]}`}>{status}</span>;
}

export function sourceLabel(source: VersionSource): string {
  return VERSION_SOURCE_LABEL[source] ?? source;
}

/** Where a version came from; what a model wrote carries the AI mark. */
export function SourceTag({ source }: { source: VersionSource }) {
  return source === "ai" ? (
    <span className="ai-tag small-text">
      <AiIcon />
      {sourceLabel(source)}
    </span>
  ) : (
    <span className="muted small-text">{sourceLabel(source)}</span>
  );
}

/** A definition's problems, by path. */
export function IssueList({ issues }: { issues: Issue[] }) {
  if (issues.length === 0) return null;
  return (
    <ul className="issues danger-text small-text">
      {issues.map((issue, i) => (
        <li key={i}>
          {issue.path && <code>{issue.path}</code>} {issue.message}
        </li>
      ))}
    </ul>
  );
}

/** A JSON value, read-only. */
export function JsonBlock({ value, label }: { value: unknown; label: string }) {
  return (
    <pre className="snippet json-block" aria-label={label}>
      {JSON.stringify(value, null, 2)}
    </pre>
  );
}

/**
 * Writes a definition (sign-in or capability) as JSON and saves it as a new draft. The server
 * checks it; problems come back as issues and keep the dialog open.
 */
export function DefinitionDialog({
  title,
  subtitle,
  initial,
  onSave,
  onClose,
}: {
  title: string;
  subtitle?: string;
  initial: unknown;
  onSave: (definition: Record<string, unknown>, note: string | null) => Promise<void>;
  onClose: () => void;
}) {
  const [text, setText] = useState(() => JSON.stringify(initial, null, 2));
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    let definition: unknown;
    try {
      definition = JSON.parse(text);
    } catch (caught) {
      setParseError(caught instanceof Error ? caught.message : "Not JSON");
      return;
    }
    if (!definition || typeof definition !== "object" || Array.isArray(definition)) {
      setParseError("The definition must be a JSON object");
      return;
    }
    setParseError(null);
    setSaving(true);
    setError(null);
    try {
      await onSave(definition as Record<string, unknown>, note.trim() || null);
    } catch (caught) {
      setError(caught);
      setSaving(false);
    }
  };

  return (
    <Dialog title={title} subtitle={subtitle} onClose={onClose}>
      <form className="site-definition-form" onSubmit={submit}>
        <CodeEditor
          className="site-definition-editor"
          value={text}
          language="json"
          onChange={setText}
          issues={parseError ? [{ message: parseError, severity: "error" }] : undefined}
          ariaLabel="Definition (JSON)"
        />
        <div className="site-definition-foot">
          {parseError && <p className="danger-text small-text">{parseError}</p>}
          {error !== null && <SiteError error={error} title="Could not save" />}
          <div className="form-actions">
            <label className="field inline grow">
              <span>Note</span>
              <input
                type="text"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="What changed (optional)"
                maxLength={500}
              />
            </label>
            <button type="button" className="ghost" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="primary" disabled={saving}>
              {saving ? "Saving…" : "Save as a draft"}
            </button>
          </div>
        </div>
      </form>
    </Dialog>
  );
}
