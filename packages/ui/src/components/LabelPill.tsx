import type { CSSProperties } from "react";
import { splitScopedLabel } from "../lib/scopedLabels";

interface LabelPillProps {
  name: string;
  /** GitLab's label colour; a label without one (unknown to GitLab) gets the neutral surface. */
  color?: string | null;
  textColor?: string | null;
}

/**
 * A label as GitLab shows it. An ordinary label is one pill on its colour. A
 * scoped label (`type::bug`) is two parts: the scope on the label colour, the
 * value on a neutral surface framed by the label colour.
 */
export function LabelPill({ name, color, textColor }: LabelPillProps) {
  const scoped = splitScopedLabel(name);
  const style = {
    ...(color ? { "--label-color": color } : {}),
    ...(textColor ? { "--label-text": textColor } : {}),
  } as CSSProperties;

  if (scoped === null) {
    return (
      <span className="label-pill" style={style}>
        {name}
      </span>
    );
  }
  return (
    <span className="label-pill label-pill-scoped" style={style}>
      <span className="label-pill-scope" aria-hidden="true">
        {scoped.scope}
      </span>
      <span className="label-pill-value" aria-hidden="true">
        {scoped.value}
      </span>
      <span className="settings-visually-hidden">{`${scoped.scope}: ${scoped.value}`}</span>
    </span>
  );
}
