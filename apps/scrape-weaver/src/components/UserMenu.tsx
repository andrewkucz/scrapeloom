import { useEffect, useId, useRef, useState } from "react";
import { type SessionUser, signOut } from "../lib/auth.ts";
import { Link, navigate } from "../lib/router.tsx";

export function initials(user: Pick<SessionUser, "name" | "email">): string {
  const source = user.name.trim() || user.email;
  const words = source.split(/[\s@._-]+/).filter(Boolean);
  // "Ada Lovelace" → AL, "Ada" → A; with no name, the email's first letter.
  const letters = user.name.trim()
    ? words
        .slice(0, 2)
        .map((word) => word[0])
        .join("")
    : (words[0]?.[0] ?? "?");
  return letters.toUpperCase();
}

export async function signOutAndLeave(): Promise<void> {
  await signOut();
  navigate("/sign-in?signedOut=1", { replace: true });
}

export function UserMenu({ user }: { user: SessionUser }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="user-menu" ref={root}>
      <button
        type="button"
        className="avatar-button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        title={user.email}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="avatar" aria-hidden="true">
          {initials(user)}
        </span>
        <span className="sr-only">Account menu</span>
      </button>
      {open ? (
        <div className="menu" role="menu" id={menuId}>
          <div className="menu-identity">
            <strong>{user.name || "Signed in"}</strong>
            <span className="muted">{user.email}</span>
          </div>
          <Link role="menuitem" className="menu-item" to="/app" onClick={() => setOpen(false)}>
            Workbench
          </Link>
          <Link role="menuitem" className="menu-item" to="/account" onClick={() => setOpen(false)}>
            Account settings
          </Link>
          <Link
            role="menuitem"
            className="menu-item"
            to="/app/settings/tokens"
            onClick={() => setOpen(false)}
          >
            API tokens
          </Link>
          <Link
            role="menuitem"
            className="menu-item"
            to="/app/settings/bridge"
            onClick={() => setOpen(false)}
          >
            Bridge
          </Link>
          <Link role="menuitem" className="menu-item" to="/docs/api" onClick={() => setOpen(false)}>
            API reference
          </Link>
          <Link role="menuitem" className="menu-item" to="/" onClick={() => setOpen(false)}>
            Home
          </Link>
          <button
            type="button"
            role="menuitem"
            className="menu-item"
            onClick={() => void signOutAndLeave()}
          >
            Sign out
          </button>
        </div>
      ) : null}
    </div>
  );
}
