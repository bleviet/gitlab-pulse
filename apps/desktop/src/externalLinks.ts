/**
 * Opens http(s) links in the system browser. The WebView has no browser chrome:
 * `target="_blank"` does nothing on WebKitGTK, and a plain `href` would navigate
 * the app's only window away from the UI. Rust blocks both as well (`navigation.rs`);
 * this listener is what makes a click on a link actually open it.
 */

export interface ExternalLinkEnv {
  /** Opens `url` outside the app (the opener plugin). */
  open(url: string): Promise<void>;
  log(message: string): void;
}

/** The absolute http(s) URL `anchor` points at, unless it stays inside the document's own origin. */
function externalUrl(anchor: Element, doc: Document): string | null {
  const href = anchor.getAttribute("href");
  if (href === null) return null;
  let url: URL;
  try {
    url = new URL(href, doc.baseURI);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const here = doc.location;
  // `URL.origin` is "null" for `tauri:`, so compare scheme and host.
  if (url.protocol === here.protocol && url.host === here.host) return null;
  return url.href;
}

/**
 * Listens on `doc` in the bubble phase, so a handler that already dealt with the
 * click (the issue drawer) and called `preventDefault` wins. Handles primary
 * (`click`) and middle (`auxclick`) button presses. Returns the unsubscribe.
 */
export function installExternalLinks(doc: Document, env: ExternalLinkEnv): () => void {
  const onPress = (event: Event): void => {
    const { button, defaultPrevented, target } = event as MouseEvent;
    if (defaultPrevented || button !== (event.type === "auxclick" ? 1 : 0)) return;
    if (!(target instanceof Element)) return;
    const anchor = target.closest("a[href]");
    const url = anchor === null ? null : externalUrl(anchor, doc);
    if (url === null) return;
    event.preventDefault();
    env.open(url).catch((error: unknown) => {
      env.log(`Cannot open ${url}: ${error instanceof Error ? error.message : String(error)}`);
    });
  };
  doc.addEventListener("click", onPress);
  doc.addEventListener("auxclick", onPress);
  return () => {
    doc.removeEventListener("click", onPress);
    doc.removeEventListener("auxclick", onPress);
  };
}
