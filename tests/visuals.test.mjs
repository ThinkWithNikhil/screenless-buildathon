import spec from "../src/generated/spec.json" with { type: "json" };
import { sceneWidths } from "../src/lib/scene-width.ts";
import { visualExamples } from "../src/lib/visual-rules.ts";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import { createParser } from "@openuidev/lang-core";
import { buildSync } from "esbuild";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const { outputFiles } = buildSync({
  stdin: { contents: 'export * from "./src/lib/library"; export { difference } from "./src/lib/compare";',
    resolveDir: process.cwd() }, platform: "node", format: "cjs", jsx: "automatic",
  packages: "external", bundle: true, write: false,
});
const compiled = {};
// Use the same CJS context as the bundled library's streaming hooks.
const require = createRequire(import.meta.url);
const { Renderer } = require("@openuidev/react-lang");
compileFunction(outputFiles[0].text, ["module", "require"])(compiled, require);
const { library, Controls, difference } = compiled.exports;
const parser = createParser(library.toJSONSchema(), library.root);

function render(response, isStreaming = false, expected = [], controls = null) {
  const { meta } = parser.parse(response);
  assert.deepEqual(meta.errors.map(error => error.path), expected);
  assert.equal(meta.incomplete, isStreaming);
  return renderToStaticMarkup(createElement(Controls.Provider, { value: controls }, createElement(Renderer, {
    library, response, isStreaming, publishObservability: false,
  })));
}

const start = 'root = Col([Scene("append", null, "small"), Title("Bridge"), ' +
  'Spotlight("Links the two banks.", [{label:"Span",value:"90 m"}]';
const image = "https://images.example.org/bridge.jpg";
const source = "https://www.example.org/guide";
const profile = (src, url) => start + ', "' + src + '", "' + url + '", "Bridge at dawn")])';

test("a subject card renders its facts immediately and never requests a partial photo URL", () => {
  for (const html of [render(start + ")])"), render(start + ', "' + image, true),
    render(start + ', "' + image + '", "' + source, true)]) {
    assert.match(html, /Links the two banks/);
    assert.match(html, /<dt>Span<\/dt><dd>90 m<\/dd>/);
    assert.doesNotMatch(html, /<img|<a /);
  }
  const whole = render(profile(image, source));
  assert.ok(whole.includes('src="' + image + '"'));
  assert.ok(whole.includes('href="' + source + '"'));
  assert.match(whole, /alt="Bridge at dawn"/);
  assert.match(whole, /referrerPolicy="no-referrer"/i);
  assert.match(whole, /rel="noopener noreferrer"/);
});

test("unsafe or incomplete media pairs leave the useful text intact", () => {
  for (const value of ["//images.example.org/photo", "javascript:void(0)", "https://u:p@example.org/",
    "https://localhost/", "http://example.org/", "https://host.local/", "https://127.0.0.1/",
    "https://[::1]/", "https://example.org:8080/", "/api/private"]) {
    for (const html of [render(profile(value, source)), render(profile(image, value))]) {
      assert.doesNotMatch(html, /<img|<a /);
      assert.match(html, /90 m/);
    }
  }
});

test("timeline events are ordered, with a disclosure only when more detail is available", () => {
  const html = render('root = Col([Title("Day plan"), Sequence([' +
    '{label:"9 am",title:"Station",detail:"North exit"}, {label:"11 am",title:"Gallery"}])])');
  assert.match(html, /<ol class="sl-sequence">/);
  assert.match(html, /<summary>.*Station.*<\/summary><p>North exit<\/p>.*11 am.*Gallery/);
  assert.equal(html.match(/<details>/g)?.length, 1);
});

test("gallery photos wait for a complete address and keep the built-in Image layout", () => {
  const begin = 'root = Col([Image("';
  assert.doesNotMatch(render(begin + image, true, ["/alt"]), /<img/);
  assert.doesNotMatch(render(begin + 'https://localhost/photo", "Portrait")])'), /<img/);
  const ready = render(begin + image + '", "Bridge", 1.33)])');
  assert.match(ready, /openui-intelligent-photo/);
  assert.ok(ready.includes('src="' + image + '"'));
  assert.match(render(begin + 'data:image/svg+xml,%3Csvg%2F%3E", "Swatch")])'), /<img/);
});

