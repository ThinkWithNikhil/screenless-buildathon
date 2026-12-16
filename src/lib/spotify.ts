// Composio requires a custom Spotify OAuth app. A Personal client can be
// tested by the linked owner. Public sign-in requires Spotify Business access.
export function spotifyAuthConfig(linkedOwner: boolean, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const access = env.COMPOSIO_SPOTIFY_ACCESS?.trim() ?? "personal";
  if (access !== "business" && !(access === "personal" && linkedOwner)) return;
  const id = env.COMPOSIO_SPOTIFY_AUTH_CONFIG_ID?.trim();
  return id && /^ac_[A-Za-z0-9_-]+$/.test(id) ? id : undefined;
}
