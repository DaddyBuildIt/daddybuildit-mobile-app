import type { Store } from "../store";
import type { Syncer } from "../sync";

export interface ConfirmOptions {
  title: string;
  message: string;
  confirmLabel: string;
  danger?: boolean;
  /** When set, the owner must type this word before the button works. */
  typeWord?: string;
}

export interface Ctx {
  store: Store;
  syncer: Syncer;
  /** Go to a screen by its plain #name. */
  go(hash: string): void;
  /** Draw the current screen again, optionally putting focus on a control. */
  refresh(focusId?: string): void;
  toast(message: string): void;
  confirm(opts: ConfirmOptions): Promise<boolean>;
  /** Run something every second while this screen is showing. */
  every(fn: () => void, ms?: number): void;
  now(): Date;
}

export type View = HTMLElement;
