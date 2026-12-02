/** Turns the built SPA's `index.html` into the page a VS Code webview loads. */

export interface HtmlInput {
  /** The contents of `packages/ui/dist-vscode/index.html`. */
  template: string;
  nonce: string;
  /** `webview.cspSource`. */
  cspSource: string;
  /** Maps a path inside the SPA bundle (`assets/index.js`) to a webview resource URL. */
  toUri: (path: string) => string;
  /** Query the SPA starts with (`?issue=42`), or null. */
  search: string | null;
}

function escapeAttribute(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

/**
 * `style-src 'unsafe-inline'` is needed because the UI sets `style` attributes
 * (chart geometry, label colors); scripts stay nonce-only. `script-src` also
 * allows the extension's own files because the SPA loads its code-split chunks
 * with `import()`, which a nonce does not cover.
 */
export function contentSecurityPolicy(cspSource: string, nonce: string): string {
  return [
    "default-src 'none'",
    `img-src ${cspSource} https: data: blob:`,
    `font-src ${cspSource}`,
    `style-src ${cspSource} 'unsafe-inline'`,
    `script-src 'nonce-${nonce}' ${cspSource}`,
  ].join("; ");
}

export function buildHtml({ template, nonce, cspSource, toUri, search }: HtmlInput): string {
  const csp = contentSecurityPolicy(cspSource, nonce);
  const withUris = template.replace(
    /\b(src|href)="(?!(?:[a-z][a-z0-9+.-]*:|\/\/|#))([^"]*)"/gi,
    (_match, attribute: string, value: string) => {
      const [path = "", query] = value.split("?", 2);
      const target = toUri(path.replace(/^\.?\//, ""));
      return `${attribute}="${target}${query === undefined ? "" : `?${query}`}"`;
    },
  );
  const bodyAttributes = [
    `data-insights-asset-base="${escapeAttribute(toUri(""))}"`,
    ...(search === null ? [] : [`data-insights-search="${escapeAttribute(search)}"`]),
  ]
    .map((attribute) => ` ${attribute}`)
    .join("");
  return withUris
    .replace(/<head>/i, `<head>\n    <meta http-equiv="Content-Security-Policy" content="${csp}" />`)
    .replace(/<script\b/gi, `<script nonce="${nonce}"`)
    // Marks the VS Code host for CSS that follows the editor font size (global.css).
    .replace(/<html\b/i, `<html data-insights-host="vscode"`)
    .replace(/<body>/i, `<body${bodyAttributes}>`);
}
