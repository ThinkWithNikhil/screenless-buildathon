// Shared by the model schema, stream decoder and saved workspaces.
// Gallery is an internal layout for wide carousels, including legacy cards.
export const sceneWidths = ["small", "medium", "wide", "full"] as const;
export type SceneWidth = (typeof sceneWidths)[number];
export function isSceneWidth(value: unknown): value is SceneWidth {
  return sceneWidths.some(width => width === value);
}
