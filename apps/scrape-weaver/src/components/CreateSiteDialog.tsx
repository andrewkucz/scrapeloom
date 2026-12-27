import { type FormEvent, type ReactNode, useState } from "react";
import type { SiteInfo } from "../../server/sites/types.ts";
import { createSite, hostOf, parseDomains, useInvalidateSites } from "../lib/sites-api.ts";
import { Dialog } from "./common.tsx";
import { SiteError } from "./SiteBits.tsx";

/** A new site: its name, start page and domains (and, optionally, an imported sign-in). */
export function CreateSiteDialog({
  initial,
  note,
  onClose,
  onCreated,
}: {
  /** Prefill (a connect session's suggestion). */
  initial?: { name: string; startUrl: string } | null;
  note?: ReactNode;
  onClose: () => void;
  onCreated: (site: SiteInfo) => void;
}) {
  const invalidate = useInvalidateSites();
  const [name, setName] = useState(initial?.name ?? "");
  const [startUrl, setStartUrl] = useState(initial?.startUrl ?? "");
  const [domains, setDomains] = useState("");
  const [signIn, setSignIn] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const defaultDomain = hostOf(startUrl);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    let imported: Record<string, unknown> | undefined;
    if (signIn.trim()) {
      try {
        imported = JSON.parse(signIn) as Record<string, unknown>;
      } catch {
        setError(new Error("The sign-in definition isn't valid JSON"));
        return;
      }
    }
    setSaving(true);
    setError(null);
    try {
      const list = parseDomains(domains);
      const site = await createSite({
        name: name.trim(),
        startUrl: startUrl.trim(),
        ...(list.length ? { domains: list } : {}),
        ...(imported ? { signIn: imported } : {}),
      });
      await invalidate();
      onCreated(site);
    } catch (caught) {
      setError(caught);
      setSaving(false);
    }
  };

  return (
    <Dialog title="Add a site" size="form" onClose={onClose}>
      <form className="form-stack" onSubmit={submit}>
        {note && <div className="muted small-text">{note}</div>}
        <label className="field">
          <span>Name</span>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Example Shop"
            maxLength={100}
            required
            autoFocus
          />
        </label>
        <label className="field">
          <span>Start page</span>
          <input
            type="url"
            value={startUrl}
            onChange={(e) => setStartUrl(e.target.value)}
            placeholder="https://shop.example.com/"
            required
          />
        </label>
        <label className="field">
          <span>
            Domains <span className="muted">(optional)</span>
          </span>
          <input
            type="text"
            value={domains}
            onChange={(e) => setDomains(e.target.value)}
            placeholder={defaultDomain || "shop.example.com, accounts.example.com"}
            spellCheck={false}
          />
          <small className="muted">
            Sessions and capabilities never leave these (each covers its subdomains). Default: the
            start page's host{defaultDomain ? ` (${defaultDomain})` : ""}.
          </small>
        </label>
        <details>
          <summary className="small-text">Import a sign-in definition</summary>
          <label className="field">
            <span className="sr-only">Sign-in definition (JSON)</span>
            <textarea
              value={signIn}
              onChange={(e) => setSignIn(e.target.value)}
              rows={6}
              placeholder='{"version": 1, "strategy": "form", …}'
              spellCheck={false}
            />
            <small className="muted">Saved as a draft; test it with a login to use it.</small>
          </label>
        </details>
        {error !== null && <SiteError error={error} title="Could not add the site" />}
        <div className="form-actions">
          <button type="button" className="ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={saving}>
            {saving ? "Adding…" : "Add site"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
