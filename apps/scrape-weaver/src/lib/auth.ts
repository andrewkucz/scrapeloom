import { createAuthClient } from "better-auth/react";

/** Talks to `/api/auth/*` on this origin. */
export const authClient = createAuthClient();

export const { useSession, signIn, signUp, signOut } = authClient;

export type SessionUser = NonNullable<ReturnType<typeof useSession>["data"]>["user"];
