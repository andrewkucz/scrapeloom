import { type FormEvent, useState } from "react";
import type { CreatedToken, TokenInfo, TokenKind } from "../../server/types.ts";
import { errorDetails } from "../api.ts";
import { timeAgo } from "../lib/scrapers.ts";
import { createToken, revokeToken, useInvalidateTokens, useTokens } from "../lib/settings-api.ts";
import { Empty, ErrorBox } from "./common.tsx";

const EXPIRY_CHOICES: { days: number | null; label: string }[] = [
  { days: null, label: "Never" },
  { days: 7, label: "7 days" },
  { days: 30, label: "30 days" },
  { days: 90, label: "90 days" },
  { days: 365, label: "1 year" },
];

/** Name a new token (and, for API tokens, when it expires). */
export function CreateTokenForm({
  kind,
  placeholder,
  onCreated,
}: {
  kind: TokenKind;
  placeholder: string;
  onCreated: (token: CreatedToken) => void;
}) {
  const invalidate = useInvalidateTokens();
  const [name, setName] = useState("");
  const [days, setDays] = useState<number | null>(kind === "api" ? 90 : null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const created = await createToken({
        kind,
        name: name.trim(),
        ...(kind === "api" ? { expiresInDays: days } : {}),
      });
      setName("");
      onCreated(created);
      await invalidate();
    } catch (caught) {
      setError(caught);
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="token-form" onSubmit={submit}>
      <label className="field">
        <span>Name</span>
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={placeholder}
          maxLength={100}
          required
        />
      </label>
      {kind === "api" && (
        <label className="field">
          <span>Expires</span>
          <select
            value={days ?? ""}
            onChange={(e) => setDays(e.target.value === "" ? null : Number(e.target.value))}
          >
            {EXPIRY_CHOICES.map((choice) => (
              <option key={choice.label} value={choice.days ?? ""}>
                {choice.label}
              </option>
            ))}
          </select>
        </label>
      )}
      <button type="submit" className="primary" disabled={saving || name.trim() === ""}>
        {saving ? "Making…" : "Make token"}
      </button>
      {error !== null && (
        <div className="token-form-error">
          <ErrorBox error={errorDetails(error)} title="Could not make the token" />
        </div>
      )}
    </form>
  );
}

function expiryText(token: TokenInfo): { text: string; expired: boolean } {
  if (token.expiresAt === null) return { text: "never", expired: false };
  const expired = token.expiresAt <= Date.now();
  return {
    text: expired ? `expired ${timeAgo(token.expiresAt)}` : timeAgo(token.expiresAt),
    expired,
  };
}

/** The user's tokens of one kind, with revoke. */
export function TokenList({ kind, emptyText }: { kind: TokenKind; emptyText: string }) {
  const tokens = useTokens(kind);
  const invalidate = useInvalidateTokens();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);

  const revoke = async (token: TokenInfo) => {
    const what =
      kind === "bridge"
        ? `Revoke "${token.name}"? A bridge using it is disconnected at once.`
        : `Revoke "${token.name}"? Anything using it stops working at once.`;
    if (!window.confirm(what)) return;
    setBusy(token.id);
    setError(null);
    try {
      await revokeToken(token.id);
      await invalidate();
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(null);
    }
  };

  if (tokens.isPending) return <Empty>Loading…</Empty>;
  if (tokens.isError) {
    return <ErrorBox error={errorDetails(tokens.error)} title="Could not load your tokens" />;
  }
  if (tokens.data.length === 0) return <Empty>{emptyText}</Empty>;

  return (
    <>
      {error !== null && <ErrorBox error={errorDetails(error)} title="Could not revoke" />}
      <div className="table-wrap">
        <table className="token-table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Token</th>
              <th>Created</th>
              <th>Last used</th>
              {kind === "api" ? <th>Expires</th> : <th>Bridge</th>}
              <th aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {tokens.data.map((token) => {
              const expiry = expiryText(token);
              return (
                <tr key={token.id}>
                  <td>
                    <strong>{token.name}</strong>
                  </td>
                  <td>
                    <code className="mono">{token.prefix}…</code>
                  </td>
                  <td className="muted">{timeAgo(token.createdAt)}</td>
                  <td className="muted">
                    {token.lastUsedAt === null ? "never" : timeAgo(token.lastUsedAt)}
                  </td>
                  {kind === "api" ? (
                    <td className={expiry.expired ? "danger-text" : "muted"}>{expiry.text}</td>
                  ) : (
                    <td className="muted">
                      {token.lastHello
                        ? `${token.lastHello.version} · ${token.lastHello.browser} · ${token.lastHello.platform}`
                        : "not connected yet"}
                    </td>
                  )}
                  <td className="row-actions">
                    <button
                      type="button"
                      className="small ghost danger-text"
                      disabled={busy === token.id}
                      onClick={() => void revoke(token)}
                    >
                      {busy === token.id ? "Revoking…" : "Revoke"}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
