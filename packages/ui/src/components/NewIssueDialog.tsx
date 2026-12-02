import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { X } from "lucide-react";
import {
  ApiError,
  createIssue,
  fetchIssueTemplate,
  fetchIssueTemplates,
  fetchProjectLabels,
  fetchProjectMembers,
  fetchProjectMilestones,
} from "../lib/api";
import { getGitLabToken } from "../lib/gitlabToken";
import { buildProjectInventory } from "../lib/projectInventory";
import type {
  CreatedIssue,
  IssueItem,
  IssueLabel,
  IssueMember,
  IssueMilestone,
  IssueTemplateRef,
} from "../lib/types";
import { GitLabHtml } from "./IssueDrawer";
import { MarkdownField } from "./IssueEditors";
import { LabelPill } from "./LabelPill";

const MAX_TITLE_LENGTH = 255;
const SEARCH_DELAY_MS = 250;

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
}

const TOKEN_MESSAGE =
  "Creating issues needs a GitLab access token with the api scope. Connect one from an issue's GitLab section, then try again.";

function milestoneLabel(milestone: IssueMilestone): string {
  const notes = [
    ...(milestone.from_group ? ["group"] : []),
    ...(milestone.due_date ? [`due ${milestone.due_date}`] : []),
  ];
  return notes.length === 0 ? milestone.title : `${milestone.title} (${notes.join(", ")})`;
}

interface NewIssueDialogProps {
  /** The dashboard's issues: they name the projects to choose from and are offered when typing `#`. */
  issues: IssueItem[];
  onClose: () => void;
  /** The issue GitLab created; the caller closes the dialog. */
  onCreated: (created: CreatedIssue) => void;
}

