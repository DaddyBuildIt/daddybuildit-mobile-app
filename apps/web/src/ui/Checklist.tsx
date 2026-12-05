import Link from "next/link";
import { cx } from "./cx";

export type ChecklistItem = {
  label: string;
  /** Where tapping the row goes. */
  href: string;
  done?: boolean;
  /** One short line under the label. */
  help?: string;
};

export type ChecklistProps = { items: ChecklistItem[] };

/** Steps to do, each a big tap target that goes to where it is done. Finished steps say "Done". */
export function Checklist({ items }: ChecklistProps) {
  return (
    <ul className="bb-checklist">
      {items.map((item) => (
        <li key={item.label}>
          <Link
            className={cx("bb-checklist__row", item.done && "bb-checklist__row--done")}
            href={item.href}
          >
            <span className="bb-checklist__mark" aria-hidden="true">
              {item.done ? "✓" : ""}
            </span>
            <span className="bb-checklist__text">
              <span className="bb-checklist__label">{item.label}</span>
              {item.help ? <span className="bb-checklist__help">{item.help}</span> : null}
            </span>
            {item.done ? <span className="bb-checklist__state">Done</span> : null}
          </Link>
        </li>
      ))}
    </ul>
  );
}
