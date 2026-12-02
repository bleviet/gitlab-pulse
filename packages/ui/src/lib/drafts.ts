export type DraftKind = "comment" | "description";

const draftKey = (kind: DraftKind, projectId: number, iid: number): string =>
  `insights_draft_${kind}:${projectId}:${iid}`;

/** The unsent text saved for an issue, or an empty string when there is none. */
export function loadDraft(kind: DraftKind, projectId: number, iid: number): string {
  try {
    return localStorage.getItem(draftKey(kind, projectId, iid)) ?? "";
  } catch {
    return "";
  }
}

/** Saves the text, or removes the draft when the text is empty. */
export function saveDraft(kind: DraftKind, projectId: number, iid: number, text: string): void {
  if (text === "") {
    clearDraft(kind, projectId, iid);
    return;
  }
  try {
    localStorage.setItem(draftKey(kind, projectId, iid), text);
  } catch {
    // ignore storage restriction
  }
}

export function clearDraft(kind: DraftKind, projectId: number, iid: number): void {
  try {
    localStorage.removeItem(draftKey(kind, projectId, iid));
  } catch {
    // ignore storage restriction
  }
}

/** A description draft with the `updated_at` it was written against, so a later change in GitLab still conflicts. */
export interface DescriptionDraft {
  text: string;
  updatedAt: string;
}

/** The saved description draft; a missing, empty or unreadable value counts as no draft. */
export function loadDescriptionDraft(projectId: number, iid: number): DescriptionDraft | null {
  try {
    const value: unknown = JSON.parse(loadDraft("description", projectId, iid));
    if (
      typeof value === "object" &&
      value !== null &&
      "text" in value &&
      typeof value.text === "string" &&
      value.text !== "" &&
      "updatedAt" in value &&
      typeof value.updatedAt === "string"
    ) {
      return { text: value.text, updatedAt: value.updatedAt };
    }
  } catch {
    // not JSON: a value from an older version counts as no draft
  }
  return null;
}

/** Saves the text with its `updated_at`, or removes the draft when the text is empty. */
export function saveDescriptionDraft(
  projectId: number,
  iid: number,
  text: string,
  updatedAt: string,
): void {
  saveDraft("description", projectId, iid, text === "" ? "" : JSON.stringify({ text, updatedAt }));
}
