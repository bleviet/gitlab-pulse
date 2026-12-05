/**
 * Live GitLab issue details and write actions for the issue drawer. The
 * user's token arrives per request in `X-GitLab-Token` and is never logged or
 * stored.
 */

import { Hono } from "hono";

import {
  ConfidentialIssueError,
  checks,
  mapGitLabError,
  resolveImageMediaType,
} from "@insights-for-gitlab/core";
import type { Expected, GitLabClient, InsightsEngine, ReactionTarget } from "@insights-for-gitlab/core";

import { HttpError, toHttpError } from "./errors.js";
import type { PipelineJobs } from "./pipeline.js";
import { fail, field, int, intParam, list, parseBody, str } from "./validation.js";
import type { Issue, Loc, Parser } from "./validation.js";

const TOKEN_HEADER = "X-GitLab-Token";
const SECRET_PATTERN = /^[0-9a-f]{32}$/;

export interface IssuesConfig {
  /** `GITLAB_TOKEN`; null when unset or empty. */
  gitlabToken: string | null;
  /** `GITLAB_DEFAULT_USER_TOKEN`, trimmed; null when unset or blank. */
  defaultUserToken: string | null;
}

const positiveInt: Parser<number> = (value, loc, issues) => {
  const parsed = int(value, loc, issues);
  if (parsed !== undefined && parsed <= 0) {
    issues.push({
      type: "greater_than",
      loc,
      msg: "Input should be greater than 0",
      input: value,
      ctx: { gt: 0 },
    });
    return undefined;
  }
  return parsed;
};

const assigneeIds: Parser<number[]> = (value, loc, issues) => {
  const ids = list(positiveInt)(value, loc, issues);
  if (ids === undefined) return undefined;
  if (ids.length > checks.MAX_ASSIGNEES || new Set(ids).size !== ids.length) {
    issues.push({
      type: "value_error",
      loc,
      msg: `Value error, Provide at most ${checks.MAX_ASSIGNEES} different assignees.`,
      input: value,
      ctx: { error: {} },
    });
    return undefined;
  }
  return ids;
};

function limitedStr(max: number): Parser<string> {
  return (value, loc, issues) => {
    const parsed = str(value, loc, issues);
    if (parsed !== undefined && parsed.length > max) {
      issues.push({
        type: "string_too_long",
        loc,
        msg: `String should have at most ${max} characters`,
        input: value,
        ctx: { max_length: max },
      });
      return undefined;
    }
    return parsed;
  };
}

/** A non-blank comment body, as for a new comment. */
const commentBody: Parser<string> = (value, loc, issues) => {
  const parsed = str(value, loc, issues);
  if (parsed !== undefined && parsed.trim() === "") {
    issues.push({
      type: "value_error",
      loc,
      msg: "Value error, Comment body must not be blank.",
      input: value,
      ctx: { error: {} },
    });
    return undefined;
  }
  return parsed;
};

/** A path or query value checked by `check`, which throws the host's 422 message; the same message as a `Value error`. */
function checkedParam(location: "path" | "query", name: string, raw: string, check: (value: string) => string): string {
  try {
    return check(raw);
  } catch (error) {
    const msg = error instanceof Error ? error.message : "Invalid value";
    return fail([{ type: "value_error", loc: [location, name], msg: `Value error, ${msg}`, input: raw, ctx: { error: {} } }]);
  }
}

/** An emoji name; the check of the host handlers decides, so every host shows the same message. */
const reactionName: Parser<string> = (value, loc, issues) => {
  const parsed = str(value, loc, issues);
  if (parsed === undefined) return undefined;
  try {
    return checks.reactionName(parsed, "The emoji name");
  } catch (error) {
    const msg = error instanceof Error ? error.message : "Invalid emoji name";
    issues.push({ type: "value_error", loc, msg: `Value error, ${msg}`, input: value, ctx: { error: {} } });
    return undefined;
  }
};

const timestamp: Parser<string> = (value, loc, issues) => {
  const parsed = str(value, loc, issues);
  if (parsed !== undefined && Number.isNaN(Date.parse(parsed))) {
    issues.push({ type: "datetime_parsing", loc, msg: "Input should be a valid datetime", input: value });
    return undefined;
  }
  return parsed;
};

