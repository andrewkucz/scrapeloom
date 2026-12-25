import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { getMigrations } from "better-auth/db/migration";
import { isEmailAllowed } from "./allowlist.ts";

/** Users, sessions and accounts live in one SQLite file (Node's built-in driver). */
const databasePath = resolve(process.env.SCRAPE_WEAVER_DATABASE ?? "data/scrape-weaver.db");
mkdirSync(dirname(databasePath), { recursive: true });

export const NOT_ALLOWED_MESSAGE =
  "This email isn't on the Scrape Weaver access list. Ask the person who runs this instance to add it.";

const notAllowed = () => new APIError("FORBIDDEN", { message: NOT_ALLOWED_MESSAGE });

export const auth = betterAuth({
  appName: "Scrape Weaver",
  // `BETTER_AUTH_URL` and `BETTER_AUTH_SECRET` are read from the environment.
  database: new DatabaseSync(databasePath),
  emailAndPassword: {
    enabled: true,
    // No email is sent yet: no verification, and no password reset by email.
    requireEmailVerification: false,
    autoSignIn: true,
  },
  session: {
    // Every API request checks the session; a short signed cookie cache keeps
    // that off the database without delaying sign-out for long.
    cookieCache: { enabled: true, maxAge: 5 * 60 },
  },
  databaseHooks: {
    user: {
      create: {
        before: async (user) => {
          if (!isEmailAllowed(user.email)) throw notAllowed();
        },
      },
    },
    session: {
      create: {
        // Covers every way of signing in, after the password has been checked.
        before: async (session, ctx) => {
          const user = await ctx?.context.internalAdapter.findUserById(session.userId);
          if (!user || !isEmailAllowed(user.email)) throw notAllowed();
        },
      },
    },
  },
  advanced: {
    // Behind a reverse proxy, name the header it sets with the client's address
    // (e.g. x-forwarded-for) so rate limits apply per client. Only trust a
    // header your proxy overwrites: clients can send any header themselves.
    ipAddress: process.env.SCRAPE_WEAVER_IP_HEADER
      ? { ipAddressHeaders: [process.env.SCRAPE_WEAVER_IP_HEADER] }
      : undefined,
  },
  telemetry: { enabled: false },
});

export type AuthSession = typeof auth.$Infer.Session;

let migrated: Promise<void> | undefined;

/** Creates or updates the auth tables once per process, before the first request. */
export function ensureAuthSchema(): Promise<void> {
  migrated ??= getMigrations(auth.options).then(({ runMigrations }) => runMigrations());
  return migrated;
}
