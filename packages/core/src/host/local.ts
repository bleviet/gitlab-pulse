/**
 * Handlers for a Local profile: every transport operation answered by a
 * `InsightsEngine` in this process. Statuses and messages are those of
 * `apps/server`.
 *
 * A Local profile has one user: the person who owns the host and the tokens. So
 * there is no admin login (the profile counts as authenticated). The profile's
 * read token is the "user token" for issue reads and the write token the one
 * for the calls `apps/server` serves through its write client; without a write
 * token the read token serves both. A token the webview sends with a call takes
 * precedence.
 */

import { ISSUE_TEXT_HIT_LIMIT } from "../db/store.js";
import type { GitLabClient } from "../gitlab/client.js";
import { ConfigurationConflictError } from "../rules/preview.js";
import { defaultPalettes } from "../dashboard/palettes.js";
import type { InsightsEngine, SyncSummary } from "../engine.js";
import { resolveImageMediaType } from "../gitlab/uploads.js";
import {
  RuleSetExistsError,
  RuleSetNotFoundError,
  RuleValidationError,
  RuleVersionNotFoundError,
  effectiveDefaultName,
  parseRuleYaml,
  uniqueName,
} from "../rules/store.js";
import type { RuleSetProblem, StoredRuleSet } from "../rules/store.js";
import type { DomainRule } from "../rules/loader.js";
import { toBase64 } from "./binary.js";
import {
  MAX_DESCRIPTION_LENGTH,
  MAX_SEARCH_LENGTH,
  boundedText,
  commentBody,
  discussionId,
  expectedArg,
  idList,
  issueSearchText,
  issueTitle,
  linkType,
  newIssueArg,
  notesCursor,
  optionalDate,
  optionalId,
  optionalToken,
  optionalWeight,
  positiveId,
  reactionName,
  reactionTarget,
  ruleBodyArg,
  snippetIds,
  stateEvent,
  stringList,
  templateKey,
  text,
  timestamp,
  uploadFilename,
  uploadSecret,
} from "./checks.js";
import {
  CONFLICT_PREVIEW_MESSAGE,
  HostError,
  TOKEN_REQUIRED_MESSAGE,
  guarded,
  invalidArgument,
  mapStoreError,
  mapped,
  problemsError,
} from "./errors.js";
import { bodyToRule, duplicateClassificationProblems, ruleToBody } from "./ruleBody.js";
import type { RuleSetBody } from "./ruleBody.js";
import type { AdminJob, RuleSetItem, TransportHandlers } from "./types.js";

/** Only the saved rule set's own unchanged colours are exempt; creating from the editor is the exception. */
const STRICT_COLOURS = { exemptColorsOfAnySet: false };

export interface LocalHandlerOptions {
  /** The profile's read token, used for sync and live reads; null when none is saved. */
  token: string | null;
  /** The profile's write token for issue edits; null falls back to the read token. */
  writeToken: string | null;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Runs one task at a time, in call order. */
class Mutex {
  private tail: Promise<void> = Promise.resolve();

