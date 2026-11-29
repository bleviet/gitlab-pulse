let base = import.meta.env.BASE_URL;

/**
 * Sets where bundled files (`static/`, `demo-data/`) are served from. A VS Code
 * webview serves them from a per-extension origin that `import.meta.env.BASE_URL`
 * (`./`) cannot name, so the extension host passes it to the page.
 */
export function setAssetBase(value: string): void {
  base = value.endsWith("/") ? value : `${value}/`;
}

/** URL of a bundled file, e.g. `assetUrl("static/logo.svg")`. */
export function assetUrl(path: string): string {
  return `${base}${path.replace(/^\//, "")}`;
}
