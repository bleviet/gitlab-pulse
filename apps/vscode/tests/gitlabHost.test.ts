import { describe, expect, it } from "vitest";

import { validateGitLab } from "../src/gitlabHost";
import type { GitLabFetch } from "../src/gitlabHost";

const USER = { name: "Ada", username: "ada", avatar_url: null, web_url: null };

function fetcher(scopes: () => Response): GitLabFetch {
  return async (url) => {
    if (url.endsWith("/api/v4/user")) return Response.json(USER);
    if (url.endsWith("/api/v4/personal_access_tokens/self")) return scopes();
    return new Response("", { status: 500 });
  };
}

describe("validateGitLab scopes", () => {
  it("returns the scopes GitLab reports for the token", async () => {
    const result = await validateGitLab(
      fetcher(() => Response.json({ scopes: ["read_api"] })),
      "https://gitlab.example.com/",
      "t",
    );
    expect(result).toEqual({ ...USER, scopes: ["read_api"] });
  });

  it("returns null scopes for 401, 403 and 404", async () => {
    for (const status of [401, 403, 404]) {
      const result = await validateGitLab(
        fetcher(() => Response.json({ message: "x" }, { status })),
        "https://gitlab.example.com",
        "t",
      );
      expect(result.scopes, String(status)).toBeNull();
    }
  });

  it("returns null scopes for a malformed body, without failing", async () => {
    for (const reply of [
      () => new Response("<html>"),
      () => Response.json({ scopes: "api" }),
      () => Response.json({ scopes: ["api", 3] }),
      () => Response.json({}),
      () => Response.json(null),
    ]) {
      const result = await validateGitLab(fetcher(reply), "https://gitlab.example.com", "t");
      expect(result).toEqual({ ...USER, scopes: null });
    }
  });

  it("still fails when /user fails", async () => {
    const rejected: GitLabFetch = async () => new Response("", { status: 401 });
    await expect(validateGitLab(rejected, "https://gitlab.example.com", "t")).rejects.toMatchObject({
      status: 401,
    });
  });
});