const stateEvent: Parser<"close" | "reopen"> = (value, loc, issues) => {
  if (value === "close" || value === "reopen") return value;
  issues.push({
    type: "literal_error",
    loc,
    msg: "Input should be 'close' or 'reopen'",
    input: value,
    ctx: { expected: "'close' or 'reopen'" },
  });
  return undefined;
};

/** A real calendar date as `YYYY-MM-DD`, or null. */
const nullableDate: Parser<string | null> = (value, loc, issues) => {
  if (value === null) return null;
  const parsed = str(value, loc, issues);
  if (parsed === undefined) return undefined;
  try {
    return checks.optionalDate(parsed, "The due date");
  } catch {
    issues.push({ type: "date_parsing", loc, msg: "Input should be a valid date in the format YYYY-MM-DD", input: value });
    return undefined;
  }
};

const linkType: Parser<checks.LinkType> = (value, loc, issues) => {
  if (value === "relates_to" || value === "blocks" || value === "is_blocked_by") return value;
  issues.push({
    type: "literal_error",
    loc,
    msg: "Input should be 'relates_to', 'blocks' or 'is_blocked_by'",
    input: value,
    ctx: { expected: "'relates_to', 'blocks' or 'is_blocked_by'" },
  });
  return undefined;
};

/** A title with text in it, trimmed, of at most 255 characters; `label` starts the message. */
function titleParser(label: string): Parser<string> {
  return (value, loc, issues) => {
    const parsed = str(value, loc, issues);
    if (parsed === undefined) return undefined;
    try {
      return checks.issueTitle(parsed, label);
    } catch (error) {
      const msg = error instanceof Error ? error.message : "Invalid title";
      issues.push({ type: "value_error", loc, msg: `Value error, ${msg}`, input: value, ctx: { error: {} } });
      return undefined;
    }
  };
}

const issueTitle = titleParser("The title");
const expectedTitle = titleParser("The expected title");

const nullableWeight: Parser<number | null> = (value, loc, issues) => {
  if (value === null) return null;
  const parsed = int(value, loc, issues);
  if (parsed !== undefined && parsed < 0) {
    issues.push({
      type: "greater_than_equal",
      loc,
      msg: "Input should be greater than or equal to 0",
      input: value,
      ctx: { ge: 0 },
    });
    return undefined;
  }
  return parsed;
};

const nullablePositiveInt: Parser<number | null> = (value, loc, issues) =>
  value === null ? null : positiveInt(value, loc, issues);

/** The optional `expected_*` key: absent skips the conflict check; present is parsed like the new value. */
function expectedField<T>(
  o: Record<string, unknown>,
  key: string,
  loc: Loc,
  issues: Issue[],
  parser: Parser<T>,
): Expected<T> | undefined {
  if (o[key] === undefined) return undefined;
  const value = parser(o[key], [...loc, key], issues);
  return value === undefined ? undefined : { value };
}

/** A path parameter that must be a positive integer. */
function positiveIntParam(name: string, raw: string | undefined): number {
  const value = intParam(name, raw);
  if (value <= 0) {
    fail([
      {
        type: "greater_than",
        loc: ["path", name],
        msg: "Input should be greater than 0",
        input: raw ?? "",
        ctx: { gt: 0 },
      },
    ]);
  }
  return value;
}

/** The `query` of a picker search, at most `MAX_SEARCH_LENGTH` characters. */
function searchQuery(raw: string | undefined): string {
  const query = raw ?? "";
  if (query.length > checks.MAX_SEARCH_LENGTH) {
    fail([
      {
        type: "string_too_long",
        loc: ["query", "query"],
        msg: `String should have at most ${checks.MAX_SEARCH_LENGTH} characters`,
        input: query,
        ctx: { max_length: checks.MAX_SEARCH_LENGTH },
      },
    ]);
  }
  return query;
}

function httpError(error: unknown): unknown {
  return toHttpError(mapGitLabError(error));
}

