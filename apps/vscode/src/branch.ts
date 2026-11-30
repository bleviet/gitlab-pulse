const MAX_SLUG_LENGTH = 50;

/** `126-showcase-images-mermaid-diagrams`: the issue number and a slug of its title. */
export function branchName(iid: number, title: string): string {
  const slug = title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  let cut = slug.slice(0, MAX_SLUG_LENGTH);
  if (slug.length > MAX_SLUG_LENGTH && slug[MAX_SLUG_LENGTH] !== "-") {
    const wordEnd = cut.lastIndexOf("-");
    if (wordEnd > 0) cut = cut.slice(0, wordEnd);
  }
  cut = cut.replace(/-+$/, "");
  return cut === "" ? String(iid) : `${iid}-${cut}`;
}
