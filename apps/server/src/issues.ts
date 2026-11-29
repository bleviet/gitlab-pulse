/**
 * Live GitLab issue details and write actions for the issue drawer
 * (`app/dashboard/issues_api.py`). The user's token arrives per request in
 * `X-GitLab-Token` and is never logged or stored.
 */

import { Hono } from "hono";

import { ConfidentialIssueError, mapGitLabError, resolveImageMediaType } from "@gitlab-pulse/core";
import type { GitLabClient, PulseEngine } from "@gitlab-pulse/core";

import { HttpError, toHttpError } from "./errors.js";
import type { PipelineJobs } from "./pipeline.js";
import { fail, field, intParam, list, parseBody, str } from "./validation.js";

const TOKEN_HEADER = "X-GitLab-Token";
const SECRET_PATTERN = /^[0-9a-f]{32}$/;

export interface IssuesConfig {
  /** `GITLAB_TOKEN`; null when unset or empty. */
  gitlabToken: string | null;
  /** `GITLAB_DEFAULT_USER_TOKEN`, trimmed; null when unset or blank. */
  defaultUserToken: string | null;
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
  engine: PulseEngine,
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
    return c.json(await mapped(() => client.getCurrentUser()));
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
      throw new HttpError(415, "Only image uploads can be shown in GitLab Pulse.");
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

  routes.post("/projects/:projectId/sync", async (c) => {
    const projectId = intParam("project_id", c.req.param("projectId"));
    const client = writeClient(c.req.header(TOKEN_HEADER));
    if (!(await engine.isTracked(projectId))) {
      throw new HttpError(404, "Project is not tracked by GitLab Pulse.");
    }
    await mapped(() => client.checkProjectAccess(projectId));
    const job = await jobs.runCollector([projectId]);
    return c.json({ success: job.success });
  });

  return routes;
}
