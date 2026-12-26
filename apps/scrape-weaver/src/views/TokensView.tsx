import { useState } from "react";
import type { CreatedToken } from "../../server/types.ts";
import { OneTimeSecret, Snippet } from "../components/AccountBits.tsx";
import { CreateTokenForm, TokenList } from "../components/TokenList.tsx";
import { serverOrigin } from "../lib/settings-api.ts";

/** Settings › API tokens: tokens for `/api/v1`. */
export function TokensView() {
  const [created, setCreated] = useState<CreatedToken | null>(null);
  const origin = serverOrigin();

  return (
    <div className="stack">
      <div className="catalog-head">
        <div>
          <h1>API tokens</h1>
          <p className="muted">
            A token lets another app use Scrape Weaver as you: run your scrapers and capabilities,
            make requests as your connections, and connect OAuth accounts. It works until you revoke
            it or it expires. Only a hash is stored.
          </p>
        </div>
      </div>

      <section className="panel stack">
        <h2>New token</h2>
        <CreateTokenForm kind="api" placeholder="Scrapbook server" onCreated={setCreated} />
        {created && (
          <OneTimeSecret
            label={`Token "${created.name}"`}
            value={created.token}
            onDone={() => setCreated(null)}
          />
        )}
      </section>

      <section className="panel stack">
        <h2>Your tokens</h2>
        <TokenList kind="api" emptyText="No API tokens yet." />
      </section>

      <section className="panel stack">
        <h2>Using the API</h2>
        <p className="muted">
          Send the token as a bearer token to <code>{origin}/api/v1</code>. Answers are plain JSON;
          errors are <code>{"{ error: { code, message } }"}</code>.
        </p>
        <Snippet
          label="curl example"
          code={`curl ${origin}/api/v1/me \\\n  -H "Authorization: Bearer swk_…"`}
        />
        <p className="muted">
          From TypeScript, <code>@scrapeloom/client</code> has every endpoint typed:
        </p>
        <Snippet
          label="@scrapeloom/client example"
          code={`import { createWeaverClient } from "@scrapeloom/client";

const weaver = createWeaverClient({
  url: "${origin}",
  token: process.env.SCRAPE_WEAVER_TOKEN!,
});

const me = await weaver.me();
const connections = await weaver.connections.list();`}
        />
      </section>
    </div>
  );
}