  run<T>(task: () => Promise<T>): Promise<T> {
    const result = this.tail.then(task);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

/** The "Sync Results" listing returned as the job output. */
export function summaryText(summary: SyncSummary): string {
  const lines = ["Sync Results:"];
  for (const id of summary.synced_projects) lines.push(`  Project ${id}: synced`);
  for (const id of summary.skipped_projects) {
    lines.push(`  Project ${id}: SKIPPED (unchanged or local seeded data)`);
  }
  for (const failure of summary.failed_projects) {
    lines.push(`  Project ${failure.project_id}: FAILED (${failure.error})`);
  }
  lines.push(
    `Updated ${summary.updated_issues} issues, deleted ${summary.deleted_issues}, ` +
      `full check on ${summary.reconciled_projects.length} projects.`,
  );
  return `${lines.join("\n")}\n`;
}

function toItem(stored: StoredRuleSet): RuleSetItem {
  return { name: stored.name, revision: stored.revision, rule: ruleToBody(stored.rule) };
}

export function createLocalHandlers(
  engine: InsightsEngine,
  { token, writeToken }: LocalHandlerOptions,
): TransportHandlers {
  const rules = engine.rules;
  const previewLock = new Mutex();

  const jobFor = async (step: string, run: () => Promise<string>): Promise<AdminJob> => {
    try {
      return { step, returncode: 0, stdout: await run(), stderr: "", success: true };
    } catch (error) {
      return { step, returncode: 1, stdout: "", stderr: errorText(error), success: false };
    }
  };

  /** With `projectIds` only those projects sync, without reconcile. */
  const runCollector = (projectIds?: number[]): Promise<AdminJob> =>
    jobFor("Collector (L1)", async () =>
      summaryText(await engine.sync(projectIds === undefined ? {} : { projectIds })),
    );

  const runProcessor = (): Promise<AdminJob> =>
    jobFor("Processor (L2)", async () => {
      engine.reprocess();
      return "Dashboard data re-derived from stored issues and the active rules.\n";
    });

  const saveResponse = async (stored: StoredRuleSet) => {
    const job = await runProcessor();
    engine.invalidate();
    return { rule_set: toItem(stored), job };
  };

  const clientFor = (userToken: unknown, profileToken: string | null): GitLabClient => {
    const effective = (optionalToken(userToken) ?? "").trim() || profileToken;
    if (effective === null) throw new HostError(401, TOKEN_REQUIRED_MESSAGE);
    return engine.gitlabClient(effective);
  };

  /** Live reads: the token the webview sent, else the profile's read token. */
  const client = (userToken: unknown): GitLabClient => clientFor(userToken, token);

  /** Edits, and the calls the server also serves with the write token: the webview's token, else the write token, else the read token. */
  const writeClient = (userToken: unknown): GitLabClient =>
    clientFor(userToken, writeToken ?? token);

  const withWriteFlag = async <T extends object>(task: () => Promise<T>) =>
    mapped(async () => ({ ...(await task()), server_write_enabled: true }));

  const checkDraft = async (
    name: string,
    body: RuleSetBody,
  ): Promise<{ rule: DomainRule | null; problems: RuleSetProblem[] }> => {
    await guarded(() => rules.checkExists(name));
    const duplicates = duplicateClassificationProblems(body);
    if (duplicates.length > 0) return { rule: null, problems: duplicates };
    const rule = bodyToRule(body);
    return { rule, problems: await rules.validateDraft(name, rule, STRICT_COLOURS) };
  };

  const runPreview = (name: string, rule: DomainRule, allowNew = false) =>
    previewLock.run(async () => {
      try {
        return { problems: [], impact: await engine.previewRule(name, rule, { allowNew }) };
      } catch (error) {
        if (error instanceof ConfigurationConflictError) {
          throw new HostError(409, CONFLICT_PREVIEW_MESSAGE);
        }
        throw mapStoreError(error);
      }
    });

  /** Parses and validates a rule file's text for `name`; problems become a 422. */
  const parseText = async (name: string, yaml: string): Promise<DomainRule> => {
    const rule = await guarded(async () => parseRuleYaml(yaml));
    const problems = await rules.validateDraft(name, rule, STRICT_COLOURS);
    if (problems.length > 0) throw problemsError(problems);
    return rule;
  };

  return {
    fetchDashboard: () => engine.getDashboard(),
    fetchSyncSchedulerStatus: () => engine.schedulerStatus(),
    searchIssueText: async (query) => ({
      hits: await engine.searchIssueText(issueSearchText(query, "The search text")),
    }),
    searchIssueTextIds: async (query) => ({
      hits: (await engine.searchIssueTextIds(issueSearchText(query, "The search text"), ISSUE_TEXT_HIT_LIMIT)).map(
        (id) => ({ id }),
      ),
    }),
    fetchIssueTextSnippets: async (query, ids) => {
      const q = issueSearchText(query, "The search text");
      const wanted = snippetIds(ids, "The issue ids");
      const found = await engine.issueTextSnippets(q, wanted);
      const snippets: { id: number; snippet: string }[] = [];
      for (const id of new Set(wanted)) {
        const snippet = found.get(id);
        if (snippet !== undefined) snippets.push({ id, snippet });
      }
      return { snippets };
    },

    fetchAdminStatus: async () => ({ authenticated: true }),
    adminLogin: async () => ({ authenticated: true }),
    adminLogout: async () => ({ authenticated: true }),
    runCollector: () => runCollector(),
    runProcessor,
    clearDashboardCache: async () => {
      engine.invalidate();
      return { ok: true };
    },

    fetchRules: async () => {
      const { ruleSets, errors } = await rules.listRuleSets();
      const { light, dark } = defaultPalettes();
      return {
        rule_sets: ruleSets.map(toItem),
        load_errors: errors,
        source: await rules.source(),
        default_name: effectiveDefaultName(new Map(ruleSets.map((s) => [s.name, s.rule]))),
        palette_defaults: { light, dark },
      };
    },

    fetchRuleText: async (name) => {
      const checked = text(name, "The rule set name");
      await guarded(() => rules.checkExists(checked));
      return guarded(() => rules.readText(checked));
    },

    saveRuleText: async (name, revision, yaml) => {
      const [checked, rev, content] = [
        text(name, "The rule set name"),
        text(revision, "The revision"),
        text(yaml, "The rule text"),
      ];
      await guarded(() => rules.checkExists(checked));
      await parseText(checked, content);
      return saveResponse(await guarded(() => rules.writeText(checked, content, rev)));
    },

    importRuleText: async (name, yaml) => {
      const [checked, content] = [text(name, "The rule set name"), text(yaml, "The rule text")];
      try {
        const { stored } = await rules.importRuleSet(checked, content);
        return await saveResponse(stored);
      } catch (error) {
        if (error instanceof RuleValidationError) throw problemsError(error.problems);
        throw mapStoreError(error);
      }
    },

    previewRuleImport: async (name, yaml) => {
      const [checked, content] = [text(name, "The rule set name"), text(yaml, "The rule text")];
      try {
        await rules.checkExists(checked);
      } catch (error) {
        if (!(error instanceof RuleSetNotFoundError)) throw mapStoreError(error);
      }
      return runPreview(checked, await parseText(checked, content), true);
    },

    saveRuleSet: async (name, revision, body) => {
      const [checked, rev] = [text(name, "The rule set name"), text(revision, "The revision")];
      const { rule, problems } = await checkDraft(checked, ruleBodyArg(body));
      if (problems.length > 0 || rule === null) throw problemsError(problems);
      return saveResponse(await guarded(() => rules.write(checked, rule, rev)));
    },

    createRuleSet: async (body) => {
      const parsed = ruleBodyArg(body);
      const duplicates = duplicateClassificationProblems(parsed);
      if (duplicates.length > 0) throw problemsError(duplicates);
      const rule = bodyToRule(parsed);
      const { ruleSets, errors } = await rules.listRuleSets();
      const taken = new Set([
        ...ruleSets.map((s) => s.name),
        ...Object.keys(errors).map((file) => file.replace(/\.[^.]*$/, "")),
      ]);
      const name = uniqueName(rule.team, taken);
      const problems = await rules.validateDraft(name, rule, { exemptColorsOfAnySet: true });
      if (problems.length > 0) throw problemsError(problems);
      try {
        return await saveResponse(await rules.create(name, rule));
      } catch (error) {
        if (error instanceof RuleSetExistsError) throw new HostError(409, error.message);
        throw mapStoreError(error);
      }
    },

    deleteRuleSet: async (name, revision) => {
      const [checked, rev] = [text(name, "The rule set name"), text(revision, "The revision")];
      await guarded(() => rules.checkExists(checked));
      const stored = new Map((await rules.listRuleSets()).ruleSets.map((s) => [s.name, s.rule]));
      if (checked === effectiveDefaultName(stored)) {
        throw new HostError(
          422,
          "The rule set that applies to all other projects cannot be deleted.",
        );
      }
      if (stored.size <= 1) throw new HostError(422, "The last rule set cannot be deleted.");
      await guarded(() => rules.delete(checked, rev));
      return { job: await runProcessor() };
    },

    fetchRuleVersions: async (name) => {
      const checked = text(name, "The rule set name");
      await guarded(() => rules.checkExists(checked));
      const versions = await guarded(() => rules.listVersions(checked));
      return {
        versions: versions.map((v) => ({ id: v.id, kind: v.kind, saved_at: v.savedAt })),
      };
    },

    fetchRuleVersion: async (name, id) => {
      const [checked, versionId] = [text(name, "The rule set name"), text(id, "The version id")];
      await guarded(() => rules.checkExists(checked));
      try {
        return { rule: ruleToBody(await rules.readVersion(checked, versionId)) };
      } catch (error) {
        if (error instanceof RuleVersionNotFoundError) throw new HostError(404, error.message);
        throw new HostError(422, "This version cannot be read.");
      }
    },

    previewRuleSet: async (name, body) => {
      const checked = text(name, "The rule set name");
      const { rule, problems } = await checkDraft(checked, ruleBodyArg(body));
      if (problems.length > 0 || rule === null) {
        return {
          problems: problems.map((p) => ({ path: p.path, message: p.message })),
          impact: null,
        };
      }
      return runPreview(checked, rule);
    },

    fetchGitLabUser: async (userToken) =>
      mapped(async () => {
        const gitlab = writeClient(userToken);
        const [user, scopes] = await Promise.all([gitlab.getCurrentUser(), gitlab.tokenScopes()]);
        return { ...user, scopes };
      }),

    fetchIssueDetail: async (projectId, iid, userToken) => {
      const [pid, issue] = [positiveId(projectId, "The project id"), positiveId(iid, "The issue iid")];
      const gitlab = client(userToken);
      return withWriteFlag(() =>
        gitlab.fetchIssueDetail(pid, issue, { includeInternalNotes: true, allowConfidential: true }),
      );
    },

    fetchIssueUpload: async (projectId, secret, filename, userToken) => {
      const pid = positiveId(projectId, "The project id");
      const [key, name] = [uploadSecret(secret), uploadFilename(filename)];
      const gitlab = client(userToken);
      const { content, contentType } = await mapped(() => gitlab.downloadUpload(pid, key, name));
      const mediaType = resolveImageMediaType(content, contentType, name);
      if (mediaType === null) {
        throw new HostError(415, "Only image uploads can be shown in Insights for GitLab.");
      }
      return { base64: toBase64(content), contentType: mediaType };
    },

    fetchProjectLabels: async (projectId, userToken) => {
      const pid = positiveId(projectId, "The project id");
      const gitlab = client(userToken);
      return mapped(() => gitlab.listProjectLabels(pid));
    },

    postIssueNote: async (projectId, iid, body, userToken) => {
      const [pid, issue] = [positiveId(projectId, "The project id"), positiveId(iid, "The issue iid")];
      const note = text(body, "The comment");
      if (note.trim() === "") throw invalidArgument("Comment body must not be blank.");
      const gitlab = writeClient(userToken);
      return withWriteFlag(async () => {
        await gitlab.addNote(pid, issue, note);
        return gitlab.fetchIssueDetail(pid, issue, { includeInternalNotes: true });
      });
    },

    fetchIssueNotesBefore: async (projectId, iid, cursor, userToken) => {
      const [pid, issue] = [positiveId(projectId, "The project id"), positiveId(iid, "The issue iid")];
      const before = notesCursor(cursor, "The cursor");
      const gitlab = client(userToken);
      return mapped(() =>
        gitlab.fetchIssueNotesBefore(pid, issue, before, { includeInternalNotes: true, allowConfidential: true }),
      );
    },

    replyToIssueNote: async (projectId, iid, thread, body, userToken) => {
      const [pid, issue] = [positiveId(projectId, "The project id"), positiveId(iid, "The issue iid")];
      const discussion = discussionId(thread, "The discussion id");
      const reply = commentBody(body, "The comment");
      const gitlab = writeClient(userToken);
      return withWriteFlag(async () => {
        await gitlab.replyToNote(pid, issue, discussion, reply);
        return gitlab.fetchIssueDetail(pid, issue, { includeInternalNotes: true });
      });
    },

    updateIssueNote: async (projectId, iid, noteId, body, userToken) => {
      const [pid, issue] = [positiveId(projectId, "The project id"), positiveId(iid, "The issue iid")];
      const note = positiveId(noteId, "The note id");
      const content = commentBody(body, "The comment");
      const gitlab = writeClient(userToken);
      return withWriteFlag(async () => {
        await gitlab.updateNote(pid, issue, note, content);
        return gitlab.fetchIssueDetail(pid, issue, { includeInternalNotes: true });
      });
    },

    deleteIssueNote: async (projectId, iid, noteId, userToken) => {
      const [pid, issue] = [positiveId(projectId, "The project id"), positiveId(iid, "The issue iid")];
      const note = positiveId(noteId, "The note id");
      const gitlab = writeClient(userToken);
      return withWriteFlag(async () => {
        await gitlab.deleteNote(pid, issue, note);
        return gitlab.fetchIssueDetail(pid, issue, { includeInternalNotes: true });
      });
    },

    toggleReaction: async (projectId, iid, target, name, userToken) => {
      const [pid, issue] = [positiveId(projectId, "The project id"), positiveId(iid, "The issue iid")];
      const awardable = reactionTarget(target, "The reaction target");
      const emoji = reactionName(name, "The emoji name");
      const gitlab = writeClient(userToken);
      return withWriteFlag(async () => {
        await gitlab.toggleReaction(pid, issue, awardable, emoji);
        return gitlab.fetchIssueDetail(pid, issue, { includeInternalNotes: true });
      });
    },

    updateIssueLabels: async (projectId, iid, add, remove, userToken) => {
      const [pid, issue] = [positiveId(projectId, "The project id"), positiveId(iid, "The issue iid")];
      const [added, removed] = [stringList(add, "The labels to add"), stringList(remove, "The labels to remove")];
      if (added.length === 0 && removed.length === 0) {
        throw invalidArgument("Provide at least one label to add or remove.");
      }
      const gitlab = writeClient(userToken);
      return withWriteFlag(async () => {
        await gitlab.updateLabels(pid, issue, added, removed);
        return gitlab.fetchIssueDetail(pid, issue, { includeInternalNotes: true });
      });
    },

    fetchIssueEditState: async (projectId, iid, userToken) => {
      const [pid, issue] = [positiveId(projectId, "The project id"), positiveId(iid, "The issue iid")];
      const gitlab = writeClient(userToken);
      return mapped(() => gitlab.getIssueEditState(pid, issue));
    },

    fetchProjectMembers: async (projectId, query, userToken) => {
      const pid = positiveId(projectId, "The project id");
      const search = boundedText(query, "The search text", MAX_SEARCH_LENGTH);
      const gitlab = writeClient(userToken);
      return mapped(() => gitlab.listProjectMembers(pid, search));
    },

    fetchProjectMilestones: async (projectId, userToken) => {
      const pid = positiveId(projectId, "The project id");
      const gitlab = writeClient(userToken);
      return mapped(() => gitlab.listIssueMilestones(pid));
    },

    fetchIssueTemplates: async (projectId, userToken) => {
      const pid = positiveId(projectId, "The project id");
      const gitlab = client(userToken);
      return mapped(() => gitlab.listIssueTemplates(pid));
    },

    fetchIssueTemplate: async (projectId, key, userToken) => {
      const pid = positiveId(projectId, "The project id");
      const templateName = templateKey(key, "The template key");
      const gitlab = client(userToken);
      return mapped(async () => ({ content: await gitlab.getIssueTemplate(pid, templateName) }));
    },

    createIssue: async (projectId, fields, userToken) => {
      const pid = positiveId(projectId, "The project id");
      const checked = newIssueArg(fields);
      const gitlab = writeClient(userToken);
      return mapped(() => gitlab.createIssue(pid, checked));
    },

    fetchProjectMergeRequests: async (projectId, query, userToken) => {
      const pid = positiveId(projectId, "The project id");
      const search = boundedText(query, "The search text", MAX_SEARCH_LENGTH);
      const gitlab = writeClient(userToken);
      return mapped(() => gitlab.searchMergeRequests(pid, search));
    },

    fetchGroupEpics: async (projectId, query, userToken) => {
      const pid = positiveId(projectId, "The project id");
      const search = boundedText(query, "The search text", MAX_SEARCH_LENGTH);
      const gitlab = writeClient(userToken);
      return mapped(() => gitlab.searchGroupEpics(pid, search));
    },

    fetchMe: async (userToken) => {
      const gitlab = client(userToken);
      return mapped(() => gitlab.getCurrentUser());
    },

    fetchTodos: async (userToken) => {
      const gitlab = client(userToken);
      return mapped(() => gitlab.fetchTodos());
    },

    markTodoDone: async (id, userToken) => {
      const todoId = positiveId(id, "The to-do id");
      const gitlab = writeClient(userToken);
      await mapped(() => gitlab.markTodoDone(todoId));
      return { ok: true };
    },

    previewIssueMarkdown: async (projectId, markdown, userToken) => {
      const pid = positiveId(projectId, "The project id");
      const source = boundedText(markdown, "The text", MAX_DESCRIPTION_LENGTH);
      const gitlab = writeClient(userToken);
      return { html: await mapped(() => gitlab.renderMarkdown(pid, source)) };
    },

    updateIssueAssignees: async (projectId, iid, assigneeIds, expected, userToken) => {
      const [pid, issue] = [positiveId(projectId, "The project id"), positiveId(iid, "The issue iid")];
      const ids = idList(assigneeIds, "The assignees");
      const started = expectedArg(expected, (value) => idList(value, "The expected assignees"));
      const gitlab = writeClient(userToken);
      return withWriteFlag(async () => {
        await gitlab.updateAssignees(pid, issue, ids, started);
        return gitlab.fetchIssueDetail(pid, issue, { includeInternalNotes: true });
      });
    },

    updateIssueMilestone: async (projectId, iid, milestoneId, expected, userToken) => {
      const [pid, issue] = [positiveId(projectId, "The project id"), positiveId(iid, "The issue iid")];
      const milestone = optionalId(milestoneId, "The milestone id");
      const started = expectedArg(expected, (value) => optionalId(value, "The expected milestone id"));
      const gitlab = writeClient(userToken);
      return withWriteFlag(async () => {
        await gitlab.updateMilestone(pid, issue, milestone, started);
        return gitlab.fetchIssueDetail(pid, issue, { includeInternalNotes: true });
      });
    },

    updateIssueState: async (projectId, iid, event, userToken) => {
      const [pid, issue] = [positiveId(projectId, "The project id"), positiveId(iid, "The issue iid")];
      const stateChange = stateEvent(event, "The state event");
      const gitlab = writeClient(userToken);
      return withWriteFlag(async () => {
        await gitlab.updateState(pid, issue, stateChange);
        return gitlab.fetchIssueDetail(pid, issue, { includeInternalNotes: true });
      });
    },

    updateIssueDueDate: async (projectId, iid, dueDate, expected, userToken) => {
      const [pid, issue] = [positiveId(projectId, "The project id"), positiveId(iid, "The issue iid")];
      const date = optionalDate(dueDate, "The due date");
      const started = expectedArg(expected, (value) => optionalDate(value, "The expected due date"));
      const gitlab = writeClient(userToken);
      return withWriteFlag(async () => {
        await gitlab.updateDueDate(pid, issue, date, started);
        return gitlab.fetchIssueDetail(pid, issue, { includeInternalNotes: true });
      });
    },

    updateIssueTitle: async (projectId, iid, title, expected, userToken) => {
      const [pid, issue] = [positiveId(projectId, "The project id"), positiveId(iid, "The issue iid")];
      const checked = issueTitle(title, "The title");
      const started = expectedArg(expected, (value) => issueTitle(value, "The expected title"));
      const gitlab = writeClient(userToken);
      return withWriteFlag(async () => {
        await gitlab.updateTitle(pid, issue, checked, started);
        return gitlab.fetchIssueDetail(pid, issue, { includeInternalNotes: true });
      });
    },

    updateIssueWeight: async (projectId, iid, weight, expected, userToken) => {
      const [pid, issue] = [positiveId(projectId, "The project id"), positiveId(iid, "The issue iid")];
      const checked = optionalWeight(weight, "The weight");
      const started = expectedArg(expected, (value) => optionalWeight(value, "The expected weight"));
      const gitlab = writeClient(userToken);
      return withWriteFlag(async () => {
        await gitlab.updateWeight(pid, issue, checked, started);
        return gitlab.fetchIssueDetail(pid, issue, { includeInternalNotes: true });
      });
    },

    addIssueLink: async (projectId, iid, targetProjectId, targetIid, type, userToken) => {
      const [pid, issue] = [positiveId(projectId, "The project id"), positiveId(iid, "The issue iid")];
      const [targetPid, targetIssue] = [
        positiveId(targetProjectId, "The target project id"),
        positiveId(targetIid, "The target issue iid"),
      ];
      const kind = linkType(type, "The link type");
      const gitlab = writeClient(userToken);
      return withWriteFlag(async () => {
        await gitlab.addIssueLink(pid, issue, targetPid, targetIssue, kind);
        return gitlab.fetchIssueDetail(pid, issue, { includeInternalNotes: true });
      });
    },

    removeIssueLink: async (projectId, iid, issueLinkId, userToken) => {
      const [pid, issue] = [positiveId(projectId, "The project id"), positiveId(iid, "The issue iid")];
      const linkId = positiveId(issueLinkId, "The link id");
      const gitlab = writeClient(userToken);
      return withWriteFlag(async () => {
        await gitlab.removeIssueLink(pid, issue, linkId);
        return gitlab.fetchIssueDetail(pid, issue, { includeInternalNotes: true });
      });
    },

    addChildItem: async (projectId, iid, childIid, userToken) => {
      const [pid, issue] = [positiveId(projectId, "The project id"), positiveId(iid, "The issue iid")];
      const child = positiveId(childIid, "The child issue iid");
      const gitlab = writeClient(userToken);
      return withWriteFlag(async () => {
        await gitlab.addChildItem(pid, issue, child);
        return gitlab.fetchIssueDetail(pid, issue, { includeInternalNotes: true });
      });
    },

    createChildTask: async (projectId, iid, title, userToken) => {
      const [pid, issue] = [positiveId(projectId, "The project id"), positiveId(iid, "The issue iid")];
      const taskTitle = issueTitle(title, "The title");
      const gitlab = writeClient(userToken);
      return withWriteFlag(async () => {
        await gitlab.createChildTask(pid, issue, taskTitle);
        return gitlab.fetchIssueDetail(pid, issue, { includeInternalNotes: true });
      });
    },

    removeChildItem: async (projectId, iid, childIid, userToken) => {
      const [pid, issue] = [positiveId(projectId, "The project id"), positiveId(iid, "The issue iid")];
      const child = positiveId(childIid, "The child issue iid");
      const gitlab = writeClient(userToken);
      return withWriteFlag(async () => {
        await gitlab.removeChildItem(pid, child);
        return gitlab.fetchIssueDetail(pid, issue, { includeInternalNotes: true });
      });
    },

    updateIssueDescription: async (projectId, iid, description, updatedAt, userToken) => {
      const [pid, issue] = [positiveId(projectId, "The project id"), positiveId(iid, "The issue iid")];
      const source = boundedText(description, "The description", MAX_DESCRIPTION_LENGTH);
      const loadedAt = timestamp(updatedAt, "The updated_at timestamp");
      const gitlab = writeClient(userToken);
      return withWriteFlag(async () => {
        await gitlab.updateDescription(pid, issue, source, loadedAt);
        return gitlab.fetchIssueDetail(pid, issue, { includeInternalNotes: true });
      });
    },

    syncProject: async (projectId, userToken) => {
      const pid = positiveId(projectId, "The project id");
      const gitlab = client(userToken);
      if (!(await engine.isTracked(pid))) {
        throw new HostError(404, "Project is not tracked by Insights for GitLab.");
      }
      await mapped(() => gitlab.checkProjectAccess(pid));
      return { success: (await runCollector([pid])).success };
    },
  };
}
