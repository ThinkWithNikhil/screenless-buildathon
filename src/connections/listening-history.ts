type Rank = { name: string; artist?: string; plays: number; id?: string };
export type ListeningRecap = { songs: number; plays: number; tracks: Rank[]; artists: Rank[] };

function label(value: unknown) {
  if (typeof value !== "string" || value.length > 300 || /[\p{Cc}\p{Bidi_Control}\p{Cs}\uFFFD]/u.test(value)) return "";
  return value.trim().replace(/\s+/g, " ").normalize("NFC");
}

function top(rows: Map<string, Rank>) {
  return [...rows.values()].sort((a, b) => b.plays - a.plays || a.name.localeCompare(b.name)).slice(0, 3);
}

export function spotifyLink(row: Rank) {
  const root = "https://open.spotify.com/";
  if (row.id && /^[0-9a-zA-Z]{22}$/.test(row.id)) return root + "track/" + row.id;
  return root + "search/" + encodeURIComponent(row.artist ? row.name + " " + row.artist : row.name);
}

// Keep the file, timestamps and full list out of React state and Saved.
export async function readListeningHistory(file: File): Promise<ListeningRecap> {
  if (!/\.json$/i.test(file.name)) throw new Error("Unzip your Spotify export and choose a listening history JSON file.");
  if (file.size > 12 * 1024 * 1024) throw new Error("Choose a listening history file up to 12 MB.");
  let rows: unknown;
  try {
    rows = JSON.parse((await file.text()).replace(/^\uFEFF/, ""));
  } catch {
    throw new Error("Couldn’t read this JSON file. Choose an unedited Spotify export.");
  }
  if (!Array.isArray(rows)) throw new Error("Choose a Spotify streaming history JSON file.");
  if (rows.length > 50000) throw new Error("Choose a file with up to 50,000 plays.");

  const tracks = new Map<string, Rank>();
  const artists = new Map<string, Rank>();
  const seen = new Set<string>();
  let plays = 0;
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const title = label(row.trackName ?? row.master_metadata_track_name);
    const artist = label(row.artistName ?? row.master_metadata_album_artist_name);
    const time = label(row.endTime ?? row.ts);
    const duration = row.msPlayed ?? row.ms_played;
    if (!title || !artist || !time || !Number.isSafeInteger(duration) || duration <= 0) continue;
    const artistKey = artist.toLowerCase();
    const key = artistKey + "\n" + title.toLowerCase();
    // Standard exports record only the minute, so retain separate plays of different lengths.
    const play = key + "\n" + time + "\n" + duration;
    if (seen.has(play)) continue;
    seen.add(play);
    plays++;
    const track = tracks.get(key) ?? { name: title, artist, plays: 0 };
    track.plays++;
    if (typeof row.spotify_track_uri === "string") {
      track.id ??= /^spotify:track:([a-zA-Z0-9]{22})$/.exec(row.spotify_track_uri)?.[1];
    }
    tracks.set(key, track);
    const performer = artists.get(artistKey) ?? { name: artist, plays: 0 };
    performer.plays++;
    artists.set(artistKey, performer);
  }
  if (!plays) throw new Error("No songs found. Choose your music history file with played tracks.");
  return { songs: tracks.size, plays, tracks: top(tracks), artists: top(artists) };
}
