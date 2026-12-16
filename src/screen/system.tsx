import { createLibrary, defineComponent, Renderer } from "@openuidev/react-lang";
import { memo } from "react";
import { z } from "zod";
import { sections } from "@/lib/library";
import { panelProgram, type PanelSection } from "./programs";
import { widgetKeys } from "./preferences";
import { HomeGrid } from "./home-grid";
import { Capability, Detail, details, Go, Switch } from "./panels";
import { Board } from "./answer";

// User data never passes through the model or a generated layout string.
const home = defineComponent({ name: "Home", description: "Personal overview.", props: z.object({}), component: HomeGrid });
const board = defineComponent({ name: "Board", description: "Visible workspace.", props: z.object({}), component: Board });
const link = defineComponent({
  name: "Go", description: "Open another section.", props: z.object({ to: z.enum([...sections, "memory"]) }),
  component: ({ props }) => <Go {...props}/>,
});
const toggle = defineComponent({
  name: "Switch", description: "A saved preference.", props: z.object({ name: z.enum([...widgetKeys, "homeFocus", "homeIdeas", "feedback", "hour24"]) }),
  component: ({ props }) => <Switch {...props}/>,
});
const capability = defineComponent({
  name: "Capability", description: "Control access to an agent tool.", props: z.object({ name: z.enum(["web", "weather", "images", "calculator", "composio"]) }),
  component: ({ props }) => <Capability {...props}/>,
});
const group = defineComponent({
  name: "Group", description: "Related controls.", props: z.object({ items: z.array(z.union([link.ref, toggle.ref, capability.ref])) }),
  component: ({ props, renderNode }) => <div className="sl-group">{renderNode(props.items)}</div>,
});
const detail = defineComponent({
  name: "Detail", description: "Detailed utility or preference.", props: z.object({ name: z.enum(details) }),
  component: ({ props }) => <Detail {...props}/>,
});
const surface = defineComponent({
  name: "Surface", description: "An app view.", props: z.object({
    kind: z.enum(["home", "panel"]),
    items: z.array(z.union([home.ref, board.ref, group.ref, detail.ref])),
  }),
  component: ({ props, renderNode }) => {
    const children = renderNode(props.items);
    if (props.items[0]?.typeName === "Home") return <>{children}</>;
    return <div className={"sl-" + props.kind}>{children}</div>;
  },
});

export const systemLibrary = createLibrary({
  root: "Surface", components: [surface, home, board, group, link, toggle, capability, detail],
});
export const SystemView = memo(function SystemView({ program }: { program: string }) {
  return <Renderer response={program} library={systemLibrary} publishObservability={false}/>;
});
export function Panel({ section }: { section: PanelSection }) {
  return <SystemView program={panelProgram(section)}/>;
}
