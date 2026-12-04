/**
 * Structural response checks: key sets and value types, independent of the
 * concrete values. `conforms` returns a list of problems, so a failing test
 * prints every mismatch at once.
 */

export type Shape =
  | { kind: "string" }
  | { kind: "number" }
  | { kind: "integer" }
  | { kind: "boolean" }
  | { kind: "null" }
  | { kind: "any" }
  | { kind: "array"; item: Shape }
  | { kind: "record"; value: Shape }
  | { kind: "object"; fields: Record<string, Shape>; extra: boolean }
  | { kind: "union"; options: Shape[] }
  | { kind: "literal"; values: (string | number | boolean | null)[] };

export const str: Shape = { kind: "string" };
export const num: Shape = { kind: "number" };
export const int: Shape = { kind: "integer" };
export const bool: Shape = { kind: "boolean" };
export const nul: Shape = { kind: "null" };
export const any: Shape = { kind: "any" };
export const arr = (item: Shape): Shape => ({ kind: "array", item });
export const rec = (value: Shape): Shape => ({ kind: "record", value });
export const orNull = (shape: Shape): Shape => ({ kind: "union", options: [shape, nul] });
export const lit = (...values: (string | number | boolean | null)[]): Shape => ({ kind: "literal", values });
/** Object with exactly these keys, or these keys plus others when `extra` is true. */
export const obj = (fields: Record<string, Shape>, extra = false): Shape => ({ kind: "object", fields, extra });

function typeName(value: unknown): string {
  if (value === null) return "null";
  return Array.isArray(value) ? "array" : typeof value;
}

export function conforms(value: unknown, shape: Shape, path = "$"): string[] {
  switch (shape.kind) {
    case "any":
      return [];
    case "string":
    case "boolean":
      return typeof value === shape.kind ? [] : [`${path}: expected ${shape.kind}, got ${typeName(value)}`];
    case "number":
      return typeof value === "number" && Number.isFinite(value)
        ? []
        : [`${path}: expected number, got ${typeName(value)}`];
    case "integer":
      return typeof value === "number" && Number.isInteger(value)
        ? []
        : [`${path}: expected integer, got ${typeName(value)} ${JSON.stringify(value)}`];
    case "null":
      return value === null ? [] : [`${path}: expected null, got ${typeName(value)}`];
    case "literal":
      return shape.values.includes(value as string | number | boolean | null)
        ? []
        : [`${path}: expected one of ${JSON.stringify(shape.values)}, got ${JSON.stringify(value)}`];
    case "union": {
      const attempts = shape.options.map((option) => conforms(value, option, path));
      return attempts.some((problems) => problems.length === 0) ? [] : (attempts[0] ?? []);
    }
    case "array":
      return Array.isArray(value)
        ? value.flatMap((item, index) => conforms(item, shape.item, `${path}[${index}]`))
        : [`${path}: expected array, got ${typeName(value)}`];
    case "record":
      return typeName(value) === "object"
        ? Object.entries(value as Record<string, unknown>).flatMap(([key, item]) =>
            conforms(item, shape.value, `${path}.${key}`),
          )
        : [`${path}: expected object, got ${typeName(value)}`];
    case "object": {
      if (typeName(value) !== "object") return [`${path}: expected object, got ${typeName(value)}`];
      const record = value as Record<string, unknown>;
      const problems: string[] = [];
      for (const [key, fieldShape] of Object.entries(shape.fields)) {
        if (!(key in record)) problems.push(`${path}.${key}: missing`);
        else problems.push(...conforms(record[key], fieldShape, `${path}.${key}`));
      }
      if (!shape.extra) {
        for (const key of Object.keys(record)) {
          if (!(key in shape.fields)) problems.push(`${path}.${key}: unexpected key`);
        }
      }
      return problems;
    }
  }
}

// ---- Response shapes of the HTTP API ------------------------------------------

export const issueItem = obj({
  id: int,
  iid: int,
  project_id: int,
  title: str,
  state: lit("opened", "closed"),
  created_at: str,
  updated_at: str,
  closed_at: orNull(str),
  labels: arr(str),
  contexts: arr(str),
  work_item_type: str,
  parent_id: orNull(int),
  child_ids: arr(int),
  web_url: orNull(str),
  assignee: str,
  milestone: orNull(str),
  milestone_id: orNull(int),
  milestone_due_date: orNull(str),
  milestone_start_date: orNull(str),
  age_days: int,
  cycle_time: orNull(int),
  is_stale: bool,
  issue_type: orNull(str),
  impact: orNull(str),
  priority: str,
  priority_rank: orNull(int),
  team: orNull(str),
  stage: str,
  stage_type: orNull(str),
  stage_order: int,
  days_in_stage: int,
  quality_signals: arr(str),
  quality_hints: arr(str),
});