/** GitLab's "New issue" form. Text typed by the user is not discarded without a confirmation. */
export function NewIssueDialog({ issues, onClose, onCreated }: NewIssueDialogProps) {
  const ids = useId();
  const projects = useMemo(() => buildProjectInventory(issues), [issues]);
  const [projectId, setProjectId] = useState<number | null>(projects.length === 1 ? (projects[0]?.id ?? null) : null);
  const [templates, setTemplates] = useState<IssueTemplateRef[] | null>(null);
  const [templateKey, setTemplateKey] = useState("");
  const [templateError, setTemplateError] = useState<string | null>(null);
  const [pending, setPending] = useState<{ key: string; content: string } | null>(null);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  // The text of the template last put into the description: text that is still the same is not the user's.
  const [applied, setApplied] = useState("");
  const [labels, setLabels] = useState<IssueLabel[] | null>(null);
  const [labelError, setLabelError] = useState<string | null>(null);
  const [labelFilter, setLabelFilter] = useState("");
  const [selectedLabels, setSelectedLabels] = useState<Set<string>>(new Set());
  const [memberQuery, setMemberQuery] = useState("");
  const [members, setMembers] = useState<IssueMember[] | null>(null);
  const [memberError, setMemberError] = useState<string | null>(null);
  const [selectedMembers, setSelectedMembers] = useState<Map<number, IssueMember>>(new Map());
  const [milestones, setMilestones] = useState<IssueMilestone[] | null>(null);
  const [milestoneError, setMilestoneError] = useState<string | null>(null);
  const [milestoneId, setMilestoneId] = useState<number | null>(null);
  const [dueDate, setDueDate] = useState("");
  const [weight, setWeight] = useState("");
  const [needsToken, setNeedsToken] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);
  const projectRef = useRef<HTMLSelectElement>(null);

  const latest = useRef({ projectId, description, applied });
  latest.current = { projectId, description, applied };

  const typed = title.trim() !== "" || (description.trim() !== "" && description !== applied);

  const requestClose = () => {
    if (busy) return;
    if (typed) setConfirmClose(true);
    else onClose();
  };
  const closeRef = useRef(requestClose);
  closeRef.current = requestClose;
  const confirmCloseRef = useRef(confirmClose);
  confirmCloseRef.current = confirmClose;

  useEffect(() => {
    (projectId === null ? projectRef : titleRef).current?.focus();
    // Only the first render decides the focus.
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      if (confirmCloseRef.current) setConfirmClose(false);
      else closeRef.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  /** A 401 of a project load means no token: one message for the form, not one per field. */
  const loadFailed = (err: unknown, fallback: string, show: (message: string) => void) => {
    if (err instanceof ApiError && err.status === 401) setNeedsToken(true);
    else show(errorMessage(err, fallback));
  };

  const applyTemplate = (key: string, content: string) => {
    setTemplateKey(key);
    setDescription(content);
    setApplied(content);
    setPending(null);
  };

  // A project brings its own templates, labels and milestones; the Default template fills an untouched description.
  useEffect(() => {
    setTemplates(null);
    setTemplateKey("");
    setTemplateError(null);
    setPending(null);
    setLabels(null);
    setLabelError(null);
    setMilestones(null);
    setMilestoneError(null);
    setNeedsToken(false);
    if (projectId === null) return;
    let cancelled = false;
    const untouched = () => latest.current.description.trim() === "" || latest.current.description === latest.current.applied;

    fetchIssueTemplates(projectId)
      .then(async (list) => {
        if (cancelled) return;
        setTemplates(list);
        const preferred = list.find((t) => t.name.toLowerCase() === "default");
        if (!preferred || !untouched()) return;
        const { content } = await fetchIssueTemplate(projectId, preferred.key);
        if (!cancelled && untouched()) applyTemplate(preferred.key, content);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setTemplates((prev) => prev ?? []);
          loadFailed(err, "Could not load issue templates", setTemplateError);
        }
      });
    fetchProjectLabels(projectId)
      .then((list) => {
        if (!cancelled) setLabels(list);
      })
      .catch((err: unknown) => {
        if (!cancelled) loadFailed(err, "Could not load labels", setLabelError);
      });
    fetchProjectMilestones(projectId)
      .then((list) => {
        if (!cancelled) setMilestones(list);
      })
      .catch((err: unknown) => {
        if (!cancelled) loadFailed(err, "Could not load milestones", setMilestoneError);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  useEffect(() => {
    setMembers(null);
    setMemberError(null);
    if (projectId === null) return;
    let cancelled = false;
    const timer = setTimeout(
      () => {
        fetchProjectMembers(projectId, memberQuery.trim())
          .then((list) => {
            if (!cancelled) setMembers(list);
          })
          .catch((err: unknown) => {
            if (!cancelled) loadFailed(err, "Could not load project members", setMemberError);
          });
      },
      memberQuery === "" ? 0 : SEARCH_DELAY_MS,
    );
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [projectId, memberQuery]);

  const changeProject = (value: string) => {
    setProjectId(value === "" ? null : Number(value));
    setSelectedLabels(new Set());
    setLabelFilter("");
    setSelectedMembers(new Map());
    setMemberQuery("");
    setMilestoneId(null);
    // A template of the old project goes with it; text the user wrote stays.
    if (description === applied) {
      setDescription("");
      setApplied("");
    }
  };

  const chooseTemplate = async (key: string) => {
    if (projectId === null) return;
    setTemplateError(null);
    let content = "";
    if (key !== "") {
      try {
        content = (await fetchIssueTemplate(projectId, key)).content;
      } catch (err) {
        setTemplateError(errorMessage(err, "Could not load the template"));
        return;
      }
    }
    if (latest.current.projectId !== projectId) return;
    const { description: text, applied: was } = latest.current;
    if (text.trim() === "" || text === was) applyTemplate(key, content);
    else setPending({ key, content });
  };

  const labelOptions = useMemo(
    () =>
      (labels ?? [])
        .filter((l) => l.name.toLowerCase().includes(labelFilter.trim().toLowerCase()))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [labels, labelFilter],
  );

  const memberOptions = useMemo(() => {
    const found = members ?? [];
    if (memberQuery.trim() !== "") return found;
    const foundIds = new Set(found.map((m) => m.id));
    return [...Array.from(selectedMembers.values()).filter((m) => !foundIds.has(m.id)), ...found];
  }, [members, selectedMembers, memberQuery]);

  const toggleLabel = (name: string) =>
    setSelectedLabels((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });

  const toggleMember = (member: IssueMember) =>
    setSelectedMembers((prev) => {
      const next = new Map(prev);
      if (next.has(member.id)) next.delete(member.id);
      else next.set(member.id, member);
      return next;
    });

  const activeMilestones = (milestones ?? []).filter((m) => m.state === "active");
  const closedMilestones = (milestones ?? []).filter((m) => m.state === "closed");
  const baseUrl = issues.find((i) => i.project_id === projectId)?.web_url ?? "";
  const canSubmit = projectId !== null && title.trim() !== "" && !busy && !needsToken;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (projectId === null || !canSubmit) return;
    setBusy(true);
    setError(null);
    try {
      const created = await createIssue(projectId, {
        title: title.trim(),
        description,
        labels: Array.from(selectedLabels),
        assignee_ids: Array.from(selectedMembers.keys()),
        milestone_id: milestoneId,
        due_date: dueDate === "" ? null : dueDate,
        weight: /^\d+$/.test(weight) ? Number(weight) : null,
      });
      onCreated(created);
    } catch (err) {
      setError(errorMessage(err, "Could not create the issue"));
      setBusy(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) requestClose();
      }}
    >
      <form
        className="modal-card new-issue-card"
        role="dialog"
        aria-modal="true"
        aria-label="New issue"
        noValidate
        onSubmit={(e) => void handleSubmit(e)}
      >
        <div className="new-issue-head">
          <h2>New issue</h2>
          <button type="button" className="insights-icon-btn" aria-label="Close" onClick={requestClose}>
            <X size={15} />
          </button>
        </div>

        {confirmClose && (
          <div className="new-issue-confirm" role="alertdialog" aria-label="Discard this issue">
            <span>Discard what you typed?</span>
            <div className="issue-drawer-row">
              <button type="button" className="insights-btn-secondary" onClick={() => setConfirmClose(false)}>
                Keep editing
              </button>
              <button type="button" className="insights-btn-primary" onClick={onClose}>
                Discard
              </button>
            </div>
          </div>
        )}

        <div className="new-issue-field">
          <label htmlFor={`${ids}-project`}>Project</label>
          <select
            id={`${ids}-project`}
            ref={projectRef}
            className="issue-drawer-input"
            value={projectId === null ? "" : String(projectId)}
            disabled={busy}
            onChange={(e) => changeProject(e.target.value)}
          >
            <option value="">Select a project</option>
            {projects.map((p) => (
              <option key={p.id} value={String(p.id)}>
                {p.name}
              </option>
            ))}
          </select>
        </div>

        {needsToken && (
          <span className="issue-drawer-error" role="alert">
            {TOKEN_MESSAGE}
          </span>
        )}

        {projectId !== null && (
          <>
            <div className="new-issue-field">
              <label htmlFor={`${ids}-template`}>Template</label>
              <select
                id={`${ids}-template`}
                className="issue-drawer-input"
                value={pending?.key ?? templateKey}
                disabled={busy || templates === null}
                onChange={(e) => void chooseTemplate(e.target.value)}
              >
                <option value="">No template</option>
                {(templates ?? []).map((t) => (
                  <option key={t.key} value={t.key}>
                    {t.name}
                  </option>
                ))}
              </select>
              {templates === null && <span className="issue-drawer-dim">Loading templates...</span>}
              {templateError && (
                <span className="issue-drawer-error" role="alert">
                  {templateError}
                </span>
              )}
              {pending && (
                <div className="new-issue-confirm" role="alertdialog" aria-label="Replace the description">
                  <span>Replace the description you typed with this template?</span>
                  <div className="issue-drawer-row">
                    <button type="button" className="insights-btn-secondary" onClick={() => setPending(null)}>
                      Keep my text
                    </button>
                    <button
                      type="button"
                      className="insights-btn-primary"
                      onClick={() => applyTemplate(pending.key, pending.content)}
                    >
                      Replace
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div className="new-issue-field">
              <label htmlFor={`${ids}-title`}>Title</label>
              <input
                id={`${ids}-title`}
                ref={titleRef}
                type="text"
                className="issue-drawer-input"
                aria-required="true"
                maxLength={MAX_TITLE_LENGTH}
                placeholder="Title (required)"
                value={title}
                disabled={busy}
                onChange={(e) => setTitle(e.target.value)}
              />
            </div>

            <div className="new-issue-field">
              <MarkdownField
                label="Description"
                placeholder="Write in Markdown"
                rows={10}
                className="issue-drawer-input issue-description-input"
                value={description}
                onChange={setDescription}
                projectId={projectId}
                issues={issues}
                renderPreview={(html) => (
                  <GitLabHtml
                    className="gitlab-html"
                    html={html}
                    baseUrl={baseUrl}
                    projectId={projectId}
                    token={getGitLabToken()}
                  />
                )}
              />
            </div>

            <div className="new-issue-columns">
              <div className="new-issue-field">
                <span className="new-issue-field-label">Labels</span>
                <div className="issue-edit-panel" role="group" aria-label="Labels">
                  <input
                    type="text"
                    className="issue-drawer-input"
                    placeholder="Filter labels"
                    aria-label="Filter labels"
                    value={labelFilter}
                    onChange={(e) => setLabelFilter(e.target.value)}
                  />
                  {labelError && (
                    <span className="issue-drawer-error" role="alert">
                      {labelError}
                    </span>
                  )}
                  {labels === null && !labelError && !needsToken && <span className="issue-drawer-dim">Loading labels...</span>}
                  <ul className="issue-label-options">
                    {labelOptions.map((label) => (
                      <li key={label.name}>
                        <label className="settings-check">
                          <input
                            type="checkbox"
                            checked={selectedLabels.has(label.name)}
                            onChange={() => toggleLabel(label.name)}
                          />
                          <LabelPill name={label.name} color={label.color} textColor={label.text_color} />
                        </label>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>

              <div className="new-issue-field">
                <span className="new-issue-field-label">Assignees</span>
                <div className="issue-edit-panel" role="group" aria-label="Assignees">
                  <input
                    type="text"
                    className="issue-drawer-input"
                    placeholder="Search project members"
                    aria-label="Search project members"
                    value={memberQuery}
                    onChange={(e) => setMemberQuery(e.target.value)}
                  />
                  {memberError && (
                    <span className="issue-drawer-error" role="alert">
                      {memberError}
                    </span>
                  )}
                  {members === null && !memberError && !needsToken && <span className="issue-drawer-dim">Loading members...</span>}
                  {members !== null && memberOptions.length === 0 && (
                    <span className="issue-drawer-dim">No active members found.</span>
                  )}
                  <ul className="issue-label-options">
                    {memberOptions.map((member) => (
                      <li key={member.id}>
                        <label className="settings-check">
                          <input
                            type="checkbox"
                            checked={selectedMembers.has(member.id)}
                            onChange={() => toggleMember(member)}
                          />
                          <span>
                            {member.name} <span className="issue-drawer-dim">@{member.username}</span>
                          </span>
                        </label>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>

            <div className="new-issue-columns">
              <div className="new-issue-field">
                <label htmlFor={`${ids}-milestone`}>Milestone</label>
                <select
                  id={`${ids}-milestone`}
                  className="issue-drawer-input"
                  value={milestoneId === null ? "" : String(milestoneId)}
                  disabled={busy || (milestones === null && !milestoneError)}
                  onChange={(e) => setMilestoneId(e.target.value === "" ? null : Number(e.target.value))}
                >
                  <option value="">No milestone</option>
                  {activeMilestones.length > 0 && (
                    <optgroup label="Active">
                      {activeMilestones.map((m) => (
                        <option key={m.id} value={String(m.id)}>
                          {milestoneLabel(m)}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {closedMilestones.length > 0 && (
                    <optgroup label="Closed">
                      {closedMilestones.map((m) => (
                        <option key={m.id} value={String(m.id)}>
                          {milestoneLabel(m)}
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
                {milestoneError && (
                  <span className="issue-drawer-error" role="alert">
                    {milestoneError}
                  </span>
                )}
              </div>

              <div className="new-issue-field">
                <label htmlFor={`${ids}-due`}>Due date</label>
                <input
                  id={`${ids}-due`}
                  type="date"
                  className="issue-drawer-input"
                  value={dueDate}
                  disabled={busy}
                  onChange={(e) => setDueDate(e.target.value)}
                />
              </div>

              <div className="new-issue-field">
                <label htmlFor={`${ids}-weight`}>Weight</label>
                <input
                  id={`${ids}-weight`}
                  type="number"
                  min={0}
                  step={1}
                  className="issue-drawer-input"
                  value={weight}
                  disabled={busy}
                  onChange={(e) => setWeight(e.target.value)}
                />
                <span className="issue-drawer-dim">A GitLab Premium field; GitLab Free ignores it.</span>
              </div>
            </div>
          </>
        )}

        {error && (
          <span className="issue-drawer-error" role="alert">
            {error}
          </span>
        )}

        <div className="issue-drawer-row new-issue-actions">
          <button type="button" className="insights-btn-secondary" onClick={requestClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className="insights-btn-primary" disabled={!canSubmit}>
            {busy ? "Creating..." : "Create issue"}
          </button>
        </div>
      </form>
    </div>
  );
}
