// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { installExternalLinks } from "../src/externalLinks";

let opened: string[];
let logs: string[];
let stop: () => void;
let openResult: Promise<void>;
/** `defaultPrevented` as seen after the listener under test, before the window cancels jsdom's navigation. */
let preventedAfter: boolean[];
let detach: AbortController;

function mount(html: string): HTMLElement {
  document.body.innerHTML = html;
  return document.body.firstElementChild as HTMLElement;
}

function press(target: Element, type: "click" | "auxclick" = "click", init: MouseEventInit = {}): void {
  target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, ...init }));
}

beforeEach(() => {
  opened = [];
  logs = [];
  openResult = Promise.resolve();
  preventedAfter = [];
  detach = new AbortController();
  const { signal } = detach;
  stop = installExternalLinks(document, {
    open: (url) => {
      opened.push(url);
      return openResult;
    },
    log: (message) => logs.push(message),
  });
  for (const type of ["click", "auxclick"]) {
    document.addEventListener(type, (event) => preventedAfter.push(event.defaultPrevented), { signal });
    // jsdom would try to navigate for a link nobody prevented.
    window.addEventListener(type, (event) => event.preventDefault(), { signal });
  }
});

afterEach(() => {
  stop();
  detach.abort();
  document.body.innerHTML = "";
});

describe("installExternalLinks", () => {
  it("opens an external http(s) link with the opener and cancels the WebView's own handling", () => {
    const link = mount('<a href="https://gitlab.example.com/acme/web/-/issues/1" target="_blank">Open</a>');
    press(link);
    expect(opened).toEqual(["https://gitlab.example.com/acme/web/-/issues/1"]);
    expect(preventedAfter).toEqual([true]);
    press(mount('<a href="http://gitlab.internal:8080/x">x</a>'));
    expect(opened.at(-1)).toBe("http://gitlab.internal:8080/x");
  });

  it("finds the link from a nested element and from an SVG anchor", () => {
    const inner = mount('<a href="https://example.com/a"><span><b>text</b></span></a>').querySelector("b")!;
    press(inner);
    const svg = mount('<svg><a href="https://example.com/svg"><rect width="4" height="4"/></a></svg>');
    press(svg.querySelector("rect")!);
    expect(opened).toEqual(["https://example.com/a", "https://example.com/svg"]);
  });

  it("opens on a middle click (auxclick) but not on a right click or a secondary auxclick", () => {
    const link = mount('<a href="https://example.com/m">m</a>');
    press(link, "auxclick", { button: 1 });
    expect(opened).toEqual(["https://example.com/m"]);
    press(link, "auxclick", { button: 2 });
    press(link, "click", { button: 2 });
    expect(opened).toHaveLength(1);
  });

  it("does nothing when an in-app handler already prevented the click", () => {
    const link = mount('<a href="https://example.com/handled">in-app</a>');
    link.addEventListener("click", (event) => event.preventDefault());
    press(link);
    expect(opened).toEqual([]);
  });

  it("does nothing for a click on a link that an ancestor handler prevented", () => {
    const wrapper = mount('<div><a href="https://example.com/handled">in-app</a></div>');
    wrapper.addEventListener("click", (event) => event.preventDefault());
    press(wrapper.querySelector("a")!);
    expect(opened).toEqual([]);
  });

  it("ignores relative, hash, and same-origin links", () => {
    for (const href of ["/issues/3", "issues/3", "#section", "?issue=4", location.origin + "/same"]) {
      press(mount(`<a href="${href}">x</a>`));
    }
    expect(opened).toEqual([]);
  });

  it("never opens other schemes", () => {
    for (const href of [
      "javascript:alert(1)",
      "file:///etc/passwd",
      "tauri://localhost/x",
      "mailto:a@example.com",
      "data:text/html,<b>x</b>",
      "blob:https://example.com/uuid",
      "ftp://example.com/x",
      "HTTPS-evil://example.com",
    ]) {
      press(mount(`<a href="${href}">x</a>`));
    }
    expect(opened).toEqual([]);
    expect(preventedAfter).toEqual(Array(8).fill(false));
  });

  it("ignores clicks that are not on a link or on an anchor without href", () => {
    press(mount("<button>b</button>"));
    press(mount("<a>no href</a>"));
    expect(opened).toEqual([]);
  });

  it("logs when the opener fails and does not throw", async () => {
    openResult = Promise.reject(new Error("no handler"));
    press(mount('<a href="https://example.com/x">x</a>'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(logs).toEqual(["Cannot open https://example.com/x: no handler"]);
  });

  it("stops listening after the returned function is called", () => {
    stop();
    press(mount('<a href="https://example.com/x">x</a>'));
    expect(opened).toEqual([]);
  });
});
