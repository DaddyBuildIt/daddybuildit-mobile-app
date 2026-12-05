import Link from "next/link";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { cx } from "./cx";

export type ButtonVariant = "primary" | "secondary" | "quiet" | "danger";

type SharedProps = {
  /** Look of the button. Default "primary". */
  variant?: ButtonVariant;
  /** Stretch to the full width of its column. */
  block?: boolean;
  children: ReactNode;
};

export type ButtonProps = SharedProps &
  Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & {
    /** Shows a spinner, ignores presses and tells screen readers it is busy. */
    loading?: boolean;
  };

function classes(variant: ButtonVariant, block: boolean | undefined, extra?: string) {
  return cx(
    "bb-btn",
    variant !== "primary" && `bb-btn--${variant}`,
    block && "bb-btn--block",
    extra,
  );
}

/** A button at least 48px tall. Use ButtonLink to go to another page. */
export function Button({
  variant = "primary",
  block,
  loading = false,
  disabled,
  className,
  type = "button",
  children,
  ...rest
}: ButtonProps) {
  return (
    <button
      {...rest}
      type={type}
      className={classes(variant, block, className)}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
    >
      {loading ? <span className="bb-spinner" aria-hidden="true" /> : null}
      {children}
    </button>
  );
}

export type ButtonLinkProps = SharedProps & {
  href: string;
  className?: string;
};

/** A link that looks like a button. */
export function ButtonLink({
  variant = "primary",
  block,
  href,
  className,
  children,
}: ButtonLinkProps) {
  return (
    <Link href={href} className={classes(variant, block, className)}>
      {children}
    </Link>
  );
}

/** Buttons side by side that wrap onto the next line when there is no room (320px wide, big text). */
export function ButtonRow({ children }: { children: ReactNode }) {
  return <div className="bb-actions">{children}</div>;
}
