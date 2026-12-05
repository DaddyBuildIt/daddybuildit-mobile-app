import type { ReactNode } from "react";
import { Button } from "./Button";

export type ReorderListProps<T> = {
  items: T[];
  /** A stable key for each item (not its position), so typing in a row keeps its place when rows move. */
  itemKey: (item: T) => string;
  /** Names the row for screen readers, such as "Milling". Spoken after "Move up". */
  itemLabel: (item: T, index: number) => string;
  /** What the row shows: usually a field. */
  children: (item: T, index: number) => ReactNode;
  /** Called with the row's position and where it should go. Only called for a move that is possible. */
  onMove: (from: number, to: number) => void;
  /** Shows a Remove button on each row. */
  onRemove?: (index: number) => void;
};

/**
 * A list where each row has its content and buttons to move it up, move it
 * down, and (optionally) remove it. The buttons sit under the content so
 * nothing is cut off at 320px wide or at twice the text size. Move up is
 * disabled on the first row and Move down on the last.
 */
export function ReorderList<T>({
  items,
  itemKey,
  itemLabel,
  children,
  onMove,
  onRemove,
}: ReorderListProps<T>) {
  return (
    <ul className="bb-reorder">
      {items.map((item, i) => {
        const label = itemLabel(item, i);
        return (
          <li className="bb-reorder__row" key={itemKey(item)}>
            {children(item, i)}
            <div className="bb-reorder__controls">
              <Button variant="secondary" disabled={i === 0} onClick={() => onMove(i, i - 1)}>
                Move up<span className="bb-sr-only"> {label}</span>
              </Button>
              <Button
                variant="secondary"
                disabled={i === items.length - 1}
                onClick={() => onMove(i, i + 1)}
              >
                Move down<span className="bb-sr-only"> {label}</span>
              </Button>
              {onRemove ? (
                <Button variant="quiet" onClick={() => onRemove(i)}>
                  Remove<span className="bb-sr-only"> {label}</span>
                </Button>
              ) : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
