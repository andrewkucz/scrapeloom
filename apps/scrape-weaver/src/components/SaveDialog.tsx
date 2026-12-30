import { useState, type FormEvent } from "react";
import type { Visibility } from "../../server/types.ts";
import { errorDetails } from "../api.ts";
import { secretHeaders, VISIBILITY_LABELS } from "../lib/scrapers.ts";
import { Dialog, ErrorBox } from "./common.tsx";

export interface SaveDetails {
  title: string;
  description: string;
  visibility: Visibility;
}

/** Name, describe and choose who can see a definition before saving it to the account. */
export function SaveDialog({
  initial,
  definition,
  heading = "Save to your scrapers",
  onSave,
  onClose,
}: {
  initial: SaveDetails;
  /** The parsed definition, to warn about credentials before sharing. */
  definition: unknown;
  heading?: string;
  onSave: (details: SaveDetails) => Promise<void>;
  onClose: () => void;
}) {
  const [details, setDetails] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const secrets = details.visibility === "private" ? [] : secretHeaders(definition);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await onSave(details);
    } catch (caught) {
      setError(caught);
      setSaving(false);
    }
  };

  return (
    <Dialog title={heading} size="form" onClose={onClose}>
      <form className="form-stack" onSubmit={submit}>
        <label className="field">
          <span>Name</span>
          <input
            type="text"
            value={details.title}
            onChange={(e) => setDetails({ ...details, title: e.target.value })}
            placeholder="Hacker News front page"
            autoFocus
            maxLength={200}
          />
        </label>
        <label className="field">
          <span>
            Description <span className="muted">(optional)</span>
          </span>
          <textarea
            value={details.description}
            onChange={(e) => setDetails({ ...details, description: e.target.value })}
            rows={3}
            maxLength={4000}
          />
        </label>
        <fieldset className="field visibility-options">
          <legend>Who can see it</legend>
          {(Object.keys(VISIBILITY_LABELS) as Visibility[]).map((value) => (
            <label key={value} className="check">
              <input
                type="radio"
                name="visibility"
                checked={details.visibility === value}
                onChange={() => setDetails({ ...details, visibility: value })}
              />
              <span>
                <strong>{VISIBILITY_LABELS[value].label}</strong>
                <span className="muted">{VISIBILITY_LABELS[value].hint}</span>
              </span>
            </label>
          ))}
        </fieldset>
        {secrets.length > 0 && (
          <div className="warning-box small-text">
            The definition sends <strong>{secrets.join(", ")}</strong>. Anyone who can see it can
            read those values: remove credentials before sharing.
          </div>
        )}
        {error !== null && <ErrorBox error={errorDetails(error)} title="Could not save" />}
        <div className="form-actions">
          <button type="button" className="ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={saving}>
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
