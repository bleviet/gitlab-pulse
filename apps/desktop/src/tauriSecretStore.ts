/**
 * `SecretStore` over the Rust `secret_*` commands, which use the OS keychain
 * (Windows Credential Manager, macOS Keychain, Linux Secret Service) through
 * the `keyring` crate under the service name `insights-for-gitlab`. Rust accepts only
 * keys of the form `token.<profileId>` or `writeToken.<profileId>`.
 */

import type { SecretStore } from "@insights-for-gitlab/core";

import { call } from "./invoke";
import type { Invoke } from "./invoke";

export class TauriSecretStore implements SecretStore {
  constructor(private readonly invoke: Invoke) {}

  get(key: string): Promise<string | null> {
    return call(this.invoke, "secret_get", { key });
  }

  async set(key: string, value: string): Promise<void> {
    await call(this.invoke, "secret_set", { key, value });
  }

  async delete(key: string): Promise<void> {
    await call(this.invoke, "secret_delete", { key });
  }
}
