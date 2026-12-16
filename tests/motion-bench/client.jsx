// Only the network and speech recognizer are simulated. No test routes ship in Next.
/* global __LIVE_EMBEDS__ */
import { LaunchFrame } from "../../src/app/launch";
import { planPrefix } from "../../src/lib/plan-state";
import { createRoot } from "react-dom/client";
import "../../src/app/globals.css";
import "@openuidev/react-ui/styles/index.css";
import { LaunchWorkspace } from "../../src/app/launch-workspace";
import { preferenceKey, readPreferences } from "../../src/screen/preferences";
import "../../src/app/screen.css";

const flags = new URLSearchParams(location.search || location.hash.slice(1));
const flow = flags.has("flow");
const mic = flags.has("mic");
let timing;

// Exercise the browser's own MediaRecorder. The oscillator only feeds a stream,
// never the speakers. The app owns the track and must stop it on every exit.
const capture = { tracks: [], uploads: 0, result: "idle" };
async function syntheticMic() {
  if (flags.has("denied")) throw new DOMException("Test denial", "NotAllowedError");
  const audio = new AudioContext();
  const { stream } = makeTone(audio);
  capture.tracks = stream.getAudioTracks();
  capture.result = "recording";
  // Calling MediaStreamTrack.stop() doesn't dispatch an ended event.
  const cleanup = setInterval(() => {
    if (stream.active) return;
    clearInterval(cleanup);
    void audio.close();
  }, 100);
  try {
    await audio.resume();
    return stream;
  } catch (error) {
    stream.getTracks().forEach(track => track.stop());
    throw error;
  }
}

function makeTone(audio) {
  const destination = audio.createMediaStreamDestination();
  const tone = audio.createOscillator();
  const envelope = audio.createGain();
  tone.frequency.value = 185;
  // Four soft pulses per second give the live meter a varying speech-like level.
  envelope.gain.value = .15;
  const pulse = audio.createOscillator();
  pulse.frequency.value = 4;
  const depth = audio.createGain();
  depth.gain.value = .14;
  pulse.connect(depth).connect(envelope.gain);
  tone.connect(envelope).connect(destination);
  pulse.start();
  tone.start();
  return destination;
}

async function transcribe({ body, headers, method, signal }, owner) {
  capture.uploads++;
  const request = new Headers(headers);
  const media = request.get("content-type") || body?.type || "";
  capture.result = media + " " + (body?.size || 0) + " bytes";
  if (method !== "POST" || request.get("x-screenless-owner") !== owner ||
      !(body instanceof Blob) || !body.size || body.type !== media || !/^audio\/(webm|mp4|ogg)(;|$)/i.test(media)) {
    capture.result += " invalid upload";
    return Response.json({ error: "Invalid test capture" }, { status: 400 });
  }
  signal?.throwIfAborted();
  const wait = Math.max(0, Math.min(60000, Number(flags.get("wait")) || 0));
  if (wait) {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", abort);
        resolve();
      }, wait);
      function abort() {
        clearTimeout(timer);
        capture.result += " aborted";
        reject(signal.reason);
      }
      signal?.addEventListener("abort", abort, { once: true });
    });
  }
  signal?.throwIfAborted();
  const status = flags.has("fail") ? 502 : 200;
  capture.result += " HTTP " + status;
  return Response.json(status === 200 ? { text: "Open settings" } : { error: "Transcription unavailable" }, { status });
}

// A single conversation. Each release exercises the production parser, placement
// and renderer, including disclosure rows, editable state and an in-place update.
const tokyo = [
  'root = Col([Scene("append", null, "small"), Title("Tokyo on foot"), Spotlight("Start among the wooden shopfronts of Yanaka and walk east to the lanterns of Asakusa.", [{label:"Start",value:"Nippori Station"}, {label:"Finish",value:"Sumida River"}, {label:"Allow",value:"4 hours"}])], 3)',
  'root = Col([Scene("append", null, "medium"), Title("An afternoon in Tokyo"), Sequence([' +
    '{label:"1:00 pm",title:"Yanaka Ginza",icon:"shop",detail:"Walk down the steps from Nippori and stop for a warm croquette."},' +
    '{label:"2:00 pm",title:"Ueno Park",icon:"park",detail:"Take the path past the museums for a quiet break under the trees."},' +
    '{label:"3:30 pm",title:"Kappabashi",icon:"shop",detail:"Browse the ceramic bowls and handmade chopsticks on Kitchen Town Street."},' +
    '{label:"4:30 pm",title:"Sensō-ji at dusk",icon:"landmark",detail:"From the temple, head to the river for a view across the water."}])], 3)',
  'root = Col([Scene("append", null, "small"), Title("Before you leave"), Checkbox($map, "Save the offline map"), Checkbox($camera, "Charge the camera"), Checkbox($cash, "Bring cash for snacks")], 4)\n$map = true\n$camera = false\n$cash = false',
  'root = Col([Scene("replace", 2, "wide"), Title("A shorter walk"), Sequence([' +
    '{label:"3:30 pm",title:"Kappabashi",icon:"shop",detail:"Start near Tawaramachi Station and browse the kitchen shops."},' +
    '{label:"4:15 pm",title:"Sensō-ji",icon:"landmark",detail:"Follow the lanterns toward the temple."},' +
    '{label:"5:00 pm",title:"Sumida River",icon:"finish",detail:"End at the riverside, a short walk from Asakusa Station."}])], 3)',
];

function seedHome(owner, heading, id, count) {
  const set = (area, value) => localStorage.setItem("screenless:" + area + ":v1:" + owner, JSON.stringify(value));
  set("spaces", [{ id, heading, count }]);
  set("saved", { sharing: false, items: [
    { title: "Jimbocho bookshops", kind: "Place" }, { title: "Perfect Days", kind: "Film" },
    { title: "Tokyo Ueno Station", kind: "Book" },
  ] });
  set("timers", [{ id: crypto.randomUUID(), name: "Reading", durationSeconds: 1500, status: "running",
    deadline: Date.now() + 1082000, pausedMs: 0 }]);
  localStorage.setItem(preferenceKey(owner), JSON.stringify({ ...readPreferences(null),
    personalContext: { city: "Tokyo", likes: "", preferences: "" },
  }));
}

