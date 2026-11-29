import { afterEach, describe, expect, it } from "vitest";
import { assetUrl, setAssetBase } from "../assetUrl";

describe("assetUrl", () => {
  afterEach(() => setAssetBase(import.meta.env.BASE_URL));

  it("resolves against the build base by default", () => {
    expect(assetUrl("static/logo.svg")).toBe(`${import.meta.env.BASE_URL}static/logo.svg`);
  });

  it("resolves against the configured base, with or without a trailing slash", () => {
    setAssetBase("https://file+.vscode-resource.test/ext/dist/webview");
    expect(assetUrl("static/logo.svg")).toBe("https://file+.vscode-resource.test/ext/dist/webview/static/logo.svg");
    setAssetBase("https://res.test/webview/");
    expect(assetUrl("/static/logo.svg")).toBe("https://res.test/webview/static/logo.svg");
  });
});
