import { parseExpression, tokenize, type ASTNode } from "@openuidev/lang-core";
import type { PhotoResult, VisualSearchEvent } from "../lib/tools/visual-search";

type Fields = Record<string, unknown>;
const isObject = (value: unknown): value is Fields => !!value && typeof value === "object" && !Array.isArray(value);
const line = (value: unknown) => typeof value === "string" ? value.trim().replace(/\s+/gu, " ") : "";
const words = (value: unknown) => line(value).toLowerCase().normalize("NFC").replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();

// Rewrite literal components only. Never evaluate bindings, actions, user text
// or a partially generated program as code. Unrelated source stays byte-for-byte.
function literal(node: ASTNode): unknown {
  switch (node.k) {
    case "Null": return null;
    case "Str": case "Num": case "Bool": return node.v;
    case "Arr": return node.els.map(literal);
    case "Obj": return Object.fromEntries(node.entries.map(([key, value]) => [key, literal(value)]));
    default: throw new Error("Dynamic arguments");
  }
}

const visualComponents = new Set(["Readout", "Spotlight", "Recipe", "Compare", "PersonalPick", "Sequence",
  "PhotoStory", "Image", "Trend", "Table", "Chart", "TravelOptions", "Svg", "WebPage", "Video", "PlanForm", "Mosaic"]);
const log = (event: Record<string, unknown>) => {
  if (process.env.NODE_ENV === "development" || process.env.SCREENLESS_VISUAL_METRICS === "1")
    console.debug(JSON.stringify(event));
};

// A graph is one user turn. The model chooses a short reference instead of
// retyping two signed CDN URLs. Only paired public search results can mint it.
export class TurnPhotos {
  private readonly results: PhotoResult[] = [];

  private searches = 0;
  private received = 0;
  private imageFound = false;

  record = ({ source, status, received = 0, rejected = 0, elapsedMs = 0 }: VisualSearchEvent) => {
    if (status === "started") {
      this.searches++;
    } else {
      if (source === "images" && status === "finished" && received > rejected) this.imageFound = true;
      this.received += received;
      log({ visual: "search", source, status, received, rejected, elapsedMs });
    }
    return this.results.length;
  };

  reference = (photo: PhotoResult) => {
    const index = this.results.push(photo);
    return { imageUrl: "photo:" + index, pageUrl: "source:" + index };
  };

  private match(fields: Fields, subject: unknown) {
    const { imageUrl, pageUrl, alt } = fields;
    if (imageUrl === null) return;
    const name = words(subject);
    const result = this.results.find((photo, i) => {
      if (imageUrl) return imageUrl === "photo:" + (i + 1) || imageUrl === photo.imageUrl;
      if (pageUrl) return pageUrl === "source:" + (i + 1) || pageUrl === photo.pageUrl;
      // No explicit choice. Require an exact title or a whole multiword
      // subject in the result. Never use the first photo as a default.
      const title = words(photo.title);
      return !!name && (name === title || (name.includes(" ") && (" " + title + " ").includes(" " + name + " ")));
    });
    if (!result) return;
    const label = line(alt) || line(subject) || line(result.title);
    if (label) return {
      imageUrl: result.imageUrl, pageUrl: result.pageUrl,
      alt: label.slice(0, 180).replace(/[\uD800-\uDBFF]$/u, ""),
      thumbnailUrl: result.thumbnailUrl,
    };
  }

  private fill(component: string, args: unknown[], title: string) {
    if (component === "Spotlight") {
      const [, , imageUrl, pageUrl, alt] = args;
      if (args.length < 2) return;
      const photo = this.match({ imageUrl, pageUrl, alt }, title);
      if (photo) {
        args.splice(2, 4, photo.imageUrl, photo.pageUrl, photo.alt);
        if (photo.thumbnailUrl) args[5] = photo.thumbnailUrl;
      }
    } else if (component === "Recipe" || component === "PersonalPick") {
      const pick = component === "PersonalPick";
      if (pick && !["place", "plan", "food", "music", "video", "book", "film"].includes(line(args[0]))) return;
      const index = pick ? 5 : 4;
      const field = args[index];
      if (field === null || args.length < (pick ? 3 : 4)) return;
      const photo = this.match(isObject(field) ? field : { imageUrl: field }, pick ? args[1] : title);
      if (photo) args[index] = photo;
    } else if (component === "Compare" && isObject(args[0]) && isObject(args[1])) {
      const left = this.match(args[0], args[0].name);
      const right = this.match(args[1], args[1].name);
      if (left && right && left.imageUrl !== right.imageUrl) {
        Object.assign(args[0], left);
        Object.assign(args[1], right);
      }
    } else if (component === "PhotoStory" && Array.isArray(args[0])) {
      const used = new Set<string>();
      args[0] = args[0].slice(0, 5).flatMap(item => {
        if (!isObject(item)) return [];
        const photo = this.match(item, item.alt);
        if (!photo || used.has(photo.imageUrl)) return [];
        used.add(photo.imageUrl);
        const caption = line(item.caption);
        return [{ ...photo, ...(caption && caption.length <= 180 ? { caption } : {}) }];
      });
    } else if (component === "Sequence" && Array.isArray(args[0])) {
      for (const step of args[0]) {
        if (isObject(step)) Object.assign(step, this.match(step, step.place || step.title));
      }
    } else if (component === "Image" || component === "Link") {
      const image = component === "Image";
      const ref = args[image ? 0 : 1];
      const result = this.results.find((_, i) => ref === (image ? "photo:" : "source:") + (i + 1));
      if (result) {
        if (image) args[0] = result.imageUrl;
        else args[1] = result.pageUrl;
      }
    }
  }