function forecast() {
  const now = Date.now();
  const tokyoTime = now + 9 * 3600000;
  return {
    place: "Tokyo", timezone: "Asia/Tokyo", temperature_c: 16, conditions: "partly cloudy",
    time_utc: new Date(now).toISOString().slice(0, 16), time_local: new Date(tokyoTime).toISOString().slice(0, 16),
    forecast: [17, 18, 15, 16, 13, 16, 17].map((high, i) => ({
      date: new Date(tokyoTime + i * 86400000).toISOString().slice(0, 10),
      high_c: high, low_c: high - 7,
      precipitation_probability_max_pct: [70, 20, 30, 30, 20, 25, 10][new Date(tokyoTime + i * 86400000).getUTCDay()],
      conditions: ["partly cloudy", "clear", "rain", "overcast", "rain", "clear", "clear"][i],
    })),
  };
}

// Match the reported board dimensions with real library components, including
// five portrait-sized carousel items. Geometric swatches keep media offline.
function programs(count, long, special) {
  if (special === "table") return [
    'root = Col([Scene("append", null, "wide"), Title("Viewing report"), Table(["Series", "Episodes", "Views", "Hours", "Replays", "Rating"], [["WednesdayNightTelevisionCollection", 24, 1000000, 425000, 28756, 4.8], ["Weekend movies", 12, 560000, 285000, 13450, 4.7]])], 3)',
  ];
  const cast = [
    ["Johnny Galecki", "Leonard Hofstadter", "#70564e"],
    ["Jim Parsons", "Sheldon Cooper", "#36536d"],
    ["Kaley Cuoco", "Penny", "#837450"],
    ["Kunal Nayyar", "Raj Koothrappali", "#415a54"],
    ["Simon Helberg", "Howard Wolowitz", "#655879"],
  ].map(([name, role, fill]) => {
    const shape = '<svg xmlns="http://www.w3.org/2000/svg" width="180" height="216"><rect width="180" height="216" fill="' +
      fill + '"/><circle cx="90" cy="108" r="52" fill="white" opacity=".18"/></svg>';
    const image = "data:image/svg+xml," + encodeURIComponent(shape);
    return `Card([Image("${image}", "Test portrait", 0.84, "md"), Title("${name}"), Text("${role}", "sm", "secondary"), Link("Wikipedia", "https://example.invalid/")], "outline", 3, 3)`;
  });
  const results = [
    'root = Col([Scene("append", null, "small"), Title("The Big Bang Theory"), Row([Badge("Sitcom"), Badge("CBS"), Badge("12 Seasons")], 2, "center", "start", true), Text("The Big Bang Theory premiered on September 24, 2007, and ran for 279 episodes."), Row([Text("Premiere", "sm", "secondary"), Text("September 24, 2007")], 2, "center", "between"), Row([Text("Series finale", "sm", "secondary"), Text("May 16, 2019")], 2, "center", "between"), Row([Text("Creators", "sm", "secondary"), Text("Chuck Lorre, Bill Prady")], 2, "center", "between")], 4)',
    `root = Col([Scene("append", null, "wide"), Title("Main cast"), Carousel([${cast.join(", ")}], 200, 3)], 4)`,
    'root = Col([Scene("append", null, "small"), Title("Jim Parsons"), Row([Badge("Actor"), Badge("4x Emmy Winner", "success"), Badge("Golden Globe", "purple")], 2, "center", "start", true), Text("American actor best known for playing Sheldon Cooper on The Big Bang Theory, a role that earned him four Primetime Emmy Awards and a Golden Globe."), Divider(), Text("Other work"), Text("Stage performances, film and narration.")], 4)',
    'root = Col([Scene("append", null, "small"), Title("Watch list"), Checkbox($pilot, "Pilot"), Checkbox($finale, "Series finale")], 3)\n$pilot = true\n$finale = false',
    'root = Col([Scene("append", null, "medium"), Title("Viewing time"), Slider($count, 1, 12, 1, "Episodes"), Text("Allow a few minutes for breaks between episodes.")], 3)\n$count = 3',
    'root = Col([Scene("append", null, "small"), Title("Take a break"), TimerProposal("Intermission", 600)])',
  ];
  if (special === "gallery") return [results[1]];
  results.length = count;
  if (long) {
    const paragraphs = Array.from({ length: 14 }, (_, i) =>
      `Title("Chapter ${i + 1}", "sm"), Text("These notes cover a scene in detail. Read the dialogue, compare how the cast uses timing and gestures, and return to the list of episodes to choose the next scene.")`);
    results[count - 1] = `root = Col([Scene("append", null, "wide"), Title("Viewing notes"), ${paragraphs.join(", ")}, Text("End of notes")], 3)`;
  }
  return results;
}

