import css from "./launch.module.css";

// Match the live display and rail exactly, including their safe-area insets.
// Inline the two strokes of public/screenless.svg for the first network-free paint.
export function LaunchFrame() {
  return <div className="sl" data-theme="dark">
    <main className={`sl-display ${css.display}`}>
      <div className="sl-sky" aria-hidden/>
      <div role="status">
        <span className="sl-sr">Opening Screenless…</span>
        <svg className={css.mark} viewBox="0 0 32 24" width="56" height="42" fill="none"
          stroke="currentColor" strokeWidth="4.5" strokeLinecap="round" aria-hidden>
          <path d="M2.25 11.25V5.5C2.25 3.25 3.25 2.25 5.5 2.25H27.75"/>
          <path d="M29.75 12.75V18.5C29.75 20.75 28.75 21.75 26.5 21.75H4.25"/>
        </svg>
      </div>
      <noscript className={css.noScript}>Enable JavaScript to open Screenless.</noscript>
    </main>
    <footer className={`sl-rail ${css.rail}`}>
      <span className="sl-brand">Screenless</span>
      <a className={css.retry} href=".">Reload</a>
    </footer>
  </div>;
}
