import { useEffect, useRef, useState, type FocusEvent, type KeyboardEvent } from "react";
import { User } from "lucide-react";
import { initials } from "../lib/activity";
import type { GitLabUser, ListId } from "../lib/types";
import { useCommandHandler } from "../lib/vimKeys";
import { ConnectForm, useGitLabAccount, type GitLabAccount } from "./GitLabConnect";

type View = "menu" | "token";

interface AccountMenuProps {
  /** Who the token belongs to; null while unknown. */
  me: GitLabUser | null;
  /** Mine applies to the list on show (the issues or the merge requests) and the dashboard is loaded: what `M` acts on. */
  mineAvailable: boolean;
  minePressed: boolean;
  onToggleMine: () => void;
  /** Switches to the list and narrows it to the user's own items; the to-dos are all the user's. */
  onShowMine: (list: ListId) => void;
}

const CONNECT_HINT = (
  <>
    Connect a personal access token with the <code>read_api</code> scope to see your issues, merge requests and
    to-dos. It stays in this browser.
  </>
);

const UPDATE_HINT = (
  <>
    Replace the saved token: <code>read_api</code> reads your issues, merge requests and to-dos; commenting and
    editing need <code>api</code>. It stays in this browser.
  </>
);

/** The content of the open menu; mounted only while it is open, so that the account is read only then. */
function AccountPanel({
  me,
  view,
  onChooseToken,
  onFormDone,
  onShowMine,
  onClose,
}: {
  me: GitLabUser | null;
  view: View;
  onChooseToken: () => void;
  /** The form closed: `connected` when it did so after storing a token, otherwise it was cancelled. */
  onFormDone: (connected: boolean) => void;
  onShowMine: (list: ListId) => void;
  onClose: () => void;
}) {
  const account = useGitLabAccount(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const connected = useRef(false);
  /** The view of the last effect: the menu returning from the token form puts the focus back on the item that opened it. */
  const lastView = useRef<View>("menu");
  // The identity of a token just stored arrives in the app a moment later; the form has it at once.
  const known = me ?? (account.token ? account.user : null);
  const showMenu = known !== null && view === "menu";

  useEffect(() => {
    if (showMenu) {
      const items = menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]');
      const target = lastView.current === "token" ? menuRef.current?.querySelector<HTMLElement>("[data-token-item]") : items?.[0];
      target?.focus();
    } else {
      dialogRef.current?.querySelector("input")?.focus();
    }
    lastView.current = view;
  }, [showMenu]);

  const connecting: GitLabAccount = {
    ...account,
    connect: async (token) => {
      await account.connect(token);
      connected.current = true;
    },
  };
  const finishForm = () => {
    const done = connected.current;
    connected.current = false;
    onFormDone(done);
  };

  const onMenuKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const entries = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]'));
    const at = entries.indexOf(document.activeElement as HTMLElement);
    let next: number | null = null;
    if (e.key === "ArrowDown") next = (at + 1) % entries.length;
    else if (e.key === "ArrowUp") next = (at - 1 + entries.length) % entries.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = entries.length - 1;
    if (next === null) return;
    e.preventDefault();
    entries[next]?.focus();
  };

  if (!showMenu || !known) {
    return (
      <div ref={dialogRef} role="dialog" aria-label="GitLab account">
        <ConnectForm
          account={connecting}
          onCancel={finishForm}
          hint={view === "token" ? UPDATE_HINT : CONNECT_HINT}
          title={view === "token" ? "Update access token" : undefined}
          submitLabel={view === "token" ? "Save" : undefined}
        />
      </div>
    );
  }

  return (
    <>
      <div className="account-head">
        <span className="account-name">{known.name}</span>
        <span className="account-handle">@{known.username}</span>
      </div>
      <div ref={menuRef} className="account-menu" role="menu" aria-label="Account" onKeyDown={onMenuKeyDown}>
        <button type="button" role="menuitem" className="account-item" onClick={() => onShowMine("issues")}>
          My issues
        </button>
        <button type="button" role="menuitem" className="account-item" onClick={() => onShowMine("merge-requests")}>
          My merge requests
        </button>
        <button type="button" role="menuitem" className="account-item" onClick={() => onShowMine("todos")}>
          <span>My to-dos</span>
          <kbd className="kbd" aria-hidden="true">
            g d
          </kbd>
        </button>
        <div className="account-separator" role="separator" />
        <button type="button" role="menuitem" className="account-item" data-token-item="" onClick={onChooseToken}>
          Update access token
        </button>
        <button
          type="button"
          role="menuitem"
          className="account-item"
          onClick={() => {
            account.disconnect();
            onClose();
          }}
        >
          Disconnect GitLab account
        </button>
      </div>
    </>
  );
}

