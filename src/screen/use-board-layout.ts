import { useLayoutEffect, useMemo, useState } from "react";
import { useFrameSize } from "./use-frame-size";
import { compose, preferredWidth, type Tile } from "./board-layout";

export function useBoardLayout(tiles: Tile[], latest: string | undefined, center: string | null,
  target: string | null, pending: boolean, overview?: boolean) {
  const { root, size } = useFrameSize();
  const grouped = tiles.length > 0 && overview !== false && !center;
  const pointing = center || (!pending && target);
  const selected = pointing ? tiles.findIndex(tile => tile.id === pointing) : -1;
  const active = selected >= 0 ? selected : Math.max(0, tiles.findIndex(tile => tile.id === latest));

  // Use the same stable slots as React. Selecting a neighbor, editing its
  // contents or replacing the preview with a real ID preserves the group.
  const members = tiles.map(tile => tile.slotId ?? tile.id).sort().join(",");
  const [cursor, setCursor] = useState<{ members: string; slot: number }>();
  const sameGroup = grouped && cursor?.members === members;
  const anchor = sameGroup ? cursor.slot : active;

  const order = tiles.map(tile => tile.id + ":" + tile.shape).join(",");
  const [tried, setTried] = useState<{ size: typeof size; order: string; keys: Set<string> } | null>(null);
  const rejected = tried?.size === size && tried.order === order ? tried.keys : undefined;
  const { spread, wing, maxStageWidth } = useMemo(() => compose(tiles, size, anchor, !!center, rejected, overview),
    [tiles, size, anchor, center, rejected, overview]);
  const start = spread?.start ?? 0;
  const end = start + (spread?.slots.length ?? 0);
  // Preserve the selected card if a resize or the arrival of media hides it.
  if (grouped) {
    if (!sameGroup || active < start || active >= end)
      setCursor({ members, slot: active });
  } else if (cursor && !center) setCursor(undefined);

  useLayoutEffect(() => {
    if (!spread || spread.slots.length < 2 || (overview && spread.rows === 1)) return;
    const readers = [...root.current!.querySelectorAll<HTMLElement>(".sl-result:not([hidden]) > .sl-output")];
    const { key, rows } = spread;
    function check() {
      if (!root.current || root.current.clientHeight !== size.height || root.current.clientWidth !== size.width) return;
      // Transforms affect scrollHeight on the parent during travel. Measure
      // the reader itself so a moving card never rejects a good fit.
      // A multirow spread must fit completely. Keep long articles beside
      // their source unless a wider column can substantially reduce scroll.
      if (readers.some((node, i) => {
        if (rows > 1) return node.scrollHeight > node.clientHeight + 2;
        const natural = Math.min(size.width, preferredWidth[tiles[start + i].shape]);
        return node.clientWidth < natural * .85 && node.scrollHeight > node.clientHeight * 1.18;
      })) {
        setTried({ size, order, keys: new Set(rejected).add(key) });
      }
    }
    check();
    const resize = new ResizeObserver(check);
    for (const node of readers) {
      resize.observe(node);
      if (node.firstElementChild) resize.observe(node.firstElementChild);
    }
    return () => resize.disconnect();
  }, [root, size, order, spread, rejected, overview, tiles, start]);

  function goTo(index: number) {
    if (!tiles[index] || pending) return false;
    if (grouped) setCursor({ members, slot: index });
    return true;
  }
  return { root, size, spread, start, end, goTo, wing, anchor: active, maxStageWidth };
}
