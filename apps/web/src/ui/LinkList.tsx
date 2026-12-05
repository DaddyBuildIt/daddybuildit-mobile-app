import Link from "next/link";
import type { ReactNode } from "react";

export type LinkListItem = {
  id: string;
  href: string;
  /** The main line, such as a title. */
  label: string;
  /** A quieter line under it. */
  detail?: string;
  /** Something on the last line, such as a StatusChip and a price. */
  aside?: ReactNode;
};

export type LinkListProps = {
  items: LinkListItem[];
  /** Names the list for screen readers, such as "Quotes". */
  label: string;
};

/** A list where each whole row is one link to another page, so a title is easy to tap. */
export function LinkList({ items, label }: LinkListProps) {
  return (
    <ul className="bb-linklist" aria-label={label}>
      {items.map((item) => (
        <li key={item.id}>
          <Link className="bb-linklist__row" href={item.href}>
            <span className="bb-linklist__label">{item.label}</span>
            {item.detail ? <span className="bb-linklist__detail">{item.detail}</span> : null}
            {item.aside ? <span className="bb-linklist__aside">{item.aside}</span> : null}
          </Link>
        </li>
      ))}
    </ul>
  );
}
