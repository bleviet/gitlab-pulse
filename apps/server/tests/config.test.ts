import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { ConfigError, isLoopbackHost, loadConfig } from "../src/config.js";

const load = (env: Record<string, string>) => loadConfig(env as NodeJS.ProcessEnv);

describe("loadConfig", () => {
  it("enables startup seeding only for SEED_LOCAL_DATA=true", () => {
    expect(load({}).seedLocalData).toBe(false);
    expect(load({ SEED_LOCAL_DATA: "1" }).seedLocalData).toBe(false);
    expect(load({ SEED_LOCAL_DATA: "true" }).seedLocalData).toBe(true);
  });

  it("reads INSIGHTS_MCP_ALLOWED_ORIGINS as a trimmed list without trailing slashes", () => {
    expect(load({}).mcpAllowedOrigins).toEqual([]);
    expect(load({ INSIGHTS_MCP_ALLOWED_ORIGINS: " https://a.example/, ,https://b.example:8443 " }).mcpAllowedOrigins).toEqual([
      "https://a.example",
      "https://b.example:8443",
    ]);
  });

  it("applies the documented defaults", () => {
    const config = load({});
    expect(config).toMatchObject({
      gitlabUrl: "https://gitlab.com",
      gitlabToken: null,
      defaultUserToken: null,
      projectIds: [],
      adminPassword: "admin",
      host: "127.0.0.1",
      port: 8501,
      syncIntervalMinutes: null,
      fullSyncIntervalHours: 24,
    });
    expect(config.dbPath).toMatch(/data[\\/]insights\.db$/);
    expect(config.rulesDir).toMatch(/data[\\/]rules$/);
    expect(config.rulesTemplateDir).toMatch(/packages[\\/]core[\\/]templates[\\/]rules$/);
    expect(config.uiDist).toMatch(/packages[\\/]ui[\\/]dist$/);
  });

  it("reads every variable", () => {
    const config = load({
      GITLAB_URL: "https://git.example.com",
      GITLAB_TOKEN: "tok",
      GITLAB_DEFAULT_USER_TOKEN: "  pat  ",
      PROJECT_IDS: "1, 2,3",
      ADMIN_PASSWORD: "pw",
      HOST: "0.0.0.0",
      PORT: "9000",
      SYNC_INTERVAL_MINUTES: "5",
      FULL_SYNC_INTERVAL_HOURS: "12.5",
      DATA_DIR: "/srv/insights",
      INSIGHTS_RULES_TEMPLATE: "/srv/template",
      INSIGHTS_UI_DIST: "/srv/ui",
    });
    expect(config).toMatchObject({
      gitlabUrl: "https://git.example.com",
      gitlabToken: "tok",
      defaultUserToken: "pat",
      projectIds: [1, 2, 3],
      adminPassword: "pw",
      host: "0.0.0.0",
      port: 9000,
      syncIntervalMinutes: 5,
      fullSyncIntervalHours: 12.5,
      dataDir: resolve("/srv/insights"),
      dbPath: join(resolve("/srv/insights"), "insights.db"),
      rulesDir: join(resolve("/srv/insights"), "rules"),
      rulesTemplateDir: resolve("/srv/template"),
      uiDist: resolve("/srv/ui"),
    });
  });

  it("disables the scheduler for unset, empty, zero, and negative intervals", () => {
    for (const value of [undefined, "", "  ", "0", "-5"]) {
      const env: Record<string, string> = value === undefined ? {} : { SYNC_INTERVAL_MINUTES: value };
      expect(load(env).syncIntervalMinutes, String(value)).toBeNull();
    }
  });

  it("maps a non-positive full sync interval to null", () => {
    expect(load({ FULL_SYNC_INTERVAL_HOURS: "0" }).fullSyncIntervalHours).toBeNull();
    expect(load({ FULL_SYNC_INTERVAL_HOURS: "-1" }).fullSyncIntervalHours).toBeNull();
    expect(load({ FULL_SYNC_INTERVAL_HOURS: "" }).fullSyncIntervalHours).toBe(24);
  });

  it("fails with a clear message for non-numeric intervals", () => {
    expect(() => load({ SYNC_INTERVAL_MINUTES: "soon" })).toThrow(
      new ConfigError("SYNC_INTERVAL_MINUTES must be a number, got 'soon'."),
    );
    expect(() => load({ FULL_SYNC_INTERVAL_HOURS: "daily" })).toThrow(
      "FULL_SYNC_INTERVAL_HOURS must be a number, got 'daily'.",
    );
  });

  it("rejects bad PORT and PROJECT_IDS values", () => {
    expect(() => load({ PORT: "http" })).toThrow(ConfigError);
    expect(() => load({ PORT: "70000" })).toThrow(ConfigError);
    expect(() => load({ PROJECT_IDS: "1,abc" })).toThrow(ConfigError);
  });
});

describe("team deployment guard", () => {
  it("recognises loopback hosts", () => {
    for (const host of ["127.0.0.1", "127.1.2.3", "localhost", "::1", "[::1]"]) {
      expect(isLoopbackHost(host), host).toBe(true);
    }
    for (const host of ["0.0.0.0", "192.168.1.5", "::", "example.com"]) {
      expect(isLoopbackHost(host), host).toBe(false);
    }
  });

  it("refuses a non-loopback host with a missing or default password", () => {
    expect(() => load({ HOST: "0.0.0.0" })).toThrow(/default admin password/);
    expect(() => load({ HOST: "0.0.0.0", ADMIN_PASSWORD: "admin" })).toThrow(ConfigError);
    expect(() => load({ HOST: "0.0.0.0", ADMIN_PASSWORD: "" })).toThrow(ConfigError);
  });

  it("allows loopback with the default, and other hosts with a real password or the opt-out", () => {
    expect(() => load({ HOST: "127.0.0.1" })).not.toThrow();
    expect(() => load({ HOST: "0.0.0.0", ADMIN_PASSWORD: "real" })).not.toThrow();
    expect(() => load({ HOST: "0.0.0.0", INSIGHTS_ALLOW_DEFAULT_ADMIN_PASSWORD: "1" })).not.toThrow();
    expect(() => load({ HOST: "0.0.0.0", INSIGHTS_ALLOW_DEFAULT_ADMIN_PASSWORD: "true" })).toThrow(ConfigError);
  });
});
