import type { NextConfig } from "next";

import { initOpenNextCloudflareForDev } from "@opennextjs/cloudflare";

if (process.env.NODE_ENV === "development" && process.env.SCREENLESS_AUTH === "customer") {
  void initOpenNextCloudflareForDev({ remoteBindings: false });
}

const nextConfig: NextConfig = {
  devIndicators: false,
  // Views only frame the isolated providers recognized in web-target and
  // youtube. Articles and map tiles use their own credential-free readers.
  async headers() {
    return [{ source: "/", headers: [{
      key: "Content-Security-Policy",
      value: "frame-src https://www.youtube-nocookie.com https://docs.google.com/forms/ " +
        "https://docs.python.org/3/ https://www.rfc-editor.org/rfc/ https://www.gutenberg.org/files/ " +
        "https://paulgraham.com https://www.paulgraham.com",
    }] }];
  },
  allowedDevOrigins: ["127.0.0.1"],
  // Next 16.3 + Vercel's adapter skips next-server.js.nft.json when standalone
  // is on; Vercel ignores standalone anyway. Keep it for Docker / self-host.
  ...(process.env.VERCEL ? {} : { output: "standalone" as const }),
  turbopack: {
    root: process.cwd(),
  },
};

export default nextConfig;