export const syncStatus = obj({
  status: str,
  last_sync: str,
  last_sync_at: orNull(str),
  last_full_sync_at: orNull(str),
  projects: arr(
    obj({
      project_id: int,
      last_updated_at: orNull(str),
      last_sync_at: orNull(str),
      issue_count: int,
      last_error: orNull(str),
    }),
  ),
});

export const dashboardPayload = obj({
  issues: arr(issueItem),
  filter_options: obj({
    teams: arr(str),
    contexts: arr(str),
    milestones: arr(str),
    min_date: orNull(str),
    max_date: orNull(str),
  }),
  label_styles: rec(obj({ color: str, text_color: str })),
  stages: arr(obj({ name: str, type: str, description: str })),
  palettes: obj({ light: rec(str), dark: rec(str), priority_order: arr(str) }),
  sync_status: syncStatus,
  version: str,
  generated_at: str,
  processing_errors: arr(obj({ project_id: int, message: str })),
});

export const healthShape = obj({ status: lit("ok") }, true);

export const syncSchedulerStatus = obj(
  {
    enabled: bool,
    interval_minutes: num,
    full_sync_interval_hours: orNull(num),
    running: bool,
    last_started_at: orNull(str),
    last_finished_at: orNull(str),
    last_success: orNull(bool),
    last_full_sync_at: orNull(str),
    next_run_at: orNull(str),
  },
  true,
);

export const adminStatus = obj({ authenticated: bool });
export const adminJob = obj({ step: str, returncode: int, stdout: str, stderr: str, success: bool });

export const ruleSetBody = obj({
  project_ids: arr(int),
  team: str,
  classification: arr(
    obj({ name: str, values: arr(obj({ name: str, labels: arr(str), title: arr(str) })) }),
  ),
  contexts: obj({
    rules: arr(obj({ name: str, labels: arr(str), title: arr(str) })),
    require_assignment: bool,
  }),
  workflow: obj({
    stages: arr(obj({ name: str, labels: arr(str), type: str, description: str })),
  }),
  validation: obj({
    required_labels: rec(arr(str)),
    required_fields: rec(arr(str)),
    stale_threshold_days: int,
    max_cycle_time_days: int,
  }),
  colors: rec(any),
});

export const ruleSetItem = obj({ name: str, revision: str, rule: ruleSetBody });

export const ruleSetsResponse = obj({
  rule_sets: arr(ruleSetItem),
  load_errors: rec(str),
  source: lit("template", "user"),
  default_name: orNull(str),
  palette_defaults: obj({ light: rec(str), dark: rec(str) }),
});

export const ruleSaveResponse = obj({ rule_set: ruleSetItem, job: adminJob });

const countChange = obj({ name: orNull(str), before: int, after: int });

export const impactSummary = obj({
  total_issues: int,
  project_ids: arr(int),
  types: arr(countChange),
  impacts: arr(countChange),
  priorities: arr(countChange),
  stages: arr(countChange),
  contexts: arr(countChange),
  quality: arr(countChange),
  unmapped_labels: arr(obj({ name: str, count: int })),
  unmapped_label_total: int,
  label_pattern_counts: rec(int),
  title_pattern_counts: rec(int),
});

export const rulePreviewResponse = obj({
  problems: arr(obj({ path: str, message: str })),
  impact: orNull(impactSummary),
});

export const ruleVersion = obj({ id: str, kind: lit("history", "template"), saved_at: orNull(str) });

export const gitlabUser = obj({
  name: str,
  username: str,
  avatar_url: orNull(str),
  web_url: orNull(str),
});

export const gitlabAccount = obj({
  name: str,
  username: str,
  avatar_url: orNull(str),
  web_url: orNull(str),
  scopes: orNull(arr(str)),
});

export const issueMember = obj({
  id: int,
  name: str,
  username: str,
  avatar_url: orNull(str),
  web_url: orNull(str),
});

/** `GET .../issues/{iid}/edit` (TypeScript server only). */
export const issueEditState = obj({
  description: str,
  updated_at: str,
  assignees: arr(issueMember),
  milestone_id: orNull(int),
  due_date: orNull(str),
  weight: orNull(int),
  weight_available: bool,
});

/** `GET .../templates/issues` (TypeScript server only). */
export const issueTemplateRef = obj({ key: str, name: str });

/** `POST .../projects/{id}/issues`: the created issue. */
export const createdIssue = obj({ id: int, iid: int, project_id: int, web_url: str });

