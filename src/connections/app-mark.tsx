import type { ReactElement } from "react";
import css from "./app-mark.module.css";

// Draw marks locally so opening the gallery never contacts an app or an icon CDN.
// Each glyph uses a 24-unit drawing area inside a 36-unit tile.
type Mark = [background: string, glyph: ReactElement];

const white = "#fff";
const black = "#151517";

function documentMark(sheet: boolean) {
  return <>
    <path fill={sheet ? "#16a05d" : "#4285f4"} d="M5 0h10l6 6v16q0 2-2 2H5q-2 0-2-2V2q0-2 2-2Z"/>
    <path fill={sheet ? "#9ee4b6" : "#a9caff"} d="M15 0v5a1 1 0 0 0 1 1h5Z"/>
    {sheet
      ? <path fill="none" stroke="white" strokeWidth="1.35" d="M7 10h10v9H7zM11 10v9m-4-6h10m-10 3h10"/>
      : <path stroke="white" strokeWidth="1.6" d="M7 11h10M7 15h10M7 19h7"/>}
  </>;
}

const marks = new Map<string, Mark>([
  ["swiggy", ["#ff5200", <path key="swiggy" fill="white"
    d="M12 0a9.05 9.05 0 0 1 9 9.12c-3.16.25-6.18.63-8.48 1.08l-.4-5.04-.79.02.03 6.13c3.2-.28 6.16-.36 9.35-.32C19.51 16.03 14.38 21.53 12 24c-1.42-1.36-3.53-3.74-5.25-6.11 3.48-.06 6.41-.31 9.66-.82-.99-.17-2.32-.32-3.8-.45l-.44-3.89-.8.02v3.82c-1.95-.12-3.94-.18-5.52-.2C4.09 13.51 3 11.23 3 9.03A9.04 9.04 0 0 1 12 0Z"/>]],
  ["googlecalendar", [white, <>
    <path fill="#4285f4" d="M2 0h17v5H5v14H0V2a2 2 0 0 1 2-2"/>
    <path fill="#188038" d="M0 19h5v5H2a2 2 0 0 1-2-2Z"/>
    <path fill="#34a853" d="M5 19h14v5H5Z"/>
    <path fill="#fbbc04" d="M19 5h5v14h-5Z"/>
    <path fill="#ea4335" d="M19 19h5l-5 5Z"/>
    <path fill="#1967d2" d="M19 0h3a2 2 0 0 1 2 2v3h-5Z"/>
    <path fill="none" stroke="#1a73e8" strokeWidth="1.65" d="M7.35 9.45c.7-2.2 4.25-1.75 4.25.48 0 1.22-.97 1.9-2.4 1.9 1.72 0 2.66.75 2.66 2.12 0 2.56-4.07 2.97-4.76.34M13.3 10l2.52-1.64V16"/>
  </>]],
  ["gmail", [white, <>
    <path fill="#4285f4" d="M0 7h5.45v14H2.18A2.18 2.18 0 0 1 0 18.82z"/>
    <path fill="#34a853" d="M18.55 7H24v11.82A2.18 2.18 0 0 1 21.82 21h-3.27Z"/>
    <path fill="#ea4335" d="M0 8.35V5.6c0-2.32 2.65-3.6 4.5-2.19L12 9.04l7.5-5.63C21.35 2 24 3.28 24 5.6v2.75l-12 9Z"/>
    <path fill="#c5221f" d="M0 8.35V5.6c0-2.32 2.65-3.6 4.5-2.19l.95.71v8.32Z"/>
    <path fill="#fbbc04" d="M24 8.35V5.6c0-2.32-2.65-3.6-4.5-2.19l-.95.71v8.32Z"/>
  </>]],
  ["googledrive", [white, <>
    <path fill="#34a853" d="M0 16 8.1 2h7.8L4 22.4Z"/>
    <path fill="#fbbc04" d="M8.1 2h7.8L24 16l-4 6.4Z"/>
    <path fill="#4285f4" d="M0 16h24l-4 6.4H4Z"/>
    <path fill="#188038" d="M8.1 2h7.8L12 8.74Z"/>
    <path fill="#1967d2" d="M0 16h7.73L4 22.4Z"/>
    <path fill="#ea4335" d="M16.27 16H24l-4 6.4Z"/>
  </>]],
  ["googlesheets", [white, documentMark(true)]],
  ["googledocs", [white, documentMark(false)]],
  ["googletasks", [white, <>
    <path fill="none" stroke="#4285f4" strokeWidth="4.2" strokeLinecap="round" d="M12 2.65A9.35 9.35 0 1 0 21.35 12"/>
    <path fill="none" stroke="#0b57d0" strokeWidth="4.2" strokeLinecap="round" strokeLinejoin="round" d="m8.4 10.8 3.4 3.4 9.4-9.5"/>
  </>]],
  ["googlephotos", [white, <>
    <path fill="#fbbc04" d="M0 12a6 6 0 0 1 12 0Z"/>
    <path fill="#ea4335" d="M12 0a6 6 0 0 1 0 12Z"/>
    <path fill="#4285f4" d="M24 12a6 6 0 0 1-12 0Z"/>
    <path fill="#34a853" d="M12 24a6 6 0 0 1 0-12Z"/>
  </>]],
  ["googlemeet", [white, <>
    <path fill="#34a853" d="M5 17h8V8l3-3h2v4l5-4q1-.7 1 .7v12.6q0 1.4-1 .7l-5-4v5q0 2-2 2H5Z"/>
    <path fill="#fbbc04" d="M5 2h11q2 0 2 2v5l-5-2H5Z"/>
    <path fill="#ea4335" d="m0 7 5-5v5Z"/>
    <path fill="#4285f4" d="M0 7h5v15H2q-2 0-2-2Z"/>
    <path fill="#1967d2" d="M0 17h5v5Z"/>
    <path fill="#188038" d="m13 12 5-3v6Z"/>
  </>]],
  ["spotify", ["#101010", <>
    <circle cx="12" cy="12" r="13" fill="#1ed760"/>
    <g fill="none" stroke="#101010" strokeLinecap="round">
      <path strokeWidth="2.45" d="M3.9 8.1c5-1.54 11.84-1.26 16.48 1.43"/>
      <path strokeWidth="2.08" d="M5 12.1c4.44-1.32 9.68-.91 13.83 1.54"/>
      <path strokeWidth="1.7" d="M6 15.97c4.09-1.02 7.92-.8 11.42 1.29"/>
    </g>
  </>]],
  ["youtube", [white, <>
    <path fill="#f03" d="M-.25 6.76C.09 5 1 4.12 2.7 3.84c3.32-.6 15.28-.6 18.6 0 1.7.28 2.61 1.16 2.95 2.92.52 2.7.52 7.78 0 10.48-.34 1.76-1.25 2.64-2.95 2.92-3.32.6-15.28.6-18.6 0C1 19.88.09 19-.25 17.24c-.52-2.7-.52-7.78 0-10.48Z"/>
    <path fill="white" d="M9.62 8.25 16.2 12l-6.58 3.75Z"/>
  </>]],
  ["notion", [white, <>
    <path fill="#111" fillRule="evenodd" d="M1 2.38Q1 1 2.53.9L16.37 0q1.2-.08 1.95.6l4.27 3.04q.82.57.82 1.68v15.82q0 1.5-1.6 1.66l-14.09 1.12q-1.55.1-2.34-.95l-4.01-4.86Q1 17.6 1 16.6ZM3.36 2.5l4.1 3.02 13.03-.97-4.27-2.84Zm4.41 4.53v15.1l13.86-1.07V6.05Z"/>
    <path fill="#111" d="m9.22 9 4-.32 4.96 7.11v-6.4l-1.3-.17v-.88l3.65-.28v.91l-.89.27v10.24l-1.85.32-5.89-8.57v7.18l1.46.2v.91l-4.2.32v-.92l1.25-.43V10l-1.19-.14Z"/>
  </>]],
  ["slack", [white, <>
    <g fill="#36c5f0"><rect x=".35" y="6.7" width="11.05" height="4.83" rx="2.42"/><path d="M11.4 5.21H9a2.42 2.42 0 1 1 2.4-2.42Z"/></g>
    <g fill="#2eb67d"><rect x="12.6" y=".35" width="4.83" height="11.18" rx="2.42"/><path d="M18.81 11.53V9.1a2.42 2.42 0 1 1 2.42 2.43Z"/></g>
    <g fill="#ecb22e"><rect x="12.6" y="12.62" width="11.05" height="4.83" rx="2.42"/><path d="M12.6 18.8H15a2.42 2.42 0 1 1-2.4 2.42Z"/></g>
    <g fill="#e01e5a"><rect x="6.57" y="12.62" width="4.83" height="11.03" rx="2.42"/><path d="M5.19 12.62V15a2.42 2.42 0 1 1-2.42-2.38Z"/></g>
  </>]],
  ["linear", ["#232326", <path key="linear" fill="#f7f8f8" d="M3.95 3.1A12 12 0 0 1 20.9 20.05ZM2.8 4.3A12 12 0 0 0 1.14 6.89l15.97 15.97a12 12 0 0 0 2.59-1.66ZM.52 8.52A12 12 0 0 0 0 11.86L12.14 24a12 12 0 0 0 3.34-.52ZM.25 14.45a12 12 0 0 0 9.3 9.3Z"/>]],
  ["github", ["#101216", <path key="github" fill="white" d="M12-.4a12.4 12.4 0 0 0-3.92 24.16c.62.11.85-.27.85-.6v-2.32c-3.46.75-4.19-1.46-4.19-1.46-.56-1.43-1.38-1.81-1.38-1.81-1.14-.77.09-.76.09-.76 1.25.08 1.9 1.28 1.9 1.28 1.11 1.9 2.91 1.35 3.62 1.03.11-.8.43-1.35.79-1.66-2.77-.32-5.67-1.39-5.67-6.16 0-1.36.48-2.47 1.28-3.34-.13-.31-.55-1.58.13-3.3 0 0 1.05-.34 3.42 1.27a11.86 11.86 0 0 1 6.22 0c2.37-1.61 3.41-1.27 3.41-1.27.69 1.72.26 2.99.13 3.3a4.82 4.82 0 0 1 1.28 3.34c0 4.78-2.91 5.84-5.68 6.15.45.39.85 1.14.85 2.3v3.41c0 .34.23.73.86.61A12.4 12.4 0 0 0 12-.4Z"/>]],
  ["figma", [black, <>
    <path fill="#f24e1e" d="M12-.75H7.75a4.25 4.25 0 1 0 0 8.5H12Z"/>
    <path fill="#ff7262" d="M12-.75h4.25a4.25 4.25 0 1 1 0 8.5H12Z"/>
    <path fill="#a259ff" d="M12 7.75H7.75a4.25 4.25 0 1 0 0 8.5H12Z"/>
    <circle fill="#1abcfe" cx="16.25" cy="12" r="4.25"/>
    <path fill="#0acf83" d="M12 16.25H7.75A4.25 4.25 0 1 0 12 20.5Z"/>
  </>]],
  ["todoist", ["#e44332", <path key="todoist" fill="white" d="M-6 3.3 2.4 8.2 20-1.92l2.8 1.6L2.4 11.45-6 6.55ZM-6 10.3 2.4 15.2 20 5.08l2.8 1.6L2.4 18.45-6 13.55ZM-6 17.3 2.4 22.2 20 12.08l2.8 1.6L2.4 25.45-6 20.55Z"/>]],
  ["airtable", [white, <>
    <path fill="#fcb400" d="M1 5.6 11 1.53q1-.41 2 0L23 5.6q1 .45 0 .89l-10 4.1q-1 .4-2 0L1 6.49q-1-.45 0-.89Z"/>
    <path fill="#18bfff" d="m13.1 12.56 10.04-4.13q.86-.36.86.6v8.55q0 .7-.64.97l-10.04 4.11q-.77.33-.77-.51v-8.83q0-.51.55-.76Z"/>
    <path fill="#f82b60" d="M0 9q0-.94.84-.59l9.66 4.04q.9.4 0 .87L1 18.1q-1 .5-1-.57Z"/>
  </>]],
  ["asana", [white, <g key="asana" fill="#f45e78"><circle cx="12" cy="5.8" r="5.4"/><circle cx="5.3" cy="17.7" r="5.4"/><circle cx="18.7" cy="17.7" r="5.4"/></g>]],
  ["trello", ["linear-gradient(#2684ff,#0065d8)", <path key="trello" fill="white" d="M0 2a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v20a2 2 0 0 1-2 2H2a2 2 0 0 1-2-2ZM14 2a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-6a2 2 0 0 1-2-2Z"/>]],
  ["dropbox", ["#0061ff", <path key="dropbox" fill="white" d="M5.25 0 12 4.3 5.25 8.6-1.5 4.3ZM18.75 0l6.75 4.3-6.75 4.3L12 4.3ZM5.25 8.6 12 12.9l-6.75 4.3-6.75-4.3Zm13.5 0 6.75 4.3-6.75 4.3L12 12.9ZM12 15.76l6.75 4.3-6.75 4.3-6.75-4.3Z"/>]],
  ["discord", ["#5865f2", <path key="discord" fill="white" fillRule="evenodd" d="M4.07 4.02c1.36-.6 2.93-1.07 4.55-1.34l.58 1.22q2.8-.42 5.6 0l.58-1.22q2.57.41 4.55 1.34c2.76 4.17 4.35 8.41 3.92 14.51a19.6 19.6 0 0 1-5.67 2.87l-1.25-2a13.3 13.3 0 0 0 2.01-.99l-.5-.4c-4.32 2.03-8.5 2.03-12.88 0l-.5.4q.83.52 2.01.99l-1.25 2a19.6 19.6 0 0 1-5.67-2.87C-.28 12.43 1.31 8.19 4.07 4.02ZM6 12.89a2.2 2.58 0 1 0 4.4 0 2.2 2.58 0 1 0-4.4 0Zm7.6 0a2.2 2.58 0 1 0 4.4 0 2.2 2.58 0 1 0-4.4 0Z"/>]],
  ["outlook", [white, <>
    <rect fill="#0364b8" x="5" y="1.5" width="16.5" height="18.5" rx="1.6"/>
    <path fill="#0078d4" d="M6 6h10v11H6z"/>
    <path fill="#28a8ea" d="M16 6h5.5v11H16z"/>
    <path fill="#50d9ff" d="M6 11h15.5l2.5-1v11H6z"/>
    <path fill="#0078d4" d="M4 10l20 11q0 1.5-1.5 1.5H4Z"/>
    <rect fill="#185abd" y="6" width="13.5" height="13.5" rx="1.65"/>
    <ellipse cx="6.75" cy="12.75" rx="3.15" ry="3.75" fill="none" stroke="white" strokeWidth="1.95"/>
  </>]],
  ["microsoftteams", [white, <>
    <circle cx="20.35" cy="6" r="2.7" fill="#5059c9"/>
    <circle cx="12.4" cy="4.3" r="4.1" fill="#7b83eb"/>
    <path fill="#5059c9" d="M16.25 10H23a1 1 0 0 1 1 1v5a4.5 4.5 0 0 1-9 0Z"/>
    <path fill="#7b83eb" d="M6 10h11q2 0 2 2v5a6.5 6.5 0 1 1-13 0Z"/>
    <rect fill="#464eb8" y="6" width="13.5" height="13.5" rx="1.65"/>
    <path stroke="white" strokeWidth="2.1" d="M3 9.9h7.5m-3.75 0V17"/>
  </>]],
  ["zoom", ["linear-gradient(#459aff,#1764fa)", <path key="zoom" fill="white" d="M0 5.3q0-.8.8-.8H12a4 4 0 0 1 4 4v10.2q0 .8-.8.8H4a4 4 0 0 1-4-4ZM17.4 9.5 23 5.2q1-.75 1 .6v12.4q0 1.35-1 .6l-5.6-4.3Z"/>]],
  ["calendly", [white, <>
    <path stroke="#006bff" strokeWidth="3" fill="none" strokeLinecap="round" d="M20.6 6.1a10.5 10.5 0 1 0 0 11.8"/>
    <path stroke="#0abfff" strokeWidth="3" fill="none" strokeLinecap="round" d="M20.6 6.1c3.2 2.7 3.2 9.1 0 11.8"/>
    <path stroke="#006bff" strokeWidth="2.6" fill="none" strokeLinecap="round" d="M18.5 8.35C17 6.75 15.13 6 12.9 6c-3.34 0-5.7 2.28-5.7 6s2.36 6 5.7 6c2.23 0 4.1-.75 5.6-2.35"/>
  </>]],
  ["jira", [white, <>
    <path fill="#2684ff" d="M8 0h14a2 2 0 0 1 2 2v14a6 6 0 0 1-6-6V6h-4a6 6 0 0 1-6-6Z"/>
    <path fill="#0065da" d="M4 8h10a2 2 0 0 1 2 2v10a6 6 0 0 1-6-6 6 6 0 0 1-6-6Z"/>
    <path fill="#0747a6" d="M0 16h6a2 2 0 0 1 2 2v6a8 8 0 0 1-8-8Z"/>
  </>]],
  ["canva", ["linear-gradient(135deg,#00dbc2 4%,#00b6de 38%,#7650ff 82%)", <path key="canva" fill="white" d="M20.65 5.1c0 1.85-1.13 4.15-2.8 4.15-.98 0-1.4-.66-1.4-1.44 0-.71.53-2.1.56-2.91.07-1.57-.5-2.4-1.8-2.4C11 2.5 6.48 11 6.48 16.3c0 3.37 1.55 5.19 4.28 5.19 3.46 0 6.46-2.45 8.77-5.73.8-1.13 1.86-.51 1.16.95-2.17 4.23-6.05 7.85-11.36 7.85-4.69 0-7.1-3.22-7.1-7.71C2.23 8.8 8.72-.32 15.87-.32c3.09 0 4.78 2.18 4.78 5.42Z"/>]],
  ["linkedin", ["#0a66c2", <g key="linkedin" fill="white">
    <circle cx="3" cy="3.3" r="2.7"/>
    <path d="M.65 8h4.7v15H.65Zm7.62 0h4.49v2.05c1.05-1.77 2.86-2.49 4.8-2.49 4.46 0 5.8 2.65 5.8 7.13V23h-4.7v-7.45c0-1.96-.3-3.93-2.6-3.93-2.41 0-3.08 1.79-3.08 3.87V23H8.27Z"/>
  </g>]],
  ["reddit", ["#ff4500", <>
    <circle fill="white" cx="20" cy="2.97" r="2.38"/>
    <path fill="none" stroke="white" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" d="m11.9 7.5 1.7-5.86L20 3"/>
    <g fill="white"><circle cx="1.97" cy="10.58" r="2.8"/><circle cx="22.03" cy="10.58" r="2.8"/><ellipse cx="12" cy="14.45" rx="11.15" ry="7.85"/></g>
    <g fill="#ff4500"><circle cx="7.7" cy="13.6" r="1.9"/><circle cx="16.3" cy="13.6" r="1.9"/></g>
    <path fill="none" stroke="#ff4500" strokeWidth="1.38" strokeLinecap="round" d="M7.8 17.8c2.1 1.97 6.3 1.97 8.4 0"/>
  </>]],
  ["pinterest", ["#e60023", <path key="pinterest" fill="white" d="M8.53 30c-.39-2.66-.15-5.07.37-7.65l1.43-6.04c-.73-1.33-.95-2.61-.95-3.76 0-3.21 1.58-5.52 3.68-5.52 1.7 0 2.42 1.24 2.42 2.65 0 1.74-1.35 5.25-1.35 6.68 0 1.47 1.05 2.51 2.58 2.51 3.4 0 5.13-4.42 5.13-8.05 0-4.58-3.42-7.54-8.05-7.54-5.72 0-8.94 3.92-8.94 8.54 0 1.97.77 3.56 1.75 4.63l-.7 2.92C2.41 18.02.94 14.53.94 11.46.94 4.07 7.18-.4 14.1-.4c7 0 11.9 4.5 11.9 11.22 0 6.39-4.13 11.58-9.26 11.58-2.11 0-3.92-.78-4.77-2.17-.92 3.88-1.64 6.58-3.44 9.77Z"/>]],
  ["instagram", ["radial-gradient(circle at 26% 104%,#ffd55d 4%,#ff6339 30%,#f30079 54%,#af21c3 73%,#5c47f5 94%)", <>
    <g stroke="white" fill="none" strokeWidth="2.35"><rect x=".94" y=".94" width="22.12" height="22.12" rx="6.46"/><circle cx="12" cy="12" r="5.32"/></g>
    <circle cx="18.65" cy="5.5" r="1.45" fill="white"/>
  </>]],
  ["clickup", [white, <>
    <path stroke="#ff555e" strokeWidth="5" fill="none" d="M3.25 9.5 12 2.93l8.75 6.57"/>
    <path stroke="#7047f6" strokeWidth="5" fill="none" d="M1.5 15.55C7 23 17 23 22.5 15.55"/>
  </>]],
  ["miro", ["#ffd02f", <path key="miro" fill="#10101f" d="M0 0h4.5l5.05 5.93L5.15 0h4.73l4.84 4.98L10.6 0h4.67L24 10.02 15.27 24V10.22L9.88 24V10.22L4.5 24V10.22Z"/>]],
]);

const aliases = new Map([
  ["microsoftoutlook", "outlook"], ["msoutlook", "outlook"], ["teams", "microsoftteams"],
  ["googlesheet", "googlesheets"], ["googledoc", "googledocs"], ["googlemail", "gmail"],
]);

const fallback: Mark = ["var(--muted-surface)", <g key="apps" fill="none" stroke="var(--quiet)" strokeWidth="1.85">
  <rect x="2" y="2" width="8" height="8" rx="2.4"/><rect x="14" y="2" width="8" height="8" rx="2.4"/>
  <rect x="2" y="14" width="8" height="8" rx="2.4"/><rect x="14" y="14" width="8" height="8" rx="2.4"/>
</g>];

export function AppMark({ toolkit, size = 36 }: { toolkit: string; size?: number }) {
  const slug = toolkit.toLowerCase().replace(/[ _-]/g, "");
  const [background, glyph] = marks.get(aliases.get(slug) ?? slug) ?? fallback;
  return (
    <svg className={css.mark} aria-hidden="true" focusable="false"
      width={size} height={size} viewBox="-6 -6 36 36" style={{ background }}>
      {glyph}
    </svg>
  );
}
