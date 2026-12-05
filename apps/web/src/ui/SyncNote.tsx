import { Button } from "./Button";
import { cx } from "./cx";

export type SyncRefusedItem = {
  id: string;
  /** What the server said, in its own plain words. */
  message: string;
};

export type SyncNoteProps = {
  /** Entries saved on this phone and not sent yet. */
  waiting: number;
  /** Entries the server would not take. */
  refused?: SyncRefusedItem[];
  online?: boolean;
  /** False when the phone would not let us save anything. */
  storeAvailable?: boolean;
  onRemove: (id: string) => void;
};

export const NO_SAVE_MESSAGE =
  "This phone would not let us save. Stay on this screen until it sends.";
export const NO_SIGNAL_MESSAGE =
  "No signal. Your time is saved on this phone and will send by itself.";

export function waitingText(waiting: number): string {
  return waiting === 1 ? "1 entry waiting to send" : `${waiting} entries waiting to send`;
}

/**
 * Tells the maker what is saved on the phone and not sent yet. It shows
 * nothing when all is sent. Entries the server refused are listed with its
 * reason and a Remove button, so nothing disappears without being seen.
 */
export function SyncNote({
  waiting,
  refused = [],
  online = true,
  storeAvailable = true,
  onRemove,
}: SyncNoteProps) {
  const showWaiting = waiting > 0;
  if (!showWaiting && refused.length === 0 && storeAvailable) return null;
  return (
    <div className="bb-sync">
      {!storeAvailable ? (
        <div className="bb-notice bb-notice--error" role="alert">
          <span>{NO_SAVE_MESSAGE}</span>
        </div>
      ) : null}
      {showWaiting ? (
        <div
          className={cx("bb-notice", online ? "bb-notice--info" : "bb-notice--warning")}
          role="status"
        >
          <strong>{waitingText(waiting)}</strong>
          {online ? null : <span>{NO_SIGNAL_MESSAGE}</span>}
        </div>
      ) : null}
      {refused.length > 0 ? (
        <div className="bb-notice bb-notice--error" role="alert">
          <strong>
            {refused.length === 1
              ? "1 entry could not be saved"
              : `${refused.length} entries could not be saved`}
          </strong>
          <ul className="bb-sync__list">
            {refused.map((item) => (
              <li key={item.id} className="bb-sync__item">
                <span id={`bb-sync-${item.id}`} className="bb-sync__message">
                  {item.message}
                </span>
                <Button
                  variant="secondary"
                  aria-describedby={`bb-sync-${item.id}`}
                  onClick={() => onRemove(item.id)}
                >
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
