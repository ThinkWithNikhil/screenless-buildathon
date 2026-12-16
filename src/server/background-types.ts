import type { ConnectionAccount } from "./connections";
import type { HomeRead } from "./home-reads";

export const sources = ["googlecalendar", "googletasks", "todoist", "gmail", "spotify", "youtube"] as const;
export type BackgroundSource = typeof sources[number];
export type BackgroundSettings = {
  enabled: boolean;
  timezone: string;
  cadence: "daily" | "weekends";
  // Hash of the account and workspace, never a Composio credential.
  sources: Partial<Record<BackgroundSource, string>>;
  topics: string[];
};

export type BackgroundHome = {
  revision?: string;
  settings: BackgroundSettings | null;
  snapshot: {
    accounts: ConnectionAccount[];
    reads: HomeRead[];
    preparedAt: number;
    expiresAt: number;
    changes: number;
  } | null;
  nextAt: number | null;
  issue: "unavailable" | "reconnect" | null;
};