function mount() {
  try { localStorage.getItem("motionThreads"); }
  catch {
    const storage = new Map();
    Object.defineProperty(window, "localStorage", { value: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key),
    } });
  }
  const count = Math.max(1, Math.min(6, parseInt(flags.get("layout"), 10) || 3));
  const special = ["table", "gallery"].find(name => flags.has(name));
  const layout = flags.has("layout") || flags.has("long") || special;
  const gallery = flags.has("apps");
  const richHome = flags.get("home") === "6";
  const related = flags.get("home") === "related";
  const weekend = flags.get("home") === "weekend";
  const emptyHome = ["0","idea","offline","weekend"].includes(flags.get("home"));
  const accounts = gallery || related || richHome || flags.has("event");
  const pane = flags.get("pane");
  // Never let a matrix frame reset another frame, or the existing motion test.
  const surface = ["watch", "story", "photo", "journey", "readout", "sizing", "planner", "revise", "movie", "reader", "links", "map"].find(name => flags.has(name));
  const owner = "motion-test" + (surface ? "-" + surface : "") + (layout ? "-board-" + (special || count) + (flags.has("long") ? "-long" : "") : "")
    + (flow ? "-tokyo" : "") + (gallery ? "-gallery" : flags.has("home") ? "-home-" + flags.get("home") : "")
    + (flags.has("compare") ? "-compare" : "") + (flags.has("memories") ? "-memories" : "")
    + (mic ? "-mic" : "") + (pane ? "-pane-" + pane : "");
  const threadKey = owner === "motion-test" ? "motionThreads" : owner + "-threads";
  const key = "screenless:workspace:v1:" + owner;
  const space = flow || related ? "tokyo" : "island";
  const routeCard = 'root = Col([Scene("append", null, "small"), Title("Friday walk"), Checkbox($bag, "Bring the camera"), Checkbox($pass, "Pack the rail pass")])\n$bag = false\n$pass = false';
  const demo = {
    readout: ['root = Col([Scene("append", null, "small"), Title("Marathon pace"), Readout("4:59 / km", "For a finish in 3 h 30 min", "time")])'],
    journey: [
      'root = Col([Scene("append", null, "medium"), Title("చపాతీ చికెన్ కర్రీ"), Recipe("35–45 నిమిషాలు", "4 మందికి", ["500 గ్రా చికెన్", "2 ఉల్లిపాయలు", "2 టమాటాలు", "అల్లం వెల్లుల్లి పేస్ట్", "కారం", "గరం మసాలా"], ["ఉల్లిపాయలు, అల్లం వెల్లుల్లి, కారం వేసి వేయించండి.", "చికెన్ ముక్కలు వేసి రంగు మారే వరకు వేయించండి.", "టమాటాలు, కొద్దిగా నీళ్లు వేసి మూత పెట్టి పూర్తిగా ఉడికించండి.", "చివరగా గరం మసాలా వేసి కలపండి."], null, "కావలసినవి")])',
      'root = Col([Scene("append", null, "medium"), Title("Bengaluru to Mumbai"), TravelOptions("flight", "BLR", "BOM", [{label:"Sat, 26 Dec",detail:"IndiGo · 06:30 · Nonstop",fare:"₹5,840"},{label:"Sun, 27 Dec",detail:"Air India · 10:20 · Nonstop",fare:"₹6,772"}], "1h 40m")])',
    ],
    sizing: [routeCard, 'root = Col([Scene("append", null, "medium"), Title("A morning in Tokyo"), Sequence([{label:"9 am",title:"Ueno Park",icon:"park",detail:"Start by the pond, then follow the cherry trees."},{label:"10 am",title:"Tokyo National Museum",icon:"landmark",detail:"Enter through the main gate at the end of the path."}])])'],
    planner: ['root = Col([Scene("append", null, "medium"), PlanForm("A weekend in Tokyo", [{label:"How should the day feel?",options:["Unhurried","Packed with stops"]},{label:"Where should we start?",options:["A quiet garden","A local market","A museum"]}])])'],
    revise: [routeCard, tokyo[0]],
    movie: ['root = Col([Scene("append", null, "wide"), Video("https://www.youtube.com/watch?v=M7lc1UVf-VE", "YouTube player demo")])'],
    reader: ['root = Col([Scene("append", null, "wide"), WebPage("https://en.wikipedia.org/wiki/Tokyo", "Tokyo")])'],
    links: ['root = Col([Scene("append", null, "medium"), Title("Sources"), Link("Tokyo", "https://en.wikipedia.org/wiki/Tokyo"), Link("YouTube player demo", "https://www.youtube.com/watch?v=M7lc1UVf-VE"), Link("Python documentation", "https://docs.python.org/3/tutorial/index.html")])'],
    map: ['root = Col([Scene("append", null, "wide"), WebPage("https://www.openstreetmap.org/#map=15/35.714/139.774", "Ueno Park")])'],
  };
  // NASA Apollo photographs, public domain. Remote images remain blocked
  // unless this synthetic workspace is built with --live-embeds.
  const apollo = [
    ["5/5c/Earth-moon.jpg", "Earth above the lunar horizon", "Earthrise · William Anders, Apollo 8, NASA · 1968"],
    ["c/cb/The_Blue_Marble_(remastered).jpg", "Earth from the coast of Africa to Antarctica", "The Blue Marble · Apollo 17 crew, NASA · 1972"],
  ].map(([file, alt, caption]) => {
    const name = file.split("/").at(-1);
    const imageUrl = "https://upload.wikimedia.org/wikipedia/commons/" + file;
    return { alt, caption, imageUrl, thumbnailUrl: imageUrl, pageUrl: "https://commons.wikimedia.org/wiki/File:" + name };
  });
  demo.watch = ['root = Col([Scene("append",null,"medium"), WatchTopic("Interaction design", "weekends")])'];
  demo.story = ['root = Col([Scene("append",null,"medium"), Title("Earth from Apollo"), PhotoStory(' + JSON.stringify(apollo) + ')])'];
  // AthulKumar, Chicken curry Kerala Style (CC BY-SA 4.0). Only the optional
  // --live-embeds bench may load it. https://creativecommons.org/licenses/by-sa/4.0/
  const curry = "https://upload.wikimedia.org/wikipedia/commons/6/6e/Chicken_curry_Kerala_Style.jpg";
  demo.photo = [demo.journey[0].replace(', null, "కావలసినవి"', ', ' + JSON.stringify({
    imageUrl: flags.has("backup") ? "https://unavailable.example.org/curry.jpg" : curry,
    thumbnailUrl: flags.has("backup") ? curry : undefined,
    pageUrl: "https://commons.wikimedia.org/wiki/File:Chicken_curry_Kerala_Style.jpg",
    alt: "చికెన్ కర్రీ · AthulKumar, CC BY-SA 4.0",
  }) + ', "కావలసినవి"')];
  const fixture = demo[surface] ?? (flags.has("compare") ? [
    'root = Col([Scene("append", null, "wide"), Title("Getting across town"), Compare({name:"Metro",note:"Most predictable"},{name:"Taxi",note:"Door to door"},[{label:"Time",left:18,right:29,unit:"min"},{label:"Fare",left:45,right:240,unit:"₹"},{label:"Changes",left:1,right:1},{label:"Connection",left:"One change",right:"Direct"}])])',
    'root = Col([Scene("append", null, "medium"), Title("An afternoon in Tokyo"), Sequence([{label:"2 pm",title:"Ueno Park",icon:"park",place:"Ueno Park, Tokyo, Japan",detail:"Walk the main promenade."},{label:"4 pm",title:"Tokyo National Museum",icon:"landmark",place:"Tokyo National Museum, Tokyo, Japan"}])])',
  ] : related ? [tokyo[0].replace("Tokyo on foot", "Tokyo photo walk notes"), tokyo[1]] :
    flags.has("visuals") ? [tokyo[0],
    'root = Col([Scene("append", null, "small"), Title("Walking distance"), Trend("km", [{label:"Mon",value:3.8},{label:"Tue",value:5.2},{label:"Wed",value:4.4},{label:"Thu",value:7.1},{label:"Fri",value:6.4},{label:"Sat",value:9.5},{label:"Sun",value:8.2}])])',
    tokyo[1]] : flow ? tokyo.slice(0, 1) : layout ? programs(count, flags.has("long"), special) : [
    'root = Col([Scene("append", null, "small"), Title("Shōdoshima"), Text("The ferry from Takamatsu arrives in Tonoshō Bay. Walk through the old port, then take a bus along the south coast to the olive groves."), Text("Cross the sandbar only at low tide.")], 4)',
    'root = Col([Scene("append", null, "small"), Title("Before boarding"), Checkbox($tickets, "Download the ferry tickets"), Checkbox($weather, "Check the tide table"), Checkbox($snacks, "Pick up lunch")], 4)\n$tickets = true\n$weather = false\n$snacks = false',
    'root = Col([Scene("append", null, "small"), Title("Time on the island"), Slider($hours, 1, 10, 1, "Stay", "h"), Text("Leave at least 30 minutes to reach the port before the last boat.")], 4)\n$hours = 5',
  ]);
  if (flags.has("reset") || pane || !localStorage.getItem(threadKey)) {
    // Keep each fixture reproducible after testing preferences or selecting
    // a different idea. A reload without reset still exercises persistence.
    if (flags.has("reset") || pane) {
      for (const area of ["memory", "timers", "saved", "spaces"])
        localStorage.removeItem("screenless:" + area + ":v1:" + owner);
      localStorage.removeItem(preferenceKey(owner));
      sessionStorage.removeItem("screenless:home:v1:" + owner);
      localStorage.removeItem("screenless:brief:v1:" + owner);
    }
    const board = fixture.map((program, index) => ({
      id: space + ":" + index, threadId: space, index, question: "Test utterance", program,
    }));
    localStorage.setItem(key, JSON.stringify({ board, edits: {} }));
    localStorage.setItem(threadKey, JSON.stringify(emptyHome ? {} : {
      [space]: fixture,
      study: ['root = Col([Title("Reading time"), TimerProposal("Reading", 1200)])'],
      notes: ['root = Col([Title("Packing list"), Text("Day bag, towel and a water bottle.")])'],
    }));
    if (flags.get("home") === "idea") localStorage.setItem(preferenceKey(owner), JSON.stringify({
      ...readPreferences(null), shareInterest: true, personalContext: { city: "", likes: "Photography", preferences: "" }
    }));
    if (weekend) localStorage.setItem(preferenceKey(owner), JSON.stringify({
      ...readPreferences(null), shareInterest: false, personalContext: { city: "Tokyo", likes: "Photography", preferences: "" }
    }));
    if (related || richHome || ["resume", "saved"].includes(flags.get("home"))) {
      seedHome(owner, related ? "Tokyo photo walk notes" : flow ? "Tokyo on foot" : "Shōdoshima", space, fixture.length);
      if (!richHome) localStorage.removeItem("screenless:timers:v1:" + owner);
      if (flags.get("home") === "saved") localStorage.removeItem("screenless:spaces:v1:" + owner);
    }
  }
  if (flags.has("home") || gallery) localStorage.removeItem(key);
  const threads = JSON.parse(localStorage.getItem(threadKey));
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

  // Pair with &fail to prove that these gestures never depend on chat.
  const shortcuts = flags.has("photo") ? ["Open the photo.", "Close the photo.", "Next step.", "Previous step."] :
    flags.has("journey") ? ["Show all cards.", "Stack cards.", "Focus the recipe.", "Exit focus."] : flags.has("prepare") ? ["Help me prepare for this meeting."] : flags.has("planner") ? [
    "Choose option two.", "Next question.", "Option one.", "Review choices.",
  ] : flags.has("links") ? [
    "Open the first link.", "Go back.", "Open the video.", "Close the video.",
  ] : flags.has("map") ? ["Explore this map.", "Close preview."] : flags.has("revise") ? [
    "Change the date of the first card to Saturday.", "Replace the first card with a timeline.", "Show another card for the budget.",
  ] : flags.has("ideas") ? [
    "Another idea.", "Show me another idea.", "Reveal the answer.", "Back to the question.",
  ] : flags.has("memories") ? [
    "Remember that I like photography.", "Save it.", "What do you remember about me?", "Suggest photography books.", "Forget photography.",
  ] : flags.has("spatial") ? [
    "Swap the first card with the second card.", "Undo the move.", "Expand the timeline.", "Show all cards.", "Tell me more about the first card.",
  ] : flags.has("shortcuts") ? [
    "Open settings.", "Show all cards.", "Focus the second card.", "Next card.", "Show all cards.", "Go home.",
  ] : flow ? ["Plan an afternoon itinerary in Tokyo.", "Add a packing checklist.", "Make the second card shorter."] : [];
  Object.defineProperty(navigator, "mediaDevices", { value: { getUserMedia: mic ? syntheticMic : async () => {
    if (flags.has("denied")) throw new DOMException("Test denial", "NotAllowedError");
    const track = { readyState: "live", stop() { this.readyState = "ended"; } };
    return { getAudioTracks: () => [track], getTracks: () => [track] };
  } } });
  if (mic) {
    const prefs = readPreferences(localStorage.getItem(preferenceKey(owner)));
    localStorage.setItem(preferenceKey(owner), JSON.stringify({ ...prefs, feedback: false }));
  } else {
    // Isolate release-to-render latency from the device encoder and network.
    Object.defineProperty(window, "MediaRecorder", { value: class {
      static isTypeSupported() { return true; }
      start() { this.state = "recording"; }
      stop() {
        this.state = "inactive";
        if (flow) timing = { release: performance.now() };
        queueMicrotask(() => {
          this.ondataavailable?.({ data: new Blob(["fixture"], { type: "audio/webm" }) });
          this.onstop?.();
        });
      }
    } });
  }

  function stream({ threadId, focusedIndex, selectedText, memories, messages }, signal) {
    const id = threadId === "__screenless_new__" ? crypto.randomUUID() : threadId;
    const mode = flags.has("replace") ? "replace" : "append";
    const turn = threads[id]?.length ?? 0;
    const latest = messages.at(-1).content;
    const plan = latest.startsWith(planPrefix + "\n") ? JSON.parse(latest.slice(planPrefix.length)) : null;
    const program = plan ? `root = Col([Scene("append", null, "wide"), Title("Your Tokyo weekend"), Text(${JSON.stringify(plan.choices.map(c => c.choice).join(" · "))})])` :
      flags.has("revise") ? [routeCard.replace("Friday", "Saturday"), tokyo[1], 'root = Col([Scene("replace", 2, "small"), Title("Budget"), Text("Train and a museum pass")])'][turn - 2] :
      flags.has("memories") ?
      `root = Col([Title("Photography"), Text("Shared memories · ${memories?.length ?? 0}")])` : flow ? tokyo[turn % tokyo.length].replace('Scene("append"', 'Scene("' + mode + '"') :
      `root = Col([Scene("${mode}", null, "small"), Title("${selectedText ? "Selected passage" : "Return ferry"}"), Text("${focusedIndex == null ? "New space" : "From card " + (focusedIndex + 1)}"), Text("Reserve the late afternoon sailing and allow extra time to return your bike.")], 4)`;
    const wait = flags.has("wait") ? Math.max(0, Math.min(60000, Number(flags.get("wait")) || 0)) : flow ? 650 : 115;
    const encoder = new TextEncoder();
    return new Response(new ReadableStream({
      async start(controller) {
        const chunks = program.match(flow ? /.{1,32}/gs : /.{1,12}/gs);
        for (const [i, content] of chunks.entries()) {
          await sleep(i === 0 ? wait : flow ? 48 : 115);
          if (signal.aborted) return controller.close();
          const data = JSON.stringify([{ type: "AIMessageChunk", id: "a", content }, {}]);
          controller.enqueue(encoder.encode(`event: messages\ndata: ${data}\n\n`));
        }
        if (flags.has("fail")) return controller.error(new Error("Simulated interruption"));
        (threads[id] ??= []).push(program);
        localStorage.setItem(threadKey, JSON.stringify(threads));
        controller.enqueue(encoder.encode("event: end\ndata: {}\n\n"));
        controller.close();
      },
    }), { headers: { "content-type": "text/event-stream", "x-screenless-thread": id } });
  }

  const nowISO = n => new Date(Date.now() + n * 60000).toISOString();
  const photography = {
    title: "Photography", url: "https://en.wikipedia.org/wiki/Photography",
    description: "The art and practice of recording light to create an image.",
    date: nowISO(0).slice(0, 10), kind: "discovery", evidence: "reference", topic: "Photography",
    presentation: "feature", imageUrl: "https://upload.wikimedia.org/wikipedia/commons/thumb/2/2b/Photographer_Photographing_Nevada_Mountains.jpg/960px-Photographer_Photographing_Nevada_Mountains.jpg",
    imageSource: "https://commons.wikimedia.org/wiki/File:Photographer_Photographing_Nevada_Mountains.jpg",
  };
  const preparedKey = "test:prepared:" + owner;
  if (flags.has("reset")) localStorage.removeItem(preparedKey);
  let preparedHome = JSON.parse(localStorage.getItem(preparedKey) || "null") ??
    (flags.has("prepared") ? {
      settings: { enabled: true, sources: {}, timezone: "Asia/Kolkata", cadence: "daily", topics: ["Photography"] },
      snapshot: { accounts: [], preparedAt: Date.now() - 3600000, expiresAt: Date.now() + (flags.has("stale") ? -1 : 3600000),
        changes: 1, reads: [photography] }, issue: null, nextAt: Date.now() + 3600000,
    } : {settings: null, snapshot: null, issue: null, nextAt: null});
  const nativeFetch = window.fetch;
  window.fetch = async (url, init) => {
    if (__LIVE_EMBEDS__ && String(url).startsWith("https://en.wikipedia.org/w/api.php?")) return nativeFetch(url, init);
    const path = new URL(url, location.href).pathname;
    if (path === "/api/voice/intent") return Response.json({ kind: "ask" });
    if (path === "/api/home/background") {
      if (flags.has("nojob")) return new Response("", {status: 503});
      if (init?.method === "POST") {
        const data = JSON.parse(init.body);
        if (data.dismiss) {
          if (preparedHome.snapshot) preparedHome.snapshot.reads = preparedHome.snapshot.reads.filter(item => item.url !== data.dismiss);
        } else preparedHome = { settings: data.remove ? null : data, snapshot: null, issue: null,
          nextAt: data.enabled ? Date.now() + 120000 : null };
        localStorage.setItem(preparedKey, JSON.stringify(preparedHome));
      }
      return Response.json(preparedHome);
    }
    if (path === "/api/voice/transcribe") return mic ? transcribe(init, owner) :
      Response.json({ text: shortcuts.shift() ?? "Test utterance" });
    if (path === "/api/home/reads") {
      if (flags.has("wait")) await sleep(Number(flags.get("wait")));
      if (flags.get("home") === "offline") return new Response("", { status: 503 });
      const date = new Date().toISOString().slice(0, 10);
      const stories = [
        { title: "Hampi", description: "Temple town in Karnataka, India", kind: "regional", country: "IN", rank: 2 },
        { title: "Street photography", description: "Photography in public places", kind: "featured" },
        { title: "Bicycle", description: "Two-wheeled pedal-powered vehicle", kind: "popular", rank: 10 },
        { title: "Apollo 11", description: "The first crewed mission to land on the Moon.", kind: "anniversary", year: 1969 },
      ];
      if (flags.has("long")) for (const item of stories) {
        item.title = "Western Ghats and Sri Lanka biodiversity hotspot";
        item.description = "This mountain range stretches along the western coast of the Indian peninsula and includes a wide variety of habitats, from evergreen forests to grasslands at high elevations.";
        item.title += " " + item.kind;
      }
      return Response.json({ items: stories.map(row => ({ ...row, date,
        url: "https://en.wikipedia.org/wiki/" + row.title.replaceAll(" ", "_") })) });
    }
    if (path === "/api/home") {
      if (flags.has("wait")) await sleep(Number(flags.get("wait")));
      if (flags.get("home") === "offline") return new Response("", { status: 503 });
      if (flags.has("long")) return Response.json({ ideas: [
        { title: "Exploring reflections in everyday surroundings",
          body: "Find two reflections in a window and line them up so they look like a single object. Photograph the result from three angles.",
          minutes: 5, motif: "orbit" },
      ] });
      return Response.json({ ideas: [
        { title: "A study in shadows", body: "Find three shadows that look like letters. Frame them into a word using just your camera.", minutes: 5, motif: "peaks" },
        { title: "The sound of distance", body: "Listen for the nearest sound, then the farthest. Sketch the space between them.", minutes: 5, motif: "sea" },
        { title: "A pocket eclipse", body: "Why can a coin at arm’s length hide the entire moon?", reveal: "What matters is the angle each object covers. The coin is tiny, but much closer to your eye.", minutes: 5, motif: "orbit" },
      ] });
    }
    if (flags.has("home") && path === "/api/weather") return Response.json(forecast());
    if (accounts && path === "/api/connections" && url.includes("catalog=1")) {
      const apps = [
        ["notion", "Notion"], ["slack", "Slack"], ["github", "GitHub"], ["googledrive", "Google Drive"],
        ["linear", "Linear"], ["todoist", "Todoist"], ["figma", "Figma"], ["googlesheets", "Google Sheets"],
        ["googledocs", "Google Docs"], ["reddit", "Reddit"], ["microsoft_teams", "Microsoft Teams"],
        ["canva", "Canva"], ["discord", "Discord"], ["asana", "Asana"], ["airtable", "Airtable"],
      ].map(([toolkit, name]) => ({ toolkit, name }));
      const search = new URL(url, location.href).searchParams.get("search") || "";
      return Response.json({ apps: apps.filter(app => app.name.toLowerCase().includes(search.toLowerCase())) });
    }
    if (accounts && path === "/api/connections") return Response.json({
      updatedAt: new Date().toISOString(),
      accounts: [
        { toolkit: "googlecalendar", name: "Google Calendar", home: true, connected: true, accountVersion: "c".repeat(64),
          glance: { title: "Upcoming", items: [
            related ? { label: "Tokyo photo walk", detail: "Tokyo Station", at: nowISO(37), endsAt: nowISO(97),
              url: "https://calendar.google.com/calendar/event?eid=demo" } :
            { label: "Dinner with friends", detail: "Friday at 7:00 pm", at: nowISO(37), endsAt: nowISO(97) },
            { label: "Photography workshop", detail: "Studio", at: nowISO(127), endsAt: nowISO(167) },
          ] } },
        { toolkit: "youtube", name: "YouTube", connected: false },
        { toolkit: "gmail", name: "Gmail", connected: false },
        gallery ? { toolkit: "spotify", name: "Spotify", connected: false, signInUnavailable: "Live Spotify sign-in isn’t available for this account yet." } :
        { toolkit: "spotify", name: "Spotify", home: true, connected: true, accountVersion: "a".repeat(64),
          glance: { title: "Recently played", items: [
            { label: "Island walks", detail: "Coast", url: "https://open.spotify.com/track/abc" },
            { label: "In the garden", detail: "Flowers", url: "https://open.spotify.com/track/xyz" },
          ] } },
      ],
    });
    if (path === "/api/chat") {
      const body = JSON.parse(init.body);
      if (flags.has("prepare")) {
        const chosen = body.homeReference ?? "";
        const scoped = body.threadId === "__screenless_new__" && chosen.includes("Tokyo photo walk") &&
          chosen.includes("Starts in") && !/bookshops|walk notes|calendar\.google/i.test(chosen);
        const report = document.createElement("output");
        report.textContent = scoped ? "Home voice context passed" : "Incorrect Home voice context";
        report.style.cssText = "position:fixed;left:0;top:60px;color:white;z-index:10000";
        document.body.append(report);
      }
      return stream(body, init.signal);
    }
    if (path === "/api/frontend-token") return Response.json({});
    if (path.endsWith("/conversations")) return Response.json({
      data: Object.keys(threads).map((id, i) => ({ id, created_at: Date.now() / 1000 - i * 86400 })),
    });
    if (path.endsWith("/items")) return Response.json({
      data: threads[path.split("/").at(-2)].flatMap((content, i) => [
        { id: "q" + i, role: "user", type: "message", content: "Test utterance" },
        { id: "a" + i, role: "assistant", type: "message", content },
      ]),
    });
    if (init?.method === "DELETE") {
      delete threads[path.split("/").at(-1)];
      localStorage.setItem(threadKey, JSON.stringify(threads));
      return Response.json({});
    }
    return new Response("", { status: 404 });
  };

  if (layout || richHome || flow) document.addEventListener("click", event => {
    if (event.target.closest("a")) event.preventDefault();
  }, true);
  createRoot(document.getElementById("app")).render(<LaunchWorkspace owner={owner} configured integrations={accounts} transcription/>);
  if (gallery) {
    const openGallery = setInterval(() => {
      const button = document.querySelector('button[aria-label="App gallery"]');
      if (button) { clearInterval(openGallery); button.click(); }
    }, 50);
    setTimeout(() => clearInterval(openGallery), 2500);
  }
  if (flags.has("metrics") || pane) measure(pane);
  // Exercise the real Space shortcut with the test recognizer in every
  // matrix frame. A single keyboard cannot hold four frames at once.
  const auto = flags.has("auto") || (pane && flow && !flags.has("home"));
  if (!mic && (auto || (pane && (flags.has("listen") || flags.has("denied"))))) {
    const spaceKey = type => document.body.dispatchEvent(new KeyboardEvent(type, { code: "Space", key: " ", bubbles: true }));
    setTimeout(() => {
      spaceKey("keydown");
      if (auto && !flags.has("listen")) setTimeout(() => spaceKey("keyup"), 420);
    }, 750);
  }
}

