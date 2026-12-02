/**
 * `RuleFileStore`s over the Rust `rules_*` and `template_*` commands
 * (`src-tauri/src/rules.rs`). Rust confines every name to
 * `<app data>/profiles/<profileId>/rules` (or to the bundled template
 * directory), writes atomically, and keeps `.history/` snapshots in the same
 * directory; this class only forwards.
 */

import type { RuleFileStore } from "@insights-for-gitlab/core";

import { call } from "./invoke";
import type { Invoke } from "./invoke";

export class TauriRuleFileStore implements RuleFileStore {
  /**
   * @param dataDir App data directory, used only to show paths to the user.
   */
  constructor(
    private readonly invoke: Invoke,
    private readonly profileId: string,
    private readonly dataDir: string = "",
  ) {}

  read(name: string): Promise<string | null> {
    return call(this.invoke, "rules_read", { profileId: this.profileId, name });
  }

  async write(name: string, content: string): Promise<void> {
    await call(this.invoke, "rules_write", { profileId: this.profileId, name, content });
  }

  list(): Promise<string[]> {
    return call(this.invoke, "rules_list", { profileId: this.profileId });
  }

  async delete(name: string): Promise<void> {
    await call(this.invoke, "rules_delete", { profileId: this.profileId, name });
  }

  history(name: string): Promise<string[]> {
    return call(this.invoke, "rules_history", { profileId: this.profileId, name });
  }

  displayPath(name: string): string {
    return `${this.dataDir.replace(/[\\/]+$/, "")}/profiles/${this.profileId}/rules/${name}`;
  }
}

/** The shipped template rules (a bundled resource), read-only. */
export class TauriTemplateRuleFileStore implements RuleFileStore {
  constructor(private readonly invoke: Invoke) {}

  read(name: string): Promise<string | null> {
    return call(this.invoke, "template_read", { name });
  }

  async write(): Promise<void> {
    throw new Error("The template rules are read-only.");
  }

  list(): Promise<string[]> {
    return call(this.invoke, "template_list");
  }

  async delete(): Promise<void> {
    throw new Error("The template rules are read-only.");
  }

  async history(): Promise<string[]> {
    return [];
  }
}