async function mapped<T>(task: () => Promise<T>): Promise<T> {
  try {
    return await task();
  } catch (error) {
    throw httpError(error);
  }
}

export function createIssuesRoutes(
  engine: InsightsEngine,
  jobs: PipelineJobs,
  config: IssuesConfig,
): Hono {
  const routes = new Hono();

  const effectiveUserToken = (header: string | undefined): string | null =>
    (header ?? "").trim() || config.defaultUserToken;

  const writeClient = (header: string | undefined): GitLabClient => {
    const token = effectiveUserToken(header);
    if (token === null) {
      throw new HttpError(401, "A personal GitLab access token is required for this action.");
    }
    return engine.gitlabClient(token);
  };

  /** The client and whether a user token (header or default) is used. */
  const readClient = async (
    projectId: number,
    header: string | undefined,
  ): Promise<{ client: GitLabClient; isUserToken: boolean }> => {
    const token = effectiveUserToken(header);
    if (token !== null) return { client: engine.gitlabClient(token), isUserToken: true };
    if (config.gitlabToken === null) throw new HttpError(401, "No GitLab token available.");
    if (!(await engine.isTracked(projectId))) {
      throw new HttpError(401, "A personal GitLab access token is required for this project.");
    }
    return { client: engine.gitlabClient(), isUserToken: false };
  };

  const withWriteFlag = <T extends object>(detail: T): T & { server_write_enabled: boolean } => ({
    ...detail,
    server_write_enabled: config.defaultUserToken !== null,
  });

  routes.get("/user", async (c) => {
    const client = writeClient(c.req.header(TOKEN_HEADER));
    return c.json(
      await mapped(async () => {
        const [user, scopes] = await Promise.all([client.getCurrentUser(), client.tokenScopes()]);
        return { ...user, scopes };
      }),
    );
  });

  /**
   * The current user and the to-do list belong to one person, so they use only the token the
   * browser sends. The shared default user token and the server token are never used: with either,
   * every visitor would read the same account's data.
   */
  const ownClient = (header: string | undefined): GitLabClient => {
    const token = (header ?? "").trim();
    if (token === "") throw new HttpError(401, "A personal GitLab access token is required for this action.");
    return engine.gitlabClient(token);
  };

  routes.get("/me", async (c) => {
    const client = ownClient(c.req.header(TOKEN_HEADER));
    const user = await mapped(() => client.getCurrentUser());
    c.header("Cache-Control", "private, no-store");
    return c.json(user);
  });

  routes.get("/todos", async (c) => {
    const client = ownClient(c.req.header(TOKEN_HEADER));
    const todos = await mapped(() => client.fetchTodos());
    c.header("Cache-Control", "private, no-store");
    return c.json(todos);
  });

  routes.post("/todos/:id/done", async (c) => {
    const id = positiveIntParam("id", c.req.param("id"));
    const client = ownClient(c.req.header(TOKEN_HEADER));
    await mapped(() => client.markTodoDone(id));
    return c.json({ ok: true });
  });

  routes.get("/projects/:projectId/issues/:iid", async (c) => {
    const projectId = intParam("project_id", c.req.param("projectId"));
    const iid = intParam("iid", c.req.param("iid"));
    const { client, isUserToken } = await readClient(projectId, c.req.header(TOKEN_HEADER));
    try {
      const detail = await client.fetchIssueDetail(projectId, iid, {
        includeInternalNotes: isUserToken,
        allowConfidential: isUserToken,
      });
      return c.json(withWriteFlag(detail));
    } catch (error) {
      if (error instanceof ConfidentialIssueError) {
        throw new HttpError(403, "Connect your GitLab account to view this confidential issue.");
      }
      throw httpError(error);
    }
  });

  routes.get("/projects/:projectId/labels", async (c) => {
    const projectId = intParam("project_id", c.req.param("projectId"));
    const { client } = await readClient(projectId, c.req.header(TOKEN_HEADER));
    return c.json(await mapped(() => client.listProjectLabels(projectId)));
  });

  routes.get("/projects/:projectId/templates/issues", async (c) => {
    const projectId = intParam("project_id", c.req.param("projectId"));
    const { client } = await readClient(projectId, c.req.header(TOKEN_HEADER));
    return c.json(await mapped(() => client.listIssueTemplates(projectId)));
  });

  routes.get("/projects/:projectId/templates/issues/:key", async (c) => {
    const projectId = intParam("project_id", c.req.param("projectId"));
    const key = checkedParam("path", "key", c.req.param("key"), (value) => checks.templateKey(value, "The template key"));
    const { client } = await readClient(projectId, c.req.header(TOKEN_HEADER));
    return c.json({ content: await mapped(() => client.getIssueTemplate(projectId, key)) });
  });

  routes.post("/projects/:projectId/issues", async (c) => {
    const projectId = intParam("project_id", c.req.param("projectId"));
    const payload = await parseBody(c, (o, loc, issues) => {
      const title = field(o, "title", loc, issues, issueTitle);
      const description = field(o, "description", loc, issues, limitedStr(checks.MAX_DESCRIPTION_LENGTH), () => "");
      const labels = field(o, "labels", loc, issues, list(str), () => []);
      const assignee_ids = field(o, "assignee_ids", loc, issues, assigneeIds, () => []);
      const milestone_id = field(o, "milestone_id", loc, issues, nullablePositiveInt, () => null);
      const due_date = field(o, "due_date", loc, issues, nullableDate, () => null);
      const weight = field(o, "weight", loc, issues, nullableWeight, () => null);
      return title === undefined ||
        description === undefined ||
        labels === undefined ||
        assignee_ids === undefined ||
        milestone_id === undefined ||
        due_date === undefined ||
        weight === undefined
        ? undefined
        : { title, description, labels, assignee_ids, milestone_id, due_date, weight };
    });
    const client = writeClient(c.req.header(TOKEN_HEADER));
    return c.json(await mapped(() => client.createIssue(projectId, payload)));
  });

  routes.get("/projects/:projectId/uploads/:secret/:filename", async (c) => {
    const projectId = intParam("project_id", c.req.param("projectId"));
    const secret = c.req.param("secret");
    if (!SECRET_PATTERN.test(secret)) {
      fail([
        {
          type: "string_pattern_mismatch",
          loc: ["path", "secret"],
          msg: `String should match pattern '${SECRET_PATTERN.source}'`,
          input: secret,
          ctx: { pattern: SECRET_PATTERN.source },
        },
      ]);
    }
    const filename = c.req.param("filename");
    if (filename === "." || filename === "..") throw new HttpError(422, "Invalid upload filename.");
    const { client } = await readClient(projectId, c.req.header(TOKEN_HEADER));
    const { content, contentType } = await mapped(() =>
      client.downloadUpload(projectId, secret, filename),
    );
    const mediaType = resolveImageMediaType(content, contentType, filename);
    if (mediaType === null) {
      throw new HttpError(415, "Only image uploads can be shown in Insights for GitLab.");
    }
    const headers: Record<string, string> = {
      "Content-Type": mediaType,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox; default-src 'none'",
      "Cache-Control": "private, max-age=300",
    };
    if (mediaType === "image/svg+xml") headers["Content-Disposition"] = "attachment";
    return new Response(content as Uint8Array<ArrayBuffer>, { status: 200, headers });
  });

  routes.post("/projects/:projectId/issues/:iid/notes", async (c) => {
    const projectId = intParam("project_id", c.req.param("projectId"));
    const iid = intParam("iid", c.req.param("iid"));
    const payload = await parseBody(c, (o, loc, issues) => {
      const body = field(o, "body", loc, issues, str);
      if (body !== undefined && body.trim() === "") {
        issues.push({
          type: "value_error",
          loc: [...loc, "body"],
          msg: "Value error, Comment body must not be blank.",
          input: body,
          ctx: { error: {} },
        });
        return undefined;
      }
      return body === undefined ? undefined : { body };
    });
    const client = writeClient(c.req.header(TOKEN_HEADER));
    return c.json(
      await mapped(async () => {
        await client.addNote(projectId, iid, payload.body);
        return withWriteFlag(
          await client.fetchIssueDetail(projectId, iid, { includeInternalNotes: true }),
        );
      }),
    );
  });

  routes.put("/projects/:projectId/issues/:iid/labels", async (c) => {
    const projectId = intParam("project_id", c.req.param("projectId"));
    const iid = intParam("iid", c.req.param("iid"));
    const payload = await parseBody(c, (o, loc, issues) => {
      const add = field(o, "add", loc, issues, list(str), () => []);
      const remove = field(o, "remove", loc, issues, list(str), () => []);
      if (add === undefined || remove === undefined) return undefined;
      if (add.length === 0 && remove.length === 0) {
        issues.push({
          type: "value_error",
          loc,
          msg: "Value error, Provide at least one label to add or remove.",
          input: o,
          ctx: { error: {} },
        });
        return undefined;
      }
      return { add, remove };
    });
    const client = writeClient(c.req.header(TOKEN_HEADER));
    return c.json(
      await mapped(async () => {
        await client.updateLabels(projectId, iid, payload.add, payload.remove);
        return withWriteFlag(
          await client.fetchIssueDetail(projectId, iid, { includeInternalNotes: true }),
        );
      }),
    );
  });

  /** The detail with the write flag, read again after a write so the response shows what GitLab kept. */
  const refreshed = async (client: GitLabClient, projectId: number, iid: number) =>
    withWriteFlag(await client.fetchIssueDetail(projectId, iid, { includeInternalNotes: true }));

  routes.get("/projects/:projectId/issues/:iid/edit", async (c) => {
    const projectId = intParam("project_id", c.req.param("projectId"));
    const iid = intParam("iid", c.req.param("iid"));
    const client = writeClient(c.req.header(TOKEN_HEADER));
    return c.json(await mapped(() => client.getIssueEditState(projectId, iid)));
  });

  routes.get("/projects/:projectId/issues/:iid/notes", async (c) => {
    const projectId = intParam("project_id", c.req.param("projectId"));
    const iid = intParam("iid", c.req.param("iid"));
    const before = checkedParam("query", "before", c.req.query("before") ?? "", (value) =>
      checks.notesCursor(value, "The cursor"),
    );
    const { client, isUserToken } = await readClient(projectId, c.req.header(TOKEN_HEADER));
    try {
      return c.json(
        await client.fetchIssueNotesBefore(projectId, iid, before, {
          includeInternalNotes: isUserToken,
          allowConfidential: isUserToken,
        }),
      );
    } catch (error) {
      if (error instanceof ConfidentialIssueError) {
        throw new HttpError(403, "Connect your GitLab account to view this confidential issue.");
      }
      throw httpError(error);
    }
  });

  routes.post("/projects/:projectId/issues/:iid/discussions/:discussionId/notes", async (c) => {
    const projectId = intParam("project_id", c.req.param("projectId"));
    const iid = intParam("iid", c.req.param("iid"));
    const discussion = checkedParam("path", "discussion_id", c.req.param("discussionId"), (value) =>
      checks.discussionId(value, "The discussion id"),
    );
    const payload = await parseBody(c, (o, loc, issues) => {
      const body = field(o, "body", loc, issues, commentBody);
      return body === undefined ? undefined : { body };
    });
    const client = writeClient(c.req.header(TOKEN_HEADER));
    return c.json(
      await mapped(async () => {
        await client.replyToNote(projectId, iid, discussion, payload.body);
        return refreshed(client, projectId, iid);
      }),
    );
  });

  routes.put("/projects/:projectId/issues/:iid/notes/:noteId", async (c) => {
    const projectId = intParam("project_id", c.req.param("projectId"));
    const iid = intParam("iid", c.req.param("iid"));
    const noteId = positiveIntParam("note_id", c.req.param("noteId"));
    const payload = await parseBody(c, (o, loc, issues) => {
      const body = field(o, "body", loc, issues, commentBody);
      return body === undefined ? undefined : { body };
    });
    const client = writeClient(c.req.header(TOKEN_HEADER));
    return c.json(
      await mapped(async () => {
        await client.updateNote(projectId, iid, noteId, payload.body);
        return refreshed(client, projectId, iid);
      }),
    );
  });

  routes.delete("/projects/:projectId/issues/:iid/notes/:noteId", async (c) => {
    const projectId = intParam("project_id", c.req.param("projectId"));
    const iid = intParam("iid", c.req.param("iid"));
    const noteId = positiveIntParam("note_id", c.req.param("noteId"));
    const client = writeClient(c.req.header(TOKEN_HEADER));
    return c.json(
      await mapped(async () => {
        await client.deleteNote(projectId, iid, noteId);
        return refreshed(client, projectId, iid);
      }),
    );
  });

  routes.post("/projects/:projectId/issues/:iid/reactions", async (c) => {
    const projectId = intParam("project_id", c.req.param("projectId"));
    const iid = intParam("iid", c.req.param("iid"));
    const payload = await parseBody(c, (o, loc, issues) => {
      const name = field(o, "name", loc, issues, reactionName);
      const noteId = field(o, "note_id", loc, issues, positiveInt, () => undefined);
      if (name === undefined) return undefined;
      const target: ReactionTarget = noteId === undefined ? { kind: "issue" } : { kind: "note", note_id: noteId };
      return { name, target };
    });
    const client = writeClient(c.req.header(TOKEN_HEADER));
    return c.json(
      await mapped(async () => {
        await client.toggleReaction(projectId, iid, payload.target, payload.name);
        return refreshed(client, projectId, iid);
      }),
    );
  });

  routes.get("/projects/:projectId/members", async (c) => {
    const projectId = intParam("project_id", c.req.param("projectId"));
    const query = searchQuery(c.req.query("query"));
    const client = writeClient(c.req.header(TOKEN_HEADER));
    return c.json(await mapped(() => client.listProjectMembers(projectId, query)));
  });

  routes.get("/projects/:projectId/merge-requests", async (c) => {
    const projectId = intParam("project_id", c.req.param("projectId"));
    const query = searchQuery(c.req.query("query"));
    const client = writeClient(c.req.header(TOKEN_HEADER));
    return c.json(await mapped(() => client.searchMergeRequests(projectId, query)));
  });

  routes.get("/projects/:projectId/epics", async (c) => {
    const projectId = intParam("project_id", c.req.param("projectId"));
    const query = searchQuery(c.req.query("query"));
    const client = writeClient(c.req.header(TOKEN_HEADER));
    return c.json(await mapped(() => client.searchGroupEpics(projectId, query)));
  });

  routes.get("/projects/:projectId/milestones", async (c) => {
    const projectId = intParam("project_id", c.req.param("projectId"));
    const client = writeClient(c.req.header(TOKEN_HEADER));
    return c.json(await mapped(() => client.listIssueMilestones(projectId)));
  });

  routes.post("/projects/:projectId/markdown", async (c) => {
    const projectId = intParam("project_id", c.req.param("projectId"));
    const payload = await parseBody(c, (o, loc, issues) => {
      const text = field(o, "text", loc, issues, limitedStr(checks.MAX_DESCRIPTION_LENGTH));
      return text === undefined ? undefined : { text };
    });
    const client = writeClient(c.req.header(TOKEN_HEADER));
    return c.json({ html: await mapped(() => client.renderMarkdown(projectId, payload.text)) });
  });

  routes.put("/projects/:projectId/issues/:iid/assignees", async (c) => {
    const projectId = intParam("project_id", c.req.param("projectId"));
    const iid = intParam("iid", c.req.param("iid"));
    const payload = await parseBody(c, (o, loc, issues) => {
      const ids = field(o, "assignee_ids", loc, issues, assigneeIds);
      const expected = expectedField(o, "expected_assignee_ids", loc, issues, assigneeIds);
      return ids === undefined ? undefined : { ids, expected };
    });
    const client = writeClient(c.req.header(TOKEN_HEADER));
    return c.json(
      await mapped(async () => {
        await client.updateAssignees(projectId, iid, payload.ids, payload.expected);
        return refreshed(client, projectId, iid);
      }),
    );
  });

  routes.put("/projects/:projectId/issues/:iid/milestone", async (c) => {
    const projectId = intParam("project_id", c.req.param("projectId"));
    const iid = intParam("iid", c.req.param("iid"));
    const payload = await parseBody(c, (o, loc, issues) => {
      const id = field(o, "milestone_id", loc, issues, nullablePositiveInt);
      const expected = expectedField(o, "expected_milestone_id", loc, issues, nullablePositiveInt);
      return id === undefined ? undefined : { id, expected };
    });
    const client = writeClient(c.req.header(TOKEN_HEADER));
    return c.json(
      await mapped(async () => {
        await client.updateMilestone(projectId, iid, payload.id, payload.expected);
        return refreshed(client, projectId, iid);
      }),
    );
  });

  routes.put("/projects/:projectId/issues/:iid/state", async (c) => {
    const projectId = intParam("project_id", c.req.param("projectId"));
    const iid = intParam("iid", c.req.param("iid"));
    const payload = await parseBody(c, (o, loc, issues) => {
      const event = field(o, "state_event", loc, issues, stateEvent);
      return event === undefined ? undefined : { event };
    });
    const client = writeClient(c.req.header(TOKEN_HEADER));
    return c.json(
      await mapped(async () => {
        await client.updateState(projectId, iid, payload.event);
        return refreshed(client, projectId, iid);
      }),
    );
  });

  routes.put("/projects/:projectId/issues/:iid/due-date", async (c) => {
    const projectId = intParam("project_id", c.req.param("projectId"));
    const iid = intParam("iid", c.req.param("iid"));
    const payload = await parseBody(c, (o, loc, issues) => {
      const dueDate = field(o, "due_date", loc, issues, nullableDate);
      const expected = expectedField(o, "expected_due_date", loc, issues, nullableDate);
      return dueDate === undefined ? undefined : { dueDate, expected };
    });
    const client = writeClient(c.req.header(TOKEN_HEADER));
    return c.json(
      await mapped(async () => {
        await client.updateDueDate(projectId, iid, payload.dueDate, payload.expected);
        return refreshed(client, projectId, iid);
      }),
    );
  });

  routes.put("/projects/:projectId/issues/:iid/title", async (c) => {
    const projectId = intParam("project_id", c.req.param("projectId"));
    const iid = intParam("iid", c.req.param("iid"));
    const payload = await parseBody(c, (o, loc, issues) => {
      const title = field(o, "title", loc, issues, issueTitle);
      const expected = expectedField(o, "expected_title", loc, issues, expectedTitle);
      return title === undefined ? undefined : { title, expected };
    });
    const client = writeClient(c.req.header(TOKEN_HEADER));
    return c.json(
      await mapped(async () => {
        await client.updateTitle(projectId, iid, payload.title, payload.expected);
        return refreshed(client, projectId, iid);
      }),
    );
  });

  routes.put("/projects/:projectId/issues/:iid/weight", async (c) => {
    const projectId = intParam("project_id", c.req.param("projectId"));
    const iid = intParam("iid", c.req.param("iid"));
    const payload = await parseBody(c, (o, loc, issues) => {
      const weight = field(o, "weight", loc, issues, nullableWeight);
      const expected = expectedField(o, "expected_weight", loc, issues, nullableWeight);
      return weight === undefined ? undefined : { weight, expected };
    });
    const client = writeClient(c.req.header(TOKEN_HEADER));
    return c.json(
      await mapped(async () => {
        await client.updateWeight(projectId, iid, payload.weight, payload.expected);
        return refreshed(client, projectId, iid);
      }),
    );
  });

  routes.post("/projects/:projectId/issues/:iid/links", async (c) => {
    const projectId = intParam("project_id", c.req.param("projectId"));
    const iid = intParam("iid", c.req.param("iid"));
    const payload = await parseBody(c, (o, loc, issues) => {
      const targetProjectId = field(o, "target_project_id", loc, issues, positiveInt);
      const targetIid = field(o, "target_issue_iid", loc, issues, positiveInt);
      const type = field(o, "link_type", loc, issues, linkType);
      return targetProjectId === undefined || targetIid === undefined || type === undefined
        ? undefined
        : { targetProjectId, targetIid, type };
    });
    const client = writeClient(c.req.header(TOKEN_HEADER));
    return c.json(
      await mapped(async () => {
        await client.addIssueLink(projectId, iid, payload.targetProjectId, payload.targetIid, payload.type);
        return refreshed(client, projectId, iid);
      }),
    );
  });

  routes.delete("/projects/:projectId/issues/:iid/links/:linkId", async (c) => {
    const projectId = intParam("project_id", c.req.param("projectId"));
    const iid = intParam("iid", c.req.param("iid"));
    const linkId = positiveIntParam("link_id", c.req.param("linkId"));
    const client = writeClient(c.req.header(TOKEN_HEADER));
    return c.json(
      await mapped(async () => {
        await client.removeIssueLink(projectId, iid, linkId);
        return refreshed(client, projectId, iid);
      }),
    );
  });

  routes.post("/projects/:projectId/issues/:iid/children", async (c) => {
    const projectId = intParam("project_id", c.req.param("projectId"));
    const iid = intParam("iid", c.req.param("iid"));
    const payload = await parseBody(c, (o, loc, issues) => {
      const childIid = field(o, "child_iid", loc, issues, positiveInt);
      return childIid === undefined ? undefined : { childIid };
    });
    const client = writeClient(c.req.header(TOKEN_HEADER));
    return c.json(
      await mapped(async () => {
        await client.addChildItem(projectId, iid, payload.childIid);
        return refreshed(client, projectId, iid);
      }),
    );
  });

  routes.post("/projects/:projectId/issues/:iid/children/new", async (c) => {
    const projectId = intParam("project_id", c.req.param("projectId"));
    const iid = intParam("iid", c.req.param("iid"));
    const payload = await parseBody(c, (o, loc, issues) => {
      const title = field(o, "title", loc, issues, issueTitle);
      return title === undefined ? undefined : { title };
    });
    const client = writeClient(c.req.header(TOKEN_HEADER));
    return c.json(
      await mapped(async () => {
        await client.createChildTask(projectId, iid, payload.title);
        return refreshed(client, projectId, iid);
      }),
    );
  });

  routes.delete("/projects/:projectId/issues/:iid/children/:childIid", async (c) => {
    const projectId = intParam("project_id", c.req.param("projectId"));
    const iid = intParam("iid", c.req.param("iid"));
    const childIid = positiveIntParam("child_iid", c.req.param("childIid"));
    const client = writeClient(c.req.header(TOKEN_HEADER));
    return c.json(
      await mapped(async () => {
        await client.removeChildItem(projectId, childIid);
        return refreshed(client, projectId, iid);
      }),
    );
  });

  routes.put("/projects/:projectId/issues/:iid/description", async (c) => {
    const projectId = intParam("project_id", c.req.param("projectId"));
    const iid = intParam("iid", c.req.param("iid"));
    const payload = await parseBody(c, (o, loc, issues) => {
      const description = field(o, "description", loc, issues, limitedStr(checks.MAX_DESCRIPTION_LENGTH));
      const updatedAt = field(o, "updated_at", loc, issues, timestamp);
      return description === undefined || updatedAt === undefined ? undefined : { description, updatedAt };
    });
    const client = writeClient(c.req.header(TOKEN_HEADER));
    return c.json(
      await mapped(async () => {
        await client.updateDescription(projectId, iid, payload.description, payload.updatedAt);
        return refreshed(client, projectId, iid);
      }),
    );
  });

  routes.post("/projects/:projectId/sync", async (c) => {
    const projectId = intParam("project_id", c.req.param("projectId"));
    const client = writeClient(c.req.header(TOKEN_HEADER));
    if (!(await engine.isTracked(projectId))) {
      throw new HttpError(404, "Project is not tracked by Insights for GitLab.");
    }
    await mapped(() => client.checkProjectAccess(projectId));
    const job = await jobs.runCollector([projectId]);
    return c.json({ success: job.success });
  });

  return routes;
}
