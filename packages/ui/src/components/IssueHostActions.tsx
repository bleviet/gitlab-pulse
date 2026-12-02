import { useEffect, useRef, useState } from "react";
import { Check, Copy, GitBranch } from "lucide-react";
import type { InsightsHost } from "../lib/host";
import type { IssueItem } from "../lib/types";

interface IssueHostActionsProps {
  host: InsightsHost;
  issue: Pick<IssueItem, "project_id" | "iid" | "title">;
}

export function IssueHostActions({ host, issue }: IssueHostActionsProps) {
  const [copied, setCopied] = useState(false);
  const [branch, setBranch] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const createBranch = host.capabilities.createBranch;
  const copiedTimer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(copiedTimer.current), []);

  const copyIid = async () => {
    try {
      await navigator.clipboard.writeText(`#${issue.iid}`);
      setCopied(true);
      window.clearTimeout(copiedTimer.current);
      copiedTimer.current = window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("Copying is not available here.");
    }
  };

  const create = async () => {
    if (!createBranch) return;
    setCreating(true);
    setError(null);
    try {
      setBranch(await createBranch(issue.project_id, issue.iid, issue.title));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the branch");
    } finally {
      setCreating(false);
    }
  };

  return (
    <span className="issue-host-actions">
      <button
        type="button"
        className="insights-btn-secondary settings-btn-small"
        onClick={() => void copyIid()}
      >
        {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
        <span>{copied ? "Copied" : `Copy #${issue.iid}`}</span>
      </button>
      {createBranch && (
        <button
          type="button"
          className="insights-btn-secondary settings-btn-small"
          disabled={creating}
          onClick={() => void create()}
        >
          <GitBranch size={12} aria-hidden="true" />
          <span>{creating ? "Creating…" : "Create branch"}</span>
        </button>
      )}
      {branch && (
        <span role="status">
          Branch <code className="settings-code">{branch}</code>
        </span>
      )}
      {error && (
        <span className="settings-error-text" role="alert">
          {error}
        </span>
      )}
    </span>
  );
}