/**
 * The person button at the far right of the top bar: the account menu. It leads to the user's own issues,
 * merge requests and to-dos, replaces or removes the token, and, while GitLab does not know the user of this
 * browser, holds the form that connects one. It also answers `M` (Mine) when there is no identity yet.
 */
export function AccountMenu({ me, mineAvailable, minePressed, onToggleMine, onShowMine }: AccountMenuProps) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<View>("menu");
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  /** The user asked for Mine and connects: it applies itself as soon as the identity is known. */
  const wantMine = useRef(false);
  const latest = useRef(onToggleMine);
  latest.current = onToggleMine;

  // Known now: Mine applies once if it was asked for. No Mine for this list any more: nothing to connect for.
  useEffect(() => {
    if (!mineAvailable) wantMine.current = false;
    if (me && wantMine.current) {
      wantMine.current = false;
      // Already on (the filter names the user): pressing it again would switch it off.
      if (!minePressed) latest.current();
    }
  }, [me, mineAvailable]);

  // Only a press outside closes it (Escape and the focus leaving it are below): a refused token must
  // leave the form open to show why, and the window losing the focus is not a reason to close it.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (e.target instanceof Node && !anchorRef.current?.contains(e.target)) dismiss();
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  const dismiss = () => {
    wantMine.current = false;
    setOpen(false);
  };
  const close = () => {
    dismiss();
    triggerRef.current?.focus();
  };
  const openMenu = () => {
    setView("menu");
    setOpen(true);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || !open) return;
    e.preventDefault();
    // The token form goes back to the menu, which is where it came from.
    if (view === "token" && me) setView("menu");
    else close();
  };
  // The focus moving to another element outside closes it; a blur without a target (the window, or a
  // button that was disabled while connecting) does not.
  const onBlur = (e: FocusEvent) => {
    if (open && e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) dismiss();
  };

  const onFormDone = (connected: boolean) => {
    if (connected && wantMine.current) {
      // Mine applies when the identity arrives; the menu has nothing more to say.
      setOpen(false);
      triggerRef.current?.focus();
    } else if (connected || me) setView("menu");
    else close();
  };

  useCommandHandler((id) => {
    if (id !== "list.mine" || !mineAvailable) return false;
    if (me) onToggleMine();
    else if (open) close();
    else {
      wantMine.current = true;
      openMenu();
    }
    return true;
  });

  const label = me ? `Account: @${me.username}` : "Account: not connected";

  return (
    <div ref={anchorRef} className="account-anchor" onKeyDown={onKeyDown} onBlur={onBlur}>
      <button
        ref={triggerRef}
        type="button"
        className={`insights-icon-btn insights-toggle-btn account-btn${open ? " active" : ""}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        title={me ? `${me.name} (@${me.username})` : "Connect your GitLab account"}
        onClick={() => (open ? close() : openMenu())}
      >
        {me ? <span aria-hidden="true">{initials(me.name)}</span> : <User size={15} aria-hidden="true" />}
      </button>
      {open && (
        <div className="scope-popover account-popover">
          <AccountPanel
            me={me}
            view={view}
            onChooseToken={() => setView("token")}
            onFormDone={onFormDone}
            onShowMine={(list) => {
              onShowMine(list);
              close();
            }}
            onClose={close}
          />
        </div>
      )}
    </div>
  );
}
