import { useLayoutEffect, useRef, useState } from "react";

export type FrameSize = { width: number; height: number; gap: number };

// Measure the actual space left by the bezel, voice control and any notice.
// The grid inside can change its layout without changing the element we observe.
export function useFrameSize() {
  const root = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<FrameSize>({ width: 1280, height: 680, gap: 14 });
  useLayoutEffect(() => {
    const node = root.current!;
    function measure() {
      const gap = parseFloat(getComputedStyle(node).columnGap);
      const width = node.clientWidth, height = node.clientHeight;
      if (width && height) setSize(old => old.width === width && old.height === height && old.gap === gap
        ? old : { width, height, gap });
    }
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(node);
    return () => resize.disconnect();
  }, []);
  return { root, size };
}
