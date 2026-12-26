/**
 * `/api/jobs`: submit a job, follow it over server-sent events, cancel it.
 *
 *   POST   /api/jobs              { kind, input }  → 202 { ok, job }
 *   GET    /api/jobs/:id                           → { ok, job }
 *   GET    /api/jobs/:id/events                    → text/event-stream: job, progress, done
 *   DELETE /api/jobs/:id                           → { ok }
 *   GET    /api/jobs                               → { ok, ...QueueStats }
 */
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import type { AppEnv } from "../context.ts";
import type { JobEvent } from "../types.ts";
import { queue } from "./index.ts";
import { clientJobInputs, labelFor } from "./kinds.ts";
import { QueueError } from "./queue.ts";

const submission = z.object({ kind: z.string(), input: z.unknown() });

function failure(code: string, message: string, extra: object = {}) {
  return { ok: false as const, error: { name: "JobError", code, message, ...extra } };
}

export const jobRoutes = new Hono<AppEnv>()
  .get("/", (c) => c.json({ ok: true as const, ...queue.stats(c.get("user").id) }))
  .post("/", async (c) => {
    const body = submission.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json(failure("BAD_REQUEST", "Expected { kind, input }."), 400);
    const { kind } = body.data;
    const schema = queue.has(kind) ? clientJobInputs[kind] : undefined;
    if (!schema) return c.json(failure("UNKNOWN_JOB_KIND", `Unknown job kind "${kind}".`), 400);
    const input = schema.safeParse(body.data.input);
    if (!input.success) {
      return c.json(
        failure("BAD_REQUEST", "The job input is invalid.", {
          issues: input.error.issues.map((issue) => ({
            pointer: `/${issue.path.join("/")}`,
            message: issue.message,
          })),
        }),
        400,
      );
    }
    try {
      const data = input.data as Record<string, unknown>;
      await queue.admit(kind as never, data, c.get("user").id);
      const job = queue.submit(kind as never, data, {
        userId: c.get("user").id,
        label: labelFor(kind as never, data),
      });
      return c.json({ ok: true as const, job }, 202);
    } catch (error) {
      if (error instanceof QueueError)
        return c.json(failure(error.code, error.message), error.status);
      throw error;
    }
  })
  .get("/:id", (c) => {
    const job = queue.get(c.req.param("id"), c.get("user").id);
    return job
      ? c.json({ ok: true as const, job })
      : c.json(failure("NOT_FOUND", "No such job."), 404);
  })
  .delete("/:id", (c) => {
    const found = queue.cancel(c.req.param("id"), c.get("user").id);
    return found
      ? c.json({ ok: true as const })
      : c.json(failure("NOT_FOUND", "No such job."), 404);
  })
  .get("/:id/events", (c) => {
    const id = c.req.param("id");
    const userId = c.get("user").id;
    if (!queue.get(id, userId)) return c.json(failure("NOT_FOUND", "No such job."), 404);
    // Proxies must not buffer the stream.
    c.header("X-Accel-Buffering", "no");
    c.header("Cache-Control", "no-cache, no-transform");
    return streamSSE(c, async (stream) => {
      let writes = Promise.resolve();
      let finish!: () => void;
      const finished = new Promise<void>((resolve) => (finish = resolve));
      const send = (event: JobEvent) => {
        writes = writes
          .then(() => stream.writeSSE({ event: event.type, data: JSON.stringify(event) }))
          .catch(() => finish());
        if (event.type === "done") void writes.then(finish);
      };
      const unsubscribe = queue.subscribe(id, userId, send);
      if (!unsubscribe) return;
      // A comment line every 15 s keeps idle proxies from closing the stream.
      const ping = setInterval(() => {
        writes = writes
          .then(() => stream.write(": ping\n\n"))
          .then(
            () => {},
            () => finish(),
          );
      }, 15_000);
      stream.onAbort(finish);
      c.req.raw.signal.addEventListener("abort", finish, { once: true });
      await finished;
      clearInterval(ping);
      unsubscribe();
      await writes;
    });
  });
