/** The Benchbook mark: a workbench under a row of tape-measure ticks. Original drawing. */
export function Mark({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 64 64" aria-hidden="true" focusable="false">
      <rect width="64" height="64" rx="14" fill="#241304" />
      <path
        d="M16 14v9M24 14v6M32 14v9M40 14v6M48 14v9"
        stroke="#fff6de"
        strokeWidth="3"
        strokeLinecap="round"
      />
      <rect x="9" y="30" width="46" height="9" rx="3" fill="#e07c10" />
      <rect x="14" y="39" width="7" height="15" rx="2" fill="#f8a81c" />
      <rect x="43" y="39" width="7" height="15" rx="2" fill="#f8a81c" />
    </svg>
  );
}
