import type { Section as GeneratedSection } from "@/lib/library";
import { DEFAULT_TOOLS } from "@/lib/tools/preferences";

// Memory can only open from an explicit navigation or settings action.
// Never expose the private list as a model-generated ControlPanel.
export type PanelSection = GeneratedSection | "memory";

// Only the host can choose a system surface. Data and handlers stay in the host.
function layout(kind: "home" | "panel", parts: string[]) {
  return `root = Surface("${kind}", [${parts.join(", ")}])`;
}

export function homeProgram(working: boolean) {
  return layout("home", [working ? "Board()" : "Home()"]);
}

export function panelProgram(section: PanelSection) {
  const links = (...ids: PanelSection[]) => ids.map(id => `Go("${id}")`);
  const group = (...items: string[]) => `Group([${items.join(", ")}])`;
  let parts: string[];
  switch (section) {
    case "settings":
      parts = [
        'Detail("personal")',
        group(...links("memory", "saved")),
        group(...links("accounts", "tools")),
        group(...links("widgets", "voice"), 'Switch("feedback")'),
        'Detail("storage")',
      ];
      break;
    case "tools":
      parts = [
        group(...Object.keys(DEFAULT_TOOLS).map(id => `Capability("${id}")`)),
        group(...links("timers", "sounds", "calendar", "moon")),
      ];
      break;
    case "widgets":
      parts = [
        group('Switch("hour24")', 'Switch("homeFocus")', 'Switch("homeIdeas")'),
        'Detail("background")',
        group('Switch("timers")', 'Switch("sounds")'),
      ];
      break;
    default:
      parts = [`Detail("${section}")`];
  }
  return layout("panel", parts);
}
