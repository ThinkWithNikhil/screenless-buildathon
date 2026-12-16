import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readListeningHistory, spotifyLink } from "../src/connections/listening-history.ts";

const standard = { artistName: "The Quartet", trackName: "Dawn", endTime: "2026-02-03 04:05", msPlayed: 73000 };
const id = "0123456789abcdefghijkl";
const exportFile = rows => new File(["\uFEFF" + JSON.stringify(rows)], "music.JSON");

test("standard history merges repeat listens and ignores duplicate exports, skipped entries and podcasts", async () => {
  const summary = await readListeningHistory(exportFile([
    standard, standard, { ...standard, trackName: " DAWN ", artistName: "the quartet", msPlayed: 21000 },
    { ...standard, trackName: "Dusk" }, { ...standard, artistName: "The Duo" },
    { ...standard, trackName: "Never played", msPlayed: 0 },
    { ...standard, trackName: "Corrupt", msPlayed: -1 },
    { episodeName: "Episode", msPlayed: 120000 }, null,
  ]));
  assert.equal(summary.songs, 3);
  assert.equal(summary.plays, 4);
  assert.deepEqual(summary.tracks[0], { name: "Dawn", artist: "The Quartet", plays: 2 });
  assert.deepEqual(summary.artists, [{ name: "The Quartet", plays: 3 }, { name: "The Duo", plays: 1 }]);
  assert.equal(spotifyLink(summary.tracks[0]), "https://open.spotify.com/search/Dawn%20The%20Quartet");
});

test("extended history keeps only a small, safe recap and discards personal playback fields", async () => {
  const row = {
    ts: "2024-01-01T11:22:33Z", ms_played: 30000, username: "private-data",
    ip_addr: "192.0.2.0", platform: "private-platform", reason_end: "private-reason",
  };
  const rows = Array.from({ length: 5 }, (_, i) => ({
    ...row, master_metadata_album_artist_name: "Band " + i,
    master_metadata_track_name: "Song " + i, spotify_track_uri: i === 0 ? "spotify:track:" + id : "https://invalid.test/",
  }));
  const summary = await readListeningHistory(exportFile(rows));
  assert.equal(summary.songs, 5);
  assert.equal(summary.artists.length, 3);
  assert.equal(summary.tracks.length, 3);
  assert.doesNotMatch(JSON.stringify(summary), /invalid|private|192\.0|2024|Band 4|Song 4/);
  assert.equal(spotifyLink(summary.tracks[0]), "https://open.spotify.com/track/" + id);
  assert.equal(spotifyLink(summary.tracks[1]), "https://open.spotify.com/search/Song%201%20Band%201");
});

test("untrusted names and IDs cannot choose a destination or inject URL parameters", async () => {
  const summary = await readListeningHistory(exportFile([
    { ...standard, trackName: "Who?#", artistName: "/a&b" },
    { ...standard, trackName: "Bad\u202Ename" }, { ...standard, artistName: "\ud800" },
  ]));
  assert.equal(summary.songs, 1);
  const href = spotifyLink({ ...summary.tracks[0], id: "../evil.test" });
  assert.equal(href, "https://open.spotify.com/search/Who%3F%23%20%2Fa%26b");
});

test("rejects wrong, empty, oversized, or malformed files with no raw data in the error", async () => {
  await assert.rejects(readListeningHistory(new File([""], "history.zip")), /Unzip/);
  await assert.rejects(readListeningHistory({ name: "history.json", size: 13 * 1024 * 1024 }), /12 MB/);
  await assert.rejects(readListeningHistory(exportFile(Array(50001).fill(null))), /50,000/);
  await assert.rejects(readListeningHistory(exportFile({ items: [standard] })), /history JSON/);
  await assert.rejects(readListeningHistory(exportFile([])), /No songs/);
  await assert.rejects(readListeningHistory(new File(["PRIVATE"], "file.json")), error => {
    assert.doesNotMatch(error.message, /PRIVATE/);
    return /JSON/.test(error.message);
  });
});

test("the gallery offers a local JSON picker and explains when the recap is cleared", () => {
  const { outputFiles } = buildSync({
    entryPoints: ["src/connections/spotify-history.tsx"], format: "cjs", jsx: "automatic", platform: "node",
    packages: "external", bundle: true, write: false, outfile: "spotify-test.cjs",
  });
  const compiled = {};
  compileFunction(outputFiles[0].text, ["module", "require"])(compiled, createRequire(import.meta.url));
  const html = renderToStaticMarkup(createElement(compiled.exports.SpotifyHistory));
  assert.match(html, /type="file"/);
  assert.match(html, /accept=".json,application\/json"/);
  assert.match(html, /Choose history file/);
  assert.match(html, /stays on this device/);
  assert.match(html, /clears the recap/);
  assert.doesNotMatch(html, /href=|<img|<form/);
});
