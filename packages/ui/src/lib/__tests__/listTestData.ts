import type { IssueItem, MergeRequestItem, MyTodo } from "../types";

export const GITLAB = "https://gitlab.example.com";

export const mergeRequest = (id: number, extra: Partial<MergeRequestItem> = {}): MergeRequestItem => ({
  id,
  iid: id,
  project_id: 1,
  title: `Merge request ${id}`,
  reference: `g/p!${id}`,
  web_url: `${GITLAB}/g/p/-/merge_requests/${id}`,
  draft: false,
  author: "ann",
  assignees: [],
  reviewers: [],
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
  issue_ids: [],
  ...extra,
});

export const todo = (id: number, extra: Partial<MyTodo> = {}): MyTodo => ({
  id,
  action_name: "assigned",
  target_type: "Issue",
  target_id: 100 + id,
  title: `Todo ${id}`,
  web_url: `${GITLAB}/g/p/-/issues/${100 + id}`,
  project_path: "g/p",
  author_name: "Ann",
  created_at: "2026-01-01T00:00:00Z",
  ...extra,
});

export const issue = (id: number, extra: Partial<IssueItem> = {}): IssueItem => ({
  id,
  iid: id,
  project_id: 1,
  title: `Issue ${id}`,
  state: "opened",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-02T00:00:00Z",
  closed_at: null,
  labels: [],
  contexts: [],
  work_item_type: "ISSUE",
  parent_id: null,
  child_ids: [],
  web_url: `${GITLAB}/g/p/-/issues/${id}`,
  assignee: "ann",
  milestone: null,
  milestone_id: null,
  milestone_due_date: null,
  milestone_start_date: null,
  age_days: 1,
  cycle_time: null,
  is_stale: false,
  issue_type: null,
  impact: null,
  priority: "P2",
  priority_rank: 1,
  team: "Core",
  stage: "Review",
  stage_type: "waiting",
  stage_order: 1,
  days_in_stage: 1,
  quality_signals: [],
  quality_hints: [],
  ...extra,
});

export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
