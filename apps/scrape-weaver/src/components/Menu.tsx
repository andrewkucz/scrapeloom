import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";

export interface MenuItem {
  label: ReactNode;
  /** A line under the label: what the item does, or why it's disabled. */
  hint?: ReactNode;
  disabled?: boolean;
  onSelect: () => void;
}

/** Three dots, for a menu of less common actions. */
export function MoreIcon() {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true">
      <circle cx="3" cy="8" r="1.4" />
      <circle cx="8" cy="8" r="1.4" />
      <circle cx="13" cy="8" r="1.4" />
    </svg>
  );
}

/** A button that opens a menu of actions. */
export function Menu({
  label,
  ariaLabel,
  className = "small",
  caret = true,
  items,
}: {
  label: ReactNode;
  /** The button's name, when its label is only a symbol. */
  ariaLabel?: string;
  className?: string;
  /** The arrow after the label. */
  caret?: boolean;
  items: readonly MenuItem[];
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const startAtEnd = useRef(false);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    const buttons = menu.current!.querySelectorAll<HTMLElement>("[role=menuitem]");
    buttons[startAtEnd.current ? buttons.length - 1 : 0]?.focus();
    const onPointer = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    return () => document.removeEventListener("pointerdown", onPointer);
  }, [open]);

  const show = (atEnd = false) => {
    startAtEnd.current = atEnd;
    setOpen(true);
  };
  const close = () => {
    button.current?.focus();
    setOpen(false);
  };

  const onMenuKeyDown = (event: KeyboardEvent) => {
    // Focus goes back to the button first, so Tab moves on from there.
    if (event.key === "Tab") return close();
    const buttons = [...menu.current!.querySelectorAll<HTMLElement>("[role=menuitem]")];
    const at = buttons.indexOf(document.activeElement as HTMLElement);
    const to = {
      ArrowDown: (at + 1) % buttons.length,
      ArrowUp: at <= 0 ? buttons.length - 1 : at - 1,
      Home: 0,
      End: buttons.length - 1,
    }[event.key];
    if (to !== undefined) buttons[to]?.focus();
    else if (event.key === "Escape") close();
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <div className="menu-root" ref={root}>
      <button
        ref={button}
        type="button"
        id={`${id}-button`}
        className={className}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={ariaLabel}
        title={ariaLabel}
        onClick={() => (open ? close() : show())}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          event.preventDefault();
          show(event.key === "ArrowUp");
        }}
      >
        {label}
        {caret && (
          <svg className="menu-caret" viewBox="0 0 10 6" width="9" height="6" aria-hidden="true">
            <path d="m1 1 4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" />
          </svg>
        )}
      </button>
      {open && (
        <div
          ref={menu}
          className="menu"
          role="menu"
          id={id}
          aria-labelledby={`${id}-button`}
          onKeyDown={onMenuKeyDown}
        >
          {items.map((item, i) => (
            <button
              key={i}
              type="button"
              role="menuitem"
              className="menu-item"
              tabIndex={-1}
              // Not `disabled`: the reason has to stay reachable with the arrow keys.
              aria-disabled={item.disabled || undefined}
              onClick={() => {
                if (item.disabled) return;
                close();
                item.onSelect();
              }}
            >
              <span className="menu-label">{item.label}</span>
              {item.hint && <span className="menu-hint">{item.hint}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