  // A direct image search can still end in a prose-only result. Repair only
  // a simple, literal, one-title answer with an exact subject match. Do not
  // touch free-form programs, opt-outs, bindings, quotes or unrelated cards.
  private illustrateProse(program: string) {
    if (!this.imageFound || !this.results.length || program.length > 8192) return program;
    const body = /^\s*root\s*=\s*(Col\(.*\))\s*$/u.exec(program)?.[1];
    if (!body) return program;
    try {
      const root = parseExpression(tokenize(body));
      if (root.k !== "Comp" || root.name !== "Col" || root.args[0]?.k !== "Arr") return program;
      const children = root.args[0].els;
      if (children.length !== 3) return program;
      const [scene, heading, prose] = children;
      if (scene.k !== "Comp" || scene.name !== "Scene" || scene.args[0]?.k !== "Str" || scene.args[0].v !== "append" ||
          heading.k !== "Comp" || heading.name !== "Title" || heading.args[0]?.k !== "Str" ||
          prose.k !== "Comp" || prose.name !== "Text" || prose.args[0]?.k !== "Str") return program;
      const subject = line(heading.args[0].v);
      const photo = this.match({}, subject);
      if (!photo || !words(subject).includes(" ")) return program;
      const text = tokenize(program).find(t => "v" in t && t.v === "Text" && t.start !== undefined);
      if (!text?.start) return program;
      return program.slice(0, text.start) + "PhotoStory(" + JSON.stringify([photo]) + "), " + program.slice(text.start);
    } catch { return program; }
  }

  finish(program: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const resolved = this.resolve(program);
    // Emit counts and finite component names only. A quoted component name
    // or a string from a provider must never become an event label.
    if (program.length <= 128 * 1024 &&
        (process.env.NODE_ENV === "development" || process.env.SCREENLESS_VISUAL_METRICS === "1")) {
      const selected = new Set<string>();
      for (const token of tokenize(program)) {
        if (token.start !== undefined && "v" in token && typeof token.v === "string" && visualComponents.has(token.v))
          selected.add(token.v);
      }
      const paired = new Set(this.results.filter(item => resolved.includes(JSON.stringify(item.imageUrl)) &&
        resolved.includes(JSON.stringify(item.pageUrl))).map(item => item.imageUrl)).size;
      const stage = paired ? "paired" : !this.searches ? "no-search" : !this.received ? "no-results" :
        !this.results.length ? "rejected" : "unused";
      log({ visual: "program", stage, selected: [...selected], searches: this.searches, received: this.received,
        available: this.results.length, paired });
    }
    return resolved;
  }

  resolve(program: string) {
    if (!this.results.length || program.length > 128 * 1024) return program;
    program = this.illustrateProse(program);
    let title = "", output = "", cursor = 0, count = 0;
    // The lexer supplies identifier offsets. Skip quoted examples
    // and nested calls. A title may also be a sibling statement.
    const call = /(?:Title|Spotlight|Recipe|PersonalPick|Compare|Sequence|PhotoStory|Image|Link)\s*\((?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^"'()])*\)/uy;
    for (const { start } of tokenize(program)) {
      if (start === undefined || start < cursor || count === 12) continue;
      call.lastIndex = start;
      const source = call.exec(program)?.[0];
      if (!source) continue;
      try {
        const node = parseExpression(tokenize(source));
        if (node.k !== "Comp") continue;
        const args = node.args.map(literal);
        if (node.name === "Title") {
          title = line(args[0]);
          continue;
        }
        const before = JSON.stringify(args);
        this.fill(node.name, args, title);
        const after = JSON.stringify(args);
        if (before === after) continue;
        output += program.slice(cursor, start) + node.name + "(" + after.slice(1, -1) + ")";
        cursor = start + source.length;
        count++;
      } catch {
        // Preserve unsupported or dynamic components exactly as the model sent them.
      }
    }
    const result = output + program.slice(cursor);
    return result.length <= 128 * 1024 ? result : program;
  }
}
