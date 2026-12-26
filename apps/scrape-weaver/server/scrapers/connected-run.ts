/**
 * Runs of saved scrapers from the public API (`POST /api/v1/scrapers/:id/run`), as a job of
 * kind `api-run`. With a connection, the run's requests carry it:
 *
 * - a site login: requests to the site's domains go through its session (cookies, headers,
 *   redirects kept inside the site); rotated cookies are saved afterwards. Requests elsewhere
 *   go out plain, without the session.
 * - an OAuth account: requests to the app's API domains get `Authorization: Bearer`.
 */
import { runWithReport } from "@scrapeloom/core";
import { parseDefinition } from "@scrapeloom/core/yaml";
import { type FetchLike, sessionFetch, urlInDomains } from "@scrapeloom/sites";
import { bearerFetch } from "../connections/bearer.ts";
import { guardedFetch } from "../connections/fetch.ts";
import { ownedConnection, touchConnection } from "../connections/store.ts";
import { db } from "../db/database.ts";
import type { DefinitionFormat } from "../db/schema.ts";
import { egressFetch } from "../egress.ts";
import type { JobHandler } from "../jobs/queue.ts";
import { appApiDomains } from "../oauth/apps.ts";
import { oauthCredentialFor } from "../oauth/flow.ts";
import { sessionFor } from "../sites/sessions.ts";
import type { RunResult } from "../types.ts";

export interface ApiRunInput {
  scraperId: string;
  text: string;
  format: DefinitionFormat;
  inputs?: Record<string, unknown>;
  url?: string;
  connectionId?: string;
}

/**
 * The fetch a run uses as a connection, and what to do when it's done (save rotated cookies).
 * Throws `SIGN_IN_REQUIRED` and the like before anything is sent.
 */
export async function connectedFetch(
  ownerId: string,
  connectionId: string,
  signal: AbortSignal,
): Promise<{ fetch: FetchLike; finish: () => Promise<void> }> {
  const row = await ownedConnection(ownerId, connectionId);
  const plain = egressFetch({ signal });
  if (row.kind === "site") {
    const usable = await sessionFor(row);
    const sf = sessionFetch(usable.session, { fetch: guardedFetch({ signal }) });
    return {
      fetch: (input, init) =>
        urlInDomains(input, usable.domains) ? sf.fetch(input, init) : plain(input, init),
      finish: async () => {
        if (sf.changed) await usable.persist(sf.cookies);
        await touchConnection(row);
      },
    };
  }
  const app = row.oauthAppId
    ? await db
        .selectFrom("oauthApp")
        .selectAll()
        .where("id", "=", row.oauthAppId)
        .executeTakeFirst()
    : undefined;
  const credential = await oauthCredentialFor(row);
  const domains = app ? appApiDomains(app) : [];
  const bf = bearerFetch({
    accessToken: credential.accessToken,
    domains,
    base: guardedFetch({ signal }),
    offDomain: "follow",
  });
  return {
    fetch: (input, init) =>
      urlInDomains(input, domains) ? bf.fetch(input, init) : plain(input, init),
    finish: () => touchConnection(row),
  };
}

export const apiRunJob: JobHandler<ApiRunInput, RunResult> = {
  pool: "fetch",
  timeoutMs: 60_000,
  run: async (input, { signal, userId }) => {
    const definition = parseDefinition(input.text, { format: input.format });
    const connected = input.connectionId
      ? await connectedFetch(userId, input.connectionId, signal)
      : null;
    try {
      const report = await runWithReport(definition, {
        ...(input.inputs ? { inputs: input.inputs } : {}),
        ...(input.url ? { url: input.url } : {}),
        fetch: connected?.fetch ?? egressFetch({ signal }),
        fetchOptions: { signal },
      });
      return { report };
    } finally {
      await connected?.finish().catch((error: unknown) => {
        console.error("[api-run] Couldn't save the session after the run", error);
      });
    }
  },
};