// Compare actual rendered rectangles after fonts, media and transitions settle.
// Exclude parked cards and intentional side previews, but report any clipping
// of the active card. An inner reader can scroll independently of the stage.
function measure(pane) {
  const root = document.getElementById("app");
  const report = document.createElement("output");
  if (!pane) {
    report.style.cssText = "position:fixed;top:0;left:0;z-index:9999;max-width:100%;pointer-events:none;white-space:pre-wrap;background:#080808eb;font:12px/1.25 monospace";
    document.body.append(report);
  }
  function visible(selector) {
    return Array.from(root.querySelectorAll(selector)).filter(el =>
      !el.closest("[hidden],[inert],[data-away=true],[data-side]") && el.getClientRects().length && getComputedStyle(el).visibility !== "hidden");
  }
  const rect = el => el.getBoundingClientRect();
  const overlaps = (a, b) => Math.min(a.right, b.right) > Math.max(a.left, b.left) + 1 &&
    Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top) + 1;
  const excess = el => [el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight];
  let previous;
  function inspect() {
    const stage = root.querySelector(".sl-stage");
    if (!stage) return;
    const issues = [];
    const documentExtra = excess(document.documentElement);
    const stageExtra = excess(stage);
    const bounds = rect(stage);
    const cards = visible(".sl-stage .sl-result,.sl-home-cell > .sl-tile,.sl-desk > .sl-tile");
    const focusRows = visible(".sl-spot-head,.sl-spot-copy,.sl-spot-actions,.sl-spot-question").map(rect);
    if (focusRows.some((row, i) => focusRows.slice(0, i).some(other => overlaps(row, other))))
      issues.push("brief sections overlap");
    const focusControls = visible(".sl-spot-head button,.sl-desk-clock,.sl-spot-actions > *").map(rect);
    if (focusControls.some((row, i) => focusControls.slice(0, i).some(other => overlaps(row, other))))
      issues.push("brief controls overlap");
    if (flags.has("home") && !cards.length && !visible(".sl-panel,.sl-brief-access").length) issues.push("empty Home");
    if (visible(".sl-print").length) issues.push("decorative Home art");
    if (visible('.sl-result[data-forming=true] .sl-content').some(el => el.textContent.trim()))
      issues.push("partial answer visible");
    const shelf = visible(".sl-shelf button");
    const readers = cards.filter(el => el.classList.contains("sl-result"));
    if (readers.length && readers.filter(el => el.dataset.plane === "front").length !== 1)
      issues.push("missing or duplicate foreground");
    const previews = visible(".sl-bank button");
    for (const button of previews) {
      const box = rect(button);
      const title = button.querySelector("span");
      if (button.dataset.depth === "0" && title && rect(title).top < rect(button.querySelector("svg")).bottom - 1)
        issues.push("preview title overlaps icon");
      if (box.height < 44 || box.top < bounds.top - 1 || box.bottom > bounds.bottom + 1)
        issues.push("preview outside stage or too small");
    }
    const controls = [...visible(".sl-header button,.sl-rail button"), ...shelf].map(rect);
    const rail = rect(root.querySelector(".sl-rail"));
    const cue = root.querySelector("#sl-voice-status").textContent;
    for (const [i, box] of controls.entries()) {
      if (box.left < -1 || box.top < -1 || box.right > innerWidth + 1 || box.bottom > innerHeight + 1)
        issues.push("cropped control " + i);
      if (controls.slice(0, i).some(other => overlaps(box, other))) issues.push("control overlap " + i);
    }
    for (const control of visible(".sl-rail button")) {
      const box = rect(control);
      if (box.top < rail.top - 1 || box.bottom > rail.bottom + 1 || excess(control).some(n => n > 1))
        issues.push("rail overflow " + control.className);
    }
    for (const text of visible(".sl-brief-text > div")) {
      const actions = text.closest(".sl-brief-main").querySelector(".sl-brief-actions");
      const bottom = Math.max(...Array.from(text.children, el => rect(el).bottom));
      if (bottom > rect(actions).top + 1) issues.push("brief text overlaps action");
      if (flags.has("long") && Array.from(text.children).some(el => excess(el)[1] > 1))
        issues.push("clipped long brief");
    }
    const boxes = cards.map(rect);
    const sizes = boxes.map((box, i) => {
      const tag = String(i + 1);
      if (box.left < Math.max(0, bounds.left) - 1 || box.right > Math.min(innerWidth, bounds.right) + 1 ||
          box.top < Math.max(0, bounds.top) - 1 || box.bottom > Math.min(innerHeight, bounds.bottom) + 1) issues.push("crop " + tag);
      if (boxes.slice(0, i).some(other => overlaps(box, other))) issues.push("overlap " + tag);
      if (controls.some(other => overlaps(box, other))) issues.push("controls " + tag);
      const [x, y] = excess(cards[i].querySelector(".sl-output") || cards[i]);
      if (x > 1) issues.push("wide " + tag);
      return [box.x, box.y, box.width, box.height].map(Math.round).join(",") + (y > 1 ? " y+" + y : "");
    });
    const gallery = visible(".openui-intelligent-carousel-track").map(track => {
      const frame = rect(track);
      let whole = 0, partial = 0;
      for (const item of track.querySelectorAll(".openui-intelligent-carousel-item")) {
        const box = rect(item);
        if (!overlaps(box, frame)) continue;
        if (box.left >= frame.left - 1 && box.right <= frame.right + 1) whole++;
        else partial++;
      }
      if (partial) issues.push("partial image");
      const slots = Number(getComputedStyle(track).getPropertyValue("--slots"));
      if (slots && whole !== Math.min(slots, track.children.length)) issues.push("gallery slot count");
      return " · gallery " + whole + "/" + track.children.length;
    });
    const fail = !!issues.length || [...documentExtra, ...stageExtra].some(n => n > 1);
    const details = flags.has("debug") ? [stage, ...visible(".sl-fit,.sl-board,.sl-home,.sl-home-cells")].map(el =>
      el.className + " " + el.clientHeight + "/" + el.scrollHeight + " " + getComputedStyle(el).gridTemplateRows).join(" · ") : "";
    const latency = timing ? " · DOM " + (timing.dust ?? "…") + " ms dust / " + (timing.content ?? "…") + " ms content" : "";
    const recording = mic ? " · tracks " + (capture.tracks.map(track => track.readyState).join(",") || "none") +
      " · uploads " + capture.uploads + " · " + capture.result : "";
    const summary = innerWidth + "×" + innerHeight + " · doc +" + documentExtra + " · stage +" + stageExtra +
      " · " + cards.length + " visible" + (shelf.length ? " · " + shelf.length + " on shelf" : "") +
      gallery.join("") + (cue ? " · " + cue : "") + latency + recording + "\n" + sizes.join(" | ") +
      (issues.length ? "\n" + issues.join(", ") : "") + (details ? "\n" + details : "");
    if (summary === previous) return;
    previous = summary;
    if (pane) window.parent.postMessage({ screenlessBench: summary, fail }, "*");
    else {
      report.style.color = fail ? "#ff9f7a" : "#b0e7ce";
      report.textContent = summary;
    }
  }
  let timer;
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(inspect, 120);
  };
  const observer = new MutationObserver(() => {
    // Capture the real insertion before debouncing geometry checks. These are
    // release-to-DOM times with mock speech/network, not displayed-frame times.
    if (timing && timing.content === undefined) {
      const card = root.querySelector('.sl-result:not([hidden])[data-plane="front"]');
      const elapsed = Math.round(performance.now() - timing.release);
      if (card?.getAttribute("aria-busy") === "true" && card.querySelector("canvas[data-ready=false]")) timing.dust ??= elapsed;
      else if (timing.dust !== undefined && card?.getAttribute("aria-busy") === "false" &&
          card.querySelector(".sl-content")?.textContent.trim()) timing.content = elapsed;
    }
    schedule();
  });
  observer.observe(root, { childList: true, attributes: true, characterData: true, subtree: true });
  window.addEventListener("resize", schedule);
  root.addEventListener("scroll", schedule, true);
  root.addEventListener("load", schedule, true);
  document.fonts.ready.then(schedule);
  // Web Animations API finishes do not send CSS transitionend events.
  setInterval(inspect, 1100);
}

