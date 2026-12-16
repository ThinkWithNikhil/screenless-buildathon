import { capacity, itemKey, savedItemSchema, type SavedItem } from "./data";

const maxBytes = 5 * 1024 * 1024;
type Row = Record<string, unknown>;
export type Preview = { format: string; items: SavedItem[]; skipped: number };
function row(value: unknown): Row {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
}
function text(value: unknown) {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}
function entry(kind: string, title: unknown, details: unknown[], url?: unknown) {
  const detail = details.map(text).filter(Boolean).join(" · ");
  return { kind, title: text(title), detail: detail || undefined, url: text(url) || undefined };
}

// Quoted commas, doubled quotes and line breaks occur in titles and notes.
// Yield one row at a time, including the final row without a newline.
function* csv(input: string) {
  const invalid = new Error("Check the quotes and commas in this CSV.");
  let cells: string[] = [], value = "", quoted = false, closed = false;
  for (let i = 0; i <= input.length; i++) {
    const c = input[i] ?? "\n";
    if (quoted) {
      if (c !== '"') value += c;
      else if (input[i + 1] === '"') { value += '"'; i++; }
      else { quoted = false; closed = true; }
    } else if (c === "," || c === "\n" || c === "\r") {
      if (cells.length >= 128) throw new Error("This CSV has too many columns.");
      cells.push(value.trim());
      value = "";
      closed = false;
      if (c !== ",") {
        if (cells.some(Boolean)) yield cells;
        cells = [];
        if (c === "\r" && input[i + 1] === "\n") i++;
      }
    } else if (c === '"' && !closed && !value) quoted = true;
    else if (c === '"' || closed) throw invalid;
    else value += c;
  }
  if (quoted) throw invalid;
}

function csvSource(input: string, add: (item: SavedItem | null) => void) {
  const rows = csv(input);
  const columns = rows.next().value?.map((column: string) => column.toLowerCase());
  if (!columns?.length || new Set(columns).size !== columns.length) throw new Error("Check the CSV column names.");
  const has = (...names: string[]) => names.every(name => columns.includes(name));
  let format: string;
  let convert: (r: Record<string, string>) => SavedItem;
  if (has("activity name", "activity type", "activity date")) {
    format = "Strava activities";
    convert = r => entry("activity", r["activity name"], [r["activity type"], r["activity date"]]);
  } else if (has("city") && (has("begin trip time") || has("begin_trip_time"))) {
    format = "Uber trips";
    convert = r => entry("trip", r.city, [r["begin trip time"] || r.begin_trip_time, r["product type"] || r.product_type]);
  } else if (has("title", "author")) {
    format = "Books";
    convert = r => entry("book", r.title, [r.author, r["exclusive shelf"], r["date read"]]);
  } else if (has("title") && (has("date") || has("start time")) && !has("kind")) {
    format = "Viewing history";
    convert = r => entry("film", r.title, [r.date || r["start time"]]);
  } else if (has("title", "url", "note") && !has("kind")) {
    format = "Saved places";
    convert = r => entry("place", r.title, [r.note, r.tags, r.comment], r.url);
  } else if (has("title")) {
    format = "Saved items";
    convert = r => entry(r.kind || (/^https:\/\/(www\.)?google\.com\/maps\//i.test(r.url) ? "place" : "idea"),
      r.title, [r.detail || r.note], r.url);
  } else throw new Error("Choose a supported export or a CSV with a Title column.");
  for (const cells of rows) {
    if (cells.length !== columns.length) { add(null); continue; }
    add(convert(Object.fromEntries(columns.map((name, i) => [name, cells[i]]))));
  }
  return format;
}

function jsonSource(data: unknown, add: (item: SavedItem | null) => void) {
  const root = row(data);
  if (root.type === "FeatureCollection" && Array.isArray(root.features)) {
    for (const feature of root.features) {
      const prop = row(row(feature).properties);
      const location = row(prop.location ?? prop.Location);
      add(entry("place", location.name || prop.Title || prop.name, [prop.Note, location.city], prop["Google Maps URL"] || prop.url));
    }
    return "Saved places";
  }
  if (root.title && root.photoTakenTime) {
    add(entry("photo", root.title, [row(root.photoTakenTime).formatted], root.url));
    return "Photo metadata";
  }
  const posts = root.saved_saved_media ?? root.saved_media;
  if (Array.isArray(posts)) {
    for (const post of posts) {
      const link = row(row(row(post).string_map_data)["Saved on"]);
      const href = text(link.href);
      if (!/^https:\/\/(www\.)?instagram\.com\//i.test(href)) { add(null); continue; }
      add(entry("post", text(row(post).title) || "Instagram post", [], href));
    }
    return "Instagram posts";
  }
  if (Array.isArray(data) && data.some(item => "trackName" in row(item) || "master_metadata_track_name" in row(item))) {
    for (const item of data) {
      const track = row(item);
      add(entry("music", track.trackName || track.master_metadata_track_name,
        [track.artistName || track.master_metadata_album_artist_name, text(track.endTime || track.ts).slice(0, 10)]));
    }
    return "Spotify tracks";
  }
  throw new Error("Choose saved places, photo metadata, saved posts or listening history JSON.");
}

// Only a small allowlist of fields survives parsing. No raw file, filenames,
// coordinates, profile IDs or playback telemetry are persisted.
export async function previewImport(file: File, existing: SavedItem[]): Promise<Preview> {
  if (file.size > maxBytes) throw new Error("Choose a file smaller than 5 MB.");
  if (!/\.(csv|json|geojson)$/i.test(file.name)) throw new Error("Unzip your export and choose one CSV or JSON file.");
  const raw = (await file.text()).replace(/^\uFEFF/, "");
  if (raw.includes("\uFFFD")) throw new Error("Save the file with UTF-8 encoding and try again.");
  const keys = new Set(existing.map(itemKey));
  const items: SavedItem[] = [];
  let skipped = 0;
  function add(item: SavedItem | null) {
    if (!item || keys.size >= capacity) { skipped++; return; }
    const result = savedItemSchema.safeParse(item);
    if (!result.success || keys.has(itemKey(result.data))) { skipped++; return; }
    keys.add(itemKey(result.data));
    items.push(result.data);
  }
  const format = /\.csv$/i.test(file.name) ? csvSource(raw, add) : jsonSource(JSON.parse(raw), add);
  if (!items.length) {
    if (existing.length >= capacity) throw new Error("Remove some saved items before importing another file.");
    throw new Error("No new items found. Check for duplicates, missing titles or invalid links.");
  }
  return { format, items, skipped };
}
