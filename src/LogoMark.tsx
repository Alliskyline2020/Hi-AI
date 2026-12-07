// Brand mark: three lines of text with one highlighted — "每日精读".
// Colours follow the theme tokens, so it works in light and dark mode.
export function LogoMark({ size = 28, className }: { size?: number; className?: string }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 64 64"
      aria-hidden="true"
      focusable="false"
    >
      <rect width="64" height="64" rx="12" fill="var(--green)" />
      <rect x="14" y="15" width="28" height="6" rx="3" fill="var(--paper)" />
      <rect x="14" y="29" width="36" height="6" rx="3" fill="var(--gold-line)" />
      <rect x="14" y="43" width="22" height="6" rx="3" fill="var(--paper)" />
    </svg>
  );
}