function fitPreview(preview, width, height) {
  const frame = document.createElement("iframe");
  frame.title = width + " × " + height;
  frame.width = width;
  frame.height = height;
  frame.style.cssText = "position:absolute;left:50%;top:50%;transform-origin:0 0";
  frame.src = location.pathname + "?" + flags;
  preview.append(frame);
  new ResizeObserver(() => {
    const scale = Math.min(1, preview.clientWidth / width, preview.clientHeight / height);
    frame.style.transform = "scale(" + scale + ") translate(-50%,-50%)";
  }).observe(preview);
  return frame;
}

function matrix() {
  flags.delete("matrix");
  if (!flags.has("home") && !flags.has("layout") && !flow) flags.set("layout", "3");
  const grid = document.getElementById("app");
  grid.style.cssText = "display:grid;gap:12px;padding:10px;height:100dvh;grid-template-columns:46fr 32fr 22fr;grid-template-rows:1fr 1fr;background:#141414";
  const reports = new Map();
  window.addEventListener("message", event => {
    const report = reports.get(event.source);
    if (!report || typeof event.data?.screenlessBench !== "string") return;
    report.style.color = event.data.fail ? "#ff9f7a" : "#b0e7ce";
    report.textContent = event.data.screenlessBench;
  });
  const sizes = flags.has("compact")
    ? [[844, 390], [720, 540], [481, 680], [320, 568]]
    : [[1480, 850], [1280, 650], [820, 1024], [390, 844]];
  for (const [i, [width, height]] of sizes.entries()) {
    const cell = document.createElement("section");
    cell.style.cssText = "display:grid;grid-template-rows:minmax(0,1fr) 72px;gap:4px;min-width:0;min-height:0";
    cell.style.gridArea = ["1/1", "2/1", "1/2/3/3", "1/3/3/4"][i];
    const preview = document.createElement("div");
    preview.style.cssText = "overflow:hidden;position:relative";
    const result = document.createElement("output");
    result.style.cssText = "font:11px/1.25 monospace;overflow-wrap:anywhere;white-space:pre-wrap;overflow:auto;color:white";
    grid.append(cell);
    cell.append(preview, result);
    flags.set("pane", String(i + 1));
    const frame = fitPreview(preview, width, height);
    result.textContent = frame.title + " …";
    reports.set(frame.contentWindow, result);
  }
}

if (flags.has("launch")) createRoot(document.getElementById("app")).render(<LaunchFrame/>);
else if (flags.has("matrix") && window === window.top) matrix();
else if (flags.has("phone") && window === window.top) {
  flags.delete("phone");
  const preview = document.getElementById("app");
  preview.style.cssText = "height:100dvh;position:relative;overflow:hidden;background:#141414";
  fitPreview(preview, 390, 844);
} else mount();