test("compact facts use semantic symbols and old or unrelated labels keep their text", () => {
  const response = 'root = Col([Title("Airport express"), Spotlight("Travel by rail.", [' +
    '{label:"Travel time",value:"35 min",icon:"time"}, {label:"Location",value:"Station"}, ' +
    '{label:"Booking",value:"Optional"}])])';
  const html = render(response);
  assert.match(html, /<dl data-compact="3">/);
  assert.match(html, /lucide-clock-3" aria-hidden="true".*Travel time<\/dt><dd>35 min<\/dd>/);
  assert.match(html, /lucide-map-pin" aria-hidden="true".*Location<\/dt><dd>Station<\/dd>/);
  assert.match(html, /<dt>Booking<\/dt><dd>Optional<\/dd>/);
  const longer = render(response.replace("Optional", "Recommended several days in advance"));
  assert.doesNotMatch(longer, /data-compact/);
  assert.match(longer, /Recommended several days in advance/);
});

test("a partial or unknown symbol cannot hide a timeline entry or trigger network activity", () => {
  const partial = 'root = Col([Title("Rail journey"), Sequence([{label:"9 am",title:"Airport express",icon:"';
  const waiting = render(partial + "tra", true);
  assert.match(waiting, /<strong>Airport express<\/strong>/);
  assert.doesNotMatch(waiting, /sl-step-symbol/);
  const end = '", detail:"Board at the airport station."}, {label:"10 am",title:"Breakfast",icon:"food"}])])';
  const complete = render(partial + "train" + end);
  assert.match(complete, /lucide-train-front sl-step-symbol" aria-hidden="true"/);
  assert.match(complete, /<summary>.*Airport express.*<\/summary><p>Board at the airport station\.<\/p>/);
  assert.match(complete, /lucide-utensils sl-step-symbol" aria-hidden="true"/);
  const unknown = render(partial + image + end, false, ["/steps/0/icon"]);
  assert.match(unknown, /Airport express/);
  assert.doesNotMatch(unknown, /<img|images\.example\.org/);
});

test("agent examples give one explicit width per card and demonstrate every width in the production schema", () => {
  assert.deepEqual(spec.schema.$defs.Scene.properties.width.enum, sceneWidths);
  const widths = new Set();
  for (const text of visualExamples) {
    const program = text.slice(text.indexOf("root ="));
    const { meta, root } = parser.parse(program);
    assert.deepEqual(meta.errors, []);
    assert.equal(meta.incomplete, false);
    assert.deepEqual(meta.unresolved, []);
    assert.equal(root.typeName, "Col");
    const [scene, ...content] = root.props.children;
    assert.equal(scene.typeName, "Scene");
    assert.equal(scene.hasDynamicProps, false);
    assert.ok(!content.some(node => node.typeName === "Scene"));
    assert.ok(content.some(node => ["Readout", "Spotlight", "Sequence", "Chart", "Trend", "Compare", "PlanForm",
      "TimerProposal", "Mosaic", "TravelOptions", "Recipe", "PhotoStory"].includes(node.typeName)));
    widths.add(scene.props.width);
  }
  assert.deepEqual(widths, new Set(sceneWidths));
});

test("an itinerary can reveal a sourced photo without losing its text when media is incomplete", () => {
  const trip = (src, alt) => render('root = Col([Sequence([{label:"9 am", title:"Bridge", detail:"North bank", imageUrl:"' +
    src + '",pageUrl:"' + source + '"' + alt + '},{label:"10 am",title:"Park"}])])');
  const alt = ',alt:"Stone bridge"';
  assert.match(trip(image, alt), /<details [^>]*open="">.*North bank.*<img .*Stone bridge.*<\/details>/);
  for (const html of [trip(image, ""), trip("http://localhost/a", alt)]) {
    assert.match(html, /North bank/);
    assert.doesNotMatch(html, /<img|open=""/);
  }
});

test("only the first illustrated stop opens, with other stops in the same disclosure group", () => {
  const stops = ["Station", "Park", "Gallery"].map((title, index) =>
    `{label:"${index + 1}",title:"${title}",detail:"Walk"${index ? photoFields : ""}}`);
  const trip = render(`root = Col([Sequence([${stops.join(",")}])])`);
  const entries = Array.from(trip.matchAll(/<details name="([^"]+)"( open="")?>/g));
  assert.equal(entries.length, 3);
  assert.equal(new Set(entries.map(entry => entry[1])).size, 1);
  assert.deepEqual(entries.map(entry => !!entry[2]), [false, true, false]);
});

test("trend starts at the latest measurement and handles flat or negative readings", () => {
  for (const a of [-3, 0]) {
    const html = render('root = Col([Trend("°C", [{label:"Mon",value:' + a +
      '},{label:"Tue",value:0},{label:"Wed",value:0}])])');
    assert.match(html, /aria-valuetext="Wed, 0 °C"/);
    assert.match(html, /type="range"/);
    assert.doesNotMatch(html, /NaN|Infinity/);
  }
});

const compare = (rows, left = "", right = "") => 'root = Col([Compare({name:"East"' + left +
  '},{name:"West"' + right + '},[' + rows + '])])';
const measure = '{label:"Fare",left:45,right:180,unit:"₹"}';
const photoFields = ',imageUrl:"' + image + '",pageUrl:"' + source + '",alt:"Stone bridge"';

test("only comparable numeric pairs offer a baseline and signed, unit-aware differences", () => {
  const html = render(compare(measure));
  assert.match(html, /Use East as baseline.*Use West as baseline/);
  assert.doesNotMatch(html, /sl-delta/);
  for (const pair of ['left:0,right:0', 'left:"From 20",right:30', 'left:"10",right:"20"']) {
    assert.doesNotMatch(render(compare(`{label:"Fare",${pair}}`)), /sl-baseline|sl-delta/);
  }
  assert.equal(difference(45, 180, "₹"), "−₹135");
  assert.equal(difference(180, 45, "₹"), "+₹135");
  assert.equal(difference(0.3, 0.2, "km"), "+0.1 km");
  assert.equal(difference(80, 90, "%"), "−10 pp");
  assert.equal(difference(-3, -5, "°C"), "+2°C");
  assert.equal(difference(Number.MAX_VALUE, -Number.MAX_VALUE), undefined);
  assert.equal(difference("From 10", 15), undefined);
});

test("comparisons use a shared scale, retain text alternatives, and filter only mixed sets", () => {
  const html = render(compare(measure + ',{label:"Stop",left:"Market",right:"Market"}'));
  assert.match(html, /aria-label="East versus West"/);
  assert.match(html, /scope="col".*East.*scope="col".*West/);
  assert.match(html, /scope="rowgroup".*Fare.*₹45.*width:25%.*₹180.*width:100%/);
  assert.match(html, /aria-pressed="false".*Differences only/);
  assert.equal(html.match(/Market/g).length, 2);
  assert.doesNotMatch(render(compare(measure)), /Differences only/);
  assert.doesNotMatch(render(compare('{label:"Cost",left:0,right:0,unit:"USD"}')), /width:|NaN|Infinity/);
  assert.doesNotMatch(render(compare('{label:"Low",left:-2,right:5,unit:"°C"}')), /width:|NaN|Infinity/);
  assert.doesNotMatch(render(compare('{label:"High",left:12,right:14,unit:"°C"}')), /width:/);
  assert.match(render(compare('{label:"Time",left:"35 min",right:"Unknown"}')), /35 min.*Unknown/);
  assert.match(render(compare('{label:"Price",left:125000,right:210000,unit:"₹"}')), /₹1,25,000.*₹2,10,000/);
});

test("comparisons keep both titles aligned when a photo is missing or unsafe", () => {
  const paired = render(compare(measure, photoFields, photoFields));
  assert.equal(paired.match(/<img /g).length, 2);
  assert.equal(paired.match(/noopener noreferrer/g).length, 2);
  for (const other of ["", photoFields.replace(image, "https://localhost/portrait.jpg")]) {
    const html = render(compare(measure, photoFields, other));
    assert.match(html, /East.*West.*₹45.*₹180/);
    assert.doesNotMatch(html, /<img |href=/);
  }
  const preview = render(compare(measure, photoFields, photoFields).split("180")[0], true);
  assert.match(preview, /East.*West/);
  assert.doesNotMatch(preview, /<img |href=|width:/);
});

test("a public place can show its source photo without changing the saved record", () => {
  const picked = [];
  const controls = { pick(data) {
    picked.push(data);
    return createElement("section", null, data.title);
  } };
  const place = 'root = Col([PersonalPick("place", "Bridge", "North bank", "Bridge, Pune"';
  const withPhoto = place + ', null, {' + photoFields.slice(1) + '})])';
  assert.match(render(place + ')])', false, [], controls), /<section>Bridge<\/section>/);
  assert.match(render(withPhoto, false, [], controls), /<img .*Stone bridge.*<section>Bridge<\/section>/);
  const invalid = render(withPhoto.replace(source, "https://127.0.0.1/"), false, [], controls);
  assert.match(invalid, /<section>Bridge<\/section>/);
  assert.doesNotMatch(invalid, /<img |href=/);
  assert.equal(picked.length, 3);
  assert.deepEqual(picked[0], picked[1]);
  assert.deepEqual(picked[0], picked[2]);
  assert.ok(!("photo" in picked[1]));
  for (const kind of ["music", "food", "book", "film", "video", "plan"]) {
    const media = render(withPhoto.replace('"place"', JSON.stringify(kind)), false, [], controls);
    assert.ok(media.includes('data-kind="' + kind + '"'));
    assert.match(media, /<img .*Stone bridge.*aria-haspopup="dialog".*Photo source · example.org/);
    assert.ok(!("photo" in picked.at(-1)));
  }
  for (const kind of ["idea", "grocery"]) {
    const personal = render(withPhoto.replace('"place"', JSON.stringify(kind)), false, [], controls);
    assert.doesNotMatch(personal, /<img |href=|sl-photo-open/);
  }
});

const stops = ['Garden & Lake, Pune', 'पर्वती, पुणे', 'City Museum, Pune'];
const journey = (places) => 'root = Col([Sequence([' + places.map((place, index) =>
  '{label:"' + (index + 1) + ' pm",title:"Stop ' + (index + 1) + '"' +
  (place ? ',place:' + JSON.stringify(place) : "") + '}').join(",") + '])])';

test("itineraries encode public stop names and preserve the exact order in Maps", () => {
  const html = render(journey(stops));
  const links = Array.from(html.matchAll(/href="([^"]+)"/g), match => new URL(match[1].replaceAll("&amp;", "&")));
  assert.equal(links.length, 4);
  assert.deepEqual(links.slice(0, 3).map(a => a.searchParams.get("query")), stops);
  const route = links.at(-1);
  assert.equal(route.origin + route.pathname, "https://www.google.com/maps/dir/");
  assert.deepEqual(["origin", "waypoints", "destination"].map(key => route.searchParams.get(key)), stops);
  assert.equal(html.match(/noopener noreferrer/g).length, 4);
});

test("a partial, omitted or questionable stop never silently changes the route", () => {
  for (const value of ["", "Park", "javascript:bad, City", "x@y.com, City", "A|B, City", "A, 123",
    "https://example.org, City", "//example.org, City", "079-99999999, City"]) {
    const html = render(journey([stops[0], value, stops[2]]));
    assert.match(html, /Stop 1.*Stop 2.*Stop 3/);
    assert.doesNotMatch(html, /maps\/dir|Route in Maps/);
    assert.equal(html.match(/maps\/search/g).length, 2);
  }
  const partial = journey(stops).split("Museum")[0];
  const preview = render(partial, true);
  assert.match(preview, /Stop 1.*Stop 2/);
  assert.doesNotMatch(preview, /href=|<img/);
});

const flight = 'root = Col([Title("This weekend"), TravelOptions("flight", "BLR", "BOM", [' +
  '{label:"Saturday",detail:"Direct",fare:"From ₹5,840",url:"';

test("travel shows a single shared route, preserving starting prices and each option's source", () => {
  const html = render(flight + source + '"},{label:"Sunday",fare:"From ₹6,772"}], "1h 40m–2h 10m")])');
  assert.match(html, /data-codes="true".*BLR.*lucide-plane.*1h 40m–2h 10m.*BOM/);
  assert.equal(html.match(/<a /g)?.length, 1);
  assert.ok(html.includes('href="' + source + '"'));
  assert.match(html, /Saturday.*Direct.*From ₹5,840.*<\/button>.*<a .*rel="noopener noreferrer".*<\/a>.*Sunday.*From ₹6,772/);
  assert.equal(html.match(/aria-pressed="false"/g)?.length, 2);
  assert.match(html, /aria-label="Source for Saturday on www.example.org"/);
  for (const mode of ["bus", "train"]) {
    const ride = render('root = Col([TravelOptions("' + mode + '", "Pune", "Nashik", [{label:"Monday",detail:"10 am"}])])');
    assert.match(ride, /data-codes="false".*Pune.*Nashik.*Monday.*10 am/);
    assert.doesNotMatch(ride, /href=|lucide-plane|₹|From |aria-pressed/);
  }
});

test("unsafe or incomplete travel sources cannot become links or suppress a quote", () => {
  for (const html of [render(flight + source, true), render(flight + 'https://localhost/x"}])])'),
    render(flight + 'javascript:bad"}])])')]) {
    assert.doesNotMatch(html, /href=|localhost|javascript:bad/);
    assert.match(html, /Saturday.*From ₹5,840/);
  }
});

const guide = 'root = Col([Title("చికెన్ కర్రీ"), Recipe("35 min", "4 servings", ' +
  '["1 onion","2 tbsp oil"], ["Chop the onion.","Heat the oil."]';
test("the recipe uses native ingredient disclosure and individually checkable ordered steps", () => {
  const html = render(guide + ')])');
  assert.match(html, /35 min.*4 servings.*<details.*<summary>.*Ingredients.*<ul>.*1 onion.*2 tbsp oil/s);
  assert.equal(html.match(/aria-pressed="false"/g)?.length, 2);
  assert.equal(html.match(/role="checkbox" aria-checked="false"/g)?.length, 2);
  assert.match(html, /<ol.*Chop the onion.*Heat the oil/s);
  const bare = render(guide.replace('"35 min", "4 servings"', 'null, null') + ')])');
  assert.match(bare, /Ingredients.*Heat the oil/s);
  assert.doesNotMatch(bare, /sl-recipe-meta|<img|<a /);
});

test("an optional recipe photo never replaces instructions or requests a partial URL", () => {
  const start = guide + ', {imageUrl:"' + image + '", pageUrl:"';
  const suffix = '", alt:"Chicken curry"}' + ')])';
  const withPhoto = render(start + source + suffix);
  assert.ok(withPhoto.includes('src="' + image + '"'));
  assert.ok(withPhoto.includes('href="' + source + '"'));
  assert.match(withPhoto, /Chicken curry.*Heat the oil/s);
  for (const html of [render(start + source, true), render(start + 'http://example.org/' + suffix),
    render(start + source + '"})])')]) {
    assert.match(html, /Chop the onion.*Heat the oil/s);
    assert.doesNotMatch(html, /<img|href=/);
  }
  const malformed = render(guide.replace('"Heat the oil."', '""') + ')])');
  assert.match(malformed, /recipe is incomplete/);
  assert.doesNotMatch(malformed, /Chop the onion/);
});

test("a single readout preserves zero, units and user-supplied precision and adapts to longer answers", () => {
  const zero = render('root = Col([Readout(0)])');
  assert.match(zero, /data-size="large".*<bdi>0<\/bdi>/);
  assert.doesNotMatch(zero, /<figcaption|<svg/);
  const conversion = render('root = Col([Readout("30.48 cm","1 inch = 2.54 cm","size")])');
  assert.match(conversion, /30.48 cm.*<figcaption>.*lucide-ruler.*1 inch = 2.54 cm/);
  const precise = render('root = Col([Readout("0.12345678901234567 kg",null,"weight")])');
  assert.match(precise, /data-size="medium".*0.12345678901234567 kg.*lucide-weight/);
  assert.doesNotMatch(precise, /<figcaption/);
  const long = render('root = Col([Readout("University of Technology Sydney")])');
  assert.match(long, /data-size="small".*University of Technology Sydney/);
  const safe = render('root = Col([Readout("Osaka",null,"https://bad.example.org/")])', false, ["/icon"]);
  assert.match(safe, /Osaka/);
  assert.doesNotMatch(safe, /bad\.example|<svg|<img/);
});

test("the ingredient heading follows the recipe language with or without a photo", () => {
  const localized = render(guide + ', null, "కావలసినవి")])');
  assert.match(localized, /కావలసినవి <small>2/);
  assert.doesNotMatch(localized, /Ingredients|<img/);
  const photo = render(guide + ', {imageUrl:"' + image + '",pageUrl:"' + source + '",alt:"కర్రీ"}, "కావలసినవి")])');
  assert.match(photo, /<img .*కర్రీ.*కావలసినవి/);
});

test("photo story selects a single image and excludes unrelated URLs", () => {
  const pictures = [
    { imageUrl: image, pageUrl: source, alt: "Old bridge", caption: "The crossing" },
    { imageUrl: "https://images.example.org/second.jpg", pageUrl: source, alt: "River", caption: "Water" },
    { imageUrl: "https://host.local/secret.jpg", pageUrl: source, alt: "Invalid" },
  ];
  const program = 'root = Col([Title("Views"), PhotoStory(' + JSON.stringify(pictures) + ')])';
  const first = render(program);
  assert.match(first, /sl-story.*src="https:\/\/images.example.org\/bridge.jpg".*The crossing/);
  assert.doesNotMatch(first, /second\.jpg|host\.local|Invalid/);
  assert.equal(first.match(/aria-pressed=/g)?.length, 2);
  assert.match(first, /aria-pressed="true"[^>]*aria-label="1 · Old bridge"/);
  assert.match(first, /aria-pressed="false"[^>]*aria-label="2 · River"/);
});

test("an unresolved photo story shows a truthful fallback without requesting its aliases", () => {
  const html = render('root = Col([Title("Pictures"), PhotoStory([{imageUrl:"photo:1",alt:"Sky"}])])');
  assert.match(html, /No verified photo was available/);
  assert.doesNotMatch(html, /<img |<a |<button /);
});

test("public topic proposals require the host's review control and stay inert until complete", () => {
  const seen = [];
  const host = { watch(topic, cadence) { seen.push({topic, cadence}); return "Review settings"; } };
  const valid = 'root = Col([WatchTopic("సంగీతం", "weekends")])';
  assert.doesNotMatch(render(valid), /Review settings/);
  assert.doesNotMatch(render('root = Col([WatchTopic("సంగీ', true, ["/cadence"], host), /Review settings/);
  for (const invalid of ["https://example.com", "one,two", "1024", "user@example.com", "a".repeat(53)]) {
    const program = valid.replace("సంగీతం", invalid);
    const errors = parser.parse(program).meta.errors.map(error => error.path);
    assert.doesNotMatch(render(program, false, errors, host), /Review settings/);
  }
  assert.deepEqual(seen, []);
  assert.match(render(valid, false, [], host), /Review settings/);
  assert.deepEqual(seen, [{topic: "సంగీతం", cadence: "weekends"}]);
});
