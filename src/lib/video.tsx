import { defineComponent, useIsStreaming } from "@openuidev/react-lang";
import { ArrowUpRight } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState } from "react";
import { z } from "zod";
import { embedUrl, observePlayer, youtubeVideo, type YouTubeVideo } from "./youtube";

export const VideoActive = createContext(true);

function Player({ video, title }: { video: YouTubeVideo; title: string }) {
  const box = useRef<HTMLDivElement>(null);
  const id = useId();
  const [display, show] = useState<"waiting" | "small" | "ready">("waiting");
  const [failure, fail] = useState("");
  const watch = useCallback((node: HTMLIFrameElement | null) => {
    if (node) return observePlayer(node, fail);
  }, []);

  // YouTube requires a viewport of at least 200 × 200 CSS pixels. Wait for
  // layout, then size to the actual card, including split views and mosaics.
  useEffect(() => {
    const root = box.current!;
    function measure() {
      const width = root.clientWidth;
      show(!width ? "waiting" : width < 200 ? "small" : "ready");
    }
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    return () => observer.disconnect();
  }, []);

  const fallback = display === "small" || failure;
  return <div ref={box} className="sl-video-player" data-fallback={!!fallback}>
    {fallback ? <div className="sl-video-fallback">
      {failure && <span role="status">{failure}</span>}
      <a href={video.url} target="_blank" rel="noopener noreferrer" aria-label={"Open " + title + " on YouTube"}>
        Open on YouTube <ArrowUpRight aria-hidden size={16}/>
      </a>
    </div> : display === "ready" && <iframe ref={watch} id={id} title={title}
      src={embedUrl(video, window.location.origin)} referrerPolicy="strict-origin-when-cross-origin"
      allow="encrypted-media; picture-in-picture; fullscreen" allowFullScreen/>}
  </div>;
}

// Removing the iframe stops playback and tears down listeners for parked
// cards. Restoring a card leaves playback under the user's control.
export function VideoPlayer({ url, title }: { url: string; title?: string }) {
  const active = useContext(VideoActive);
  if (!active) return null;
  const video = youtubeVideo(url);
  if (!video) return <p role="status">A YouTube video link or video ID is needed.</p>;
  const label = typeof title === "string" && title.trim().slice(0, 160);
  return <Player key={video.url} video={video} title={label || "YouTube video"}/>;
}

export const Video = defineComponent({
  name: "Video",
  description: "Play one verified YouTube video in place. Use a wide scene, a public YouTube watch URL or 11-character ID from the user or a tool, and a short title. Never guess an ID.",
  props: z.object({ url: z.string().trim().min(1).max(2048), title: z.string().trim().min(1).max(160).optional() }),
  component: function YouTube({ props }) {
    if (useIsStreaming()) return <div className="sl-video-player" aria-hidden="true"/>;
    return <VideoPlayer url={props.url} title={props.title}/>;
  },
});
