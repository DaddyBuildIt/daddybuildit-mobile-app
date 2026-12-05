export type PickItem = {
  id: string;
  /** The main line, such as a name. */
  label: string;
  /** A quieter line under it, such as an email address. */
  detail?: string;
};

export type PickListProps = {
  items: PickItem[];
  /** Called with the id of the row that was tapped. */
  onPick: (id: string) => void;
  /** Names the list for screen readers, such as "Customers". */
  label: string;
};

/** A list where each whole row is one button, so a name is easy to tap. */
export function PickList({ items, onPick, label }: PickListProps) {
  return (
    <ul className="bb-picklist" aria-label={label}>
      {items.map((item) => (
        <li key={item.id}>
          <button type="button" className="bb-picklist__row" onClick={() => onPick(item.id)}>
            <span className="bb-picklist__label">{item.label}</span>
            {item.detail ? <span className="bb-picklist__detail">{item.detail}</span> : null}
          </button>
        </li>
      ))}
    </ul>
  );
}
