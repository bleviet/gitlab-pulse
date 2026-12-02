/** The number key of a chart panel, shown in its title like lazygit's "[1]". Decorative: the cheat sheet lists the keys. */
export function PanelBadge({ number }: { number: number | undefined }) {
  if (number === undefined) return null;
  return (
    <span className="panel-badge" aria-hidden="true">
      [{number}]
    </span>
  );
}
