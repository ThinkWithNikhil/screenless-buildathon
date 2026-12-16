"use client";

import { useSyncExternalStore, type ComponentProps } from "react";
import { LaunchFrame } from "./launch";

const subscribe = () => () => {};

// The Worker only renders LaunchFrame. A synchronous browser-only import
// keeps the editor out of the SSR bundle without a second request at mount.
type Workspace = typeof import("@/screen/screenless").default;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const Screenless: Workspace | null = typeof window === "undefined" ? null : require("@/screen/screenless").default;

// The workspace needs a measured viewport, a local clock and per-owner storage.
// Give those hooks their client snapshots on the first mount. No minimum wait,
// additional bundle waterfall or dependency on the first remote card.
export function LaunchWorkspace(props: ComponentProps<Workspace>) {
  const hydrated = useSyncExternalStore(subscribe, () => true, () => false);
  return hydrated && Screenless ? <Screenless {...props}/> : <LaunchFrame/>;
}
