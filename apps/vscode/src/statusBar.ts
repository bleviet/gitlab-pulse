import * as vscode from "vscode";

import { formatStatus } from "./statusText";
import type { StatusState } from "./statusText";

const REFRESH_MS = 30_000;

/** The `Insights · 4m ago` item; its age text is re-rendered every 30 seconds. */
export class StatusBarController implements vscode.Disposable {
  private readonly item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 0);
  private readonly timer: ReturnType<typeof setInterval>;
  private state: StatusState = { kind: "none" };

  constructor(command: string) {
    this.item.command = command;
    this.timer = setInterval(() => this.render(), REFRESH_MS);
    this.render();
    this.item.show();
  }

  get text(): string {
    return this.item.text;
  }

  set(state: StatusState): void {
    this.state = state;
    this.render();
  }

  dispose(): void {
    clearInterval(this.timer);
    this.item.dispose();
  }

  private render(): void {
    const label = formatStatus(this.state, Date.now());
    this.item.text = label.text;
    this.item.tooltip = label.tooltip;
  }
}
