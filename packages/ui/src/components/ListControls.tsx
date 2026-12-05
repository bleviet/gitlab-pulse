import { useEffect, useRef, useState, type FocusEvent, type KeyboardEvent } from "react";
import type { GitLabUser, ListId } from "../lib/types";
import { useCommandHandler } from "../lib/vimKeys";
import { ConnectForm, useGitLabAccount, type GitLabAccount } from "./GitLabConnect";

const LISTS: readonly { id: ListId; label: string }[] = [
  { id: "issues", label: "Issues" },
  { id: "merge-requests", label: "Merge requests" },
  { id: "todos", label: "To-dos" },
];

interface ListControlsProps {
  list: ListId;
  onChangeList: (list: ListId) => void;
  /** Who the token belongs to; null while unknown, when Mine asks for a token. */
  me: GitLabUser | null;
  /** The Mine toggle is shown for the issues and the merge requests, not for the to-dos, which are all the user's. */
  showMine: boolean;
  minePressed: boolean;
  onToggleMine: () => void;
}

/** Opens next to the Mine button when GitLab does not know the user of this browser. */
function ConnectPopover({ onConnected, onClose }: { onConnected: () => void; onClose: () => void }) {
  const account = useGitLabAccount(false);
  const connecting: GitLabAccount = {
    ...account,
    connect: async (token) => {
      await account.connect(token);
      onConnected();
    },
  };
  return (
    <ConnectForm
      account={connecting}
      onCancel={onClose}
      hint={
        <>
          Mine needs your GitLab username: connect with a personal access token that has the <code>read_api</code>{" "}
          scope. It stays in this browser.
        </>
      }
    />
  );
}

/** First in the toolbar of every list: the switch between the lists and the Mine toggle. */
export function ListControls({ list, onChangeList, me, showMine, minePressed, onToggleMine }: ListControlsProps) {
  const [connecting, setConnecting] = useState(false);
  const mineRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const wrapperRef = useRef<HTMLSpanElement | null>(null);
  /** The user asked for Mine and connected: it applies itself as soon as the identity is known. */
  const wantMine = useRef(false);
  /** The form closes itself after a successful connect, which must not forget that Mine was asked for. */
  const connected = useRef(false);
  const latest = useRef(onToggleMine);
  latest.current = onToggleMine;

  // Known now: Mine applies once if it was asked for. No Mine for this list any more: nothing to connect.
  useEffect(() => {
    if (!showMine) wantMine.current = false;
    if (me && wantMine.current) {
      wantMine.current = false;
      // Already on (the filter names the user): pressing it again would switch it off.
      if (!minePressed) latest.current();
    }
    if (me || !showMine) setConnecting(false);
  }, [me, showMine]);

  // Only a press outside closes the form (Escape and the focus leaving it are below): a refused token must
  // leave it open to show why, and the window losing the focus is not a reason to close it.
  useEffect(() => {
    if (!connecting) return;
    const onPointerDown = (e: PointerEvent) => {
      if (e.target instanceof Node && !wrapperRef.current?.contains(e.target)) dismiss();
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [connecting]);

  useEffect(() => {
    if (connecting) popoverRef.current?.querySelector("input")?.focus();
  }, [connecting]);

  const dismiss = () => {
    wantMine.current = false;
    setConnecting(false);
  };
  const close = () => {
    dismiss();
    mineRef.current?.focus();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    close();
  };
  // The focus moving to another element outside closes it; a blur without a target (the window, or the
  // button that was disabled while connecting) does not.
  const onBlur = (e: FocusEvent) => {
    if (connecting && e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) dismiss();
  };

  const onMineClick = () => {
    if (me) onToggleMine();
    else if (connecting) close();
    else {
      wantMine.current = true;
      connected.current = false;
      setConnecting(true);
    }
  };
  useCommandHandler((id) => {
    if (id !== "list.mine" || !showMine) return false;
    onMineClick();
    return true;
  });

  return (
    <>
      <div className="insights-segmented" role="group" aria-label="List">
        {LISTS.map((item) => (
          <button key={item.id} type="button" aria-pressed={list === item.id} onClick={() => onChangeList(item.id)}>
            {item.label}
          </button>
        ))}
      </div>
      {showMine && (
        <span ref={wrapperRef} className="list-mine" onKeyDown={onKeyDown} onBlur={onBlur}>
          <span className="insights-segmented">
            <button
              ref={mineRef}
              type="button"
              aria-pressed={minePressed}
              title={me ? `Only what is yours: @${me.username}` : "Connect your GitLab account to use Mine"}
              onClick={onMineClick}
            >
              Mine
            </button>
          </span>
          {connecting && !me && (
            <div
              ref={popoverRef}
              className="scope-popover list-connect-popover"
              role="dialog"
              aria-label="Connect to use Mine"
              tabIndex={-1}
            >
              <ConnectPopover
                onConnected={() => {
                  connected.current = true;
                }}
                onClose={() => {
                  if (!connected.current) return close();
                  setConnecting(false);
                  mineRef.current?.focus();
                }}
              />
            </div>
          )}
        </span>
      )}
    </>
  );
}
