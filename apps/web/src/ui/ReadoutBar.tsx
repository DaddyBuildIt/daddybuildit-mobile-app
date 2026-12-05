import type { ReactNode } from "react";

export type ReadoutBarProps = {
  /** Names the bar for screen readers, such as "Your price". */
  label: string;
  /** The big answer, already formatted, such as "$615.20". */
  value: string;
  /** What the big answer is, such as "Price". */
  valueLabel: string;
  /** Smaller figures beside it, already formatted: cost, profit. */
  details?: { label: string; value: string }[];
  /** Buttons and a status line, below the figures. */
  children?: ReactNode;
};

/**
 * A bar that stays at the bottom of the screen, above the tab bar, while the
 * page scrolls, so one answer stays in sight while you change its inputs. At
 * the end of the page it settles into place, so it never hides the last
 * thing on the page. Put it last in the page.
 */
export function ReadoutBar({ label, value, valueLabel, details, children }: ReadoutBarProps) {
  return (
    <section className="bb-bar" aria-label={label}>
      <div className="bb-bar__figures" role="status">
        <span className="bb-bar__main">
          <span className="bb-bar__label">{valueLabel}</span>
          <span className="bb-bar__value">{value}</span>
        </span>
        {details?.map((d) => (
          <span className="bb-bar__detail" key={d.label}>
            <span className="bb-bar__label">{d.label}</span>
            <span className="bb-bar__small">{d.value}</span>
          </span>
        ))}
      </div>
      {children ? <div className="bb-bar__actions">{children}</div> : null}
    </section>
  );
}