export const issueMilestone = obj({
  id: int,
  title: str,
  state: lit("active", "closed"),
  due_date: orNull(str),
  from_group: bool,
});

const issueEventBase = { id: int, created_at: str, user: orNull(gitlabUser) };
const issueEvent: Shape = {
  kind: "union",
  options: [
    obj({
      ...issueEventBase,
      kind: lit("label"),
      action: lit("add", "remove"),
      label: orNull(obj({ name: str, color: str, text_color: str })),
    }),
    obj({ ...issueEventBase, kind: lit("milestone"), action: lit("add", "remove"), milestone: orNull(obj({ title: str })) }),
    obj({ ...issueEventBase, kind: lit("state"), state: lit("closed", "reopened"), source: orNull(str) }),
  ],
};

const issueMergeRequest = obj({
  iid: int,
  title: str,
  state: lit("opened", "closed", "merged", "locked"),
  draft: bool,
  web_url: orNull(str),
  reference: str,
  full_reference: str,
  source_branch: orNull(str),
  target_branch: orNull(str),
  pipeline_status: orNull(str),
});

const issueDevelopment = obj({
  closing_merge_requests: arr(issueMergeRequest),
  related_merge_requests: arr(issueMergeRequest),
  related_branches: arr(obj({ name: str, compare_url: orNull(str) })),
});

const issueReaction = obj({ name: str, emoji: str, count: int, users: arr(str), mine: bool });

const issueNote = obj({
  id: str,
  note_id: orNull(int),
  discussion_id: orNull(str),
  author: orNull(gitlabUser),
  body: str,
  body_html: str,
  system: bool,
  created_at: str,
  can_edit: bool,
  reactions: arr(issueReaction),
});

export const issueDetail = obj({
  project_id: int,
  iid: int,
  title: str,
  state: str,
  web_url: orNull(str),
  description_html: str,
  author: orNull(gitlabUser),
  assignees: arr(gitlabUser),
  labels: arr(obj({ name: str, color: str, text_color: str })),
  milestone: orNull(str),
  milestone_due_date: orNull(str),
  created_at: str,
  updated_at: str,
  closed_at: orNull(str),
  reactions: arr(issueReaction),
  current_username: orNull(str),
  linked_items: orNull(
    arr(obj({ issue_link_id: int, project_id: int, iid: int, title: str, state: str, web_url: orNull(str), reference: str, link_type: str, assignee: orNull(obj({ name: str, username: str })) })),
  ),
  events: orNull(arr(issueEvent)),
  development: orNull(issueDevelopment),
  participants: orNull(arr(gitlabUser)),
  notes: arr(issueNote),
  notes_truncated: bool,
  notes_cursor: orNull(str),
  server_write_enabled: bool,
});

/** `GET .../merge-requests?query=` and `GET .../epics?query=` (TypeScript server only). */
export const mergeRequestSuggestion = obj({ iid: int, title: str, draft: bool });
export const epicSuggestions = obj({ available: bool, epics: arr(obj({ iid: int, title: str })) });

/** The page `GET .../issues/{iid}/notes?before=` answers: older notes, oldest first. */
export const issueNotesPage = obj({ notes: arr(issueNote), notes_truncated: bool, notes_cursor: orNull(str) });

/** Validation error: `detail` is a list of located messages. */
export const validationError = obj({
  detail: arr(obj({ loc: arr(any), msg: str }, true)),
});
export const detailMessage = obj({ detail: str });
export const problemsError = obj({
  detail: obj({ message: str, problems: arr(obj({ path: str, message: str })) }),
});

const myWorkList = (item: Shape): Shape => obj({ items: arr(item), more: bool });
const myMergeRequest = obj({
  id: int,
  iid: int,
  title: str,
  reference: str,
  web_url: orNull(str),
  draft: bool,
  updated_at: str,
});

export const myWork = obj({
  user: gitlabUser,
  work_items: myWorkList(
    obj({
      id: int,
      iid: int,
      project_id: int,
      title: str,
      reference: str,
      web_url: orNull(str),
      due_date: orNull(str),
      updated_at: str,
    }),
  ),
  assigned_merge_requests: myWorkList(myMergeRequest),
  review_requests: myWorkList(myMergeRequest),
  todos: myWorkList(
    obj({
      id: int,
      action_name: str,
      target_type: str,
      target_id: orNull(int),
      title: str,
      web_url: orNull(str),
      project_path: orNull(str),
      author_name: orNull(str),
      created_at: str,
    }),
  ),
});

export const okShape = obj({ ok: bool });
