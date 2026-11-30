/** The app's logo: a real meatball photo, cropped and dithered (the same file as the favicon, `public/logo.svg`; `scripts/meatball-logo.py` makes it from `third_party/meatball/source.jpg`). */
export function Logo({ className = "ms-logo" }: { className?: string }) {
  return <img className={className} src="/logo.svg" alt="Meatspace" width="48" height="48" />;
}
