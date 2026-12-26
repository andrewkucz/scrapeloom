import type { AuthSession } from "./auth.ts";

/** Hono variables set by the API's auth middleware. */
export interface AppEnv {
  Variables: { user: AuthSession["user"] };
}
