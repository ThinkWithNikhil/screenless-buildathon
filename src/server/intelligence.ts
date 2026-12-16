import type { CardIntent } from "../lib/card-intent";

// Server-only policy. Standard USD per million text tokens. Cache writes
// use the default 30-minute retention.
const sol = { model: "openai/gpt-6.2-sol", input: 2, cached: .1, write: 2.5, output: 10, effort: "low" } as const;
const astra = { model: "openai/gpt-6.2-astra", input: 8, cached: .4, write: 10, output: 40, effort: "medium" } as const;
// Luna is used only for bounded decisions without function calls. With
// reasoning enabled its Chat Completions interface does not accept tools.
const luna = { model: "openai/gpt-6-luna", input: .1, cached: .01, write: .125, output: .5, effort: "low" } as const;
export const profiles = {
  home: { ...luna, maxTokens: 800 },
  background: { ...luna, maxTokens: 1200 },
  intent: { ...luna, maxTokens: 500 },
  quick: { ...sol, maxTokens: 1800 },
  standard: { ...sol, maxTokens: 3000 },
  deep: { ...astra, maxTokens: 5300 },
} as const;

export const audioModels = {
  transcribe: "gpt-transcribe",
  realtime: "gpt-live-transcribe",
  speech: "gpt-realtime-2.1-mini",
} as const;

export type Workload = "quick" | "standard" | "deep";

type RequestSignals = {
  question: string; focusedIndex?: number; formState?: object; selectedText?: string;
  placementHint?: CardIntent; submittedForm?: boolean;
  visibleTurns?: readonly number[]; onScreen?: readonly number[];
  historyLength?: number; spokenReply?: boolean; complexTask?: boolean;
};

// The UI may focus a card automatically. Its mere presence shouldn't
// increase the generation budget of an independent factual question.
function independentLookup(text: string) {
  const request = text.replace(/^(when|where|what)['’]s /iu, "$1 is ");
  if (/\b(?:and|then) (?:when|where|who|how|what)\b/iu.test(request) ||
      /\b(?:this|that|these|those|it|its|they|them|their|he|she|his|her|there|here|my|our|your)\b/iu.test(request) ||
      /\b(?:ones?|cards?|first|second|last|next|other|same|previous|again|instead|also|too|than)\b/iu.test(request)) return false;
  return /^what is the (?:time|temperature|weather) in [\p{L}\p{N}]/iu.test(request) ||
    /^(?:when|where|who|what|how (?:old|far|long|tall|high|deep|much)) (?:is|are|was|were) (?!the )[\p{L}\p{N}]/iu.test(request) ||
    /^(?:weather|temperature|time|sunrise|sunset) in [\p{L}\p{N}]/iu.test(request);
}

// Cheap hints for the first generation only. Never base tool permission,
// microphone state, or placement on this estimate. Unfamiliar wording
// gets the same capable model and a normal token budget.
export function workload(input: RequestSignals): Workload {
  if (input.submittedForm) return "standard";
  if (input.complexTask) return "deep";
  const text = input.question.normalize("NFKC").trim();
  const acrossCards = (input.onScreen ?? input.visibleTurns ?? []).length > 1;
  const working = input.focusedIndex !== undefined || !!input.selectedText || !!input.formState;
  const revision = input.placementHint === "update" || input.placementHint === "replace";
  const synthesis = /\b(?:synthesi[sz]e|combine|reconcile|cross[- ]?check|prioriti[sz]e|merge|correlate|compare|weigh)\b/iu.test(text);
  const uncertainty = /\b(?:inconsistent|conflict(?:s|ing)?|contradict\w*|disagree\w*|uncertain|inconclusive|mismatch|verify|fact[- ]check)\b/iu.test(text);
  const decision = /\b(?:should (?:i|we)|recommend|decide|choose|would you|which is (?:safer|better)|evaluate)\b/iu.test(text);
  const constraints = /\b(?:excluding|exclude|without|given|unless|if|subject to|provided|except|limit|budget|at most|under|within)\b/iu.test(text);
  const consequence = /\b(?:contract|mortgage|investment|invest|medical|medication|dose|diagnosis|treatment|tax|insurance|lawsuit|legal|loan)\b/iu.test(text);
  const domains = [
    /\b(?:email|inbox|mail|messages?)\b/iu, /\b(?:agenda|meetings?|calendar|availability)\b/iu,
    /\b(?:tasks?|backlog|deadlines?|issues?)\b/iu, /\b(?:files?|documents?|notes?|sheets?)\b/iu,
    /\b(?:flights?|trains?|hotels?|travel)\b/iu, /\b(?:forecast|weather|traffic)\b/iu,
  ].filter(domain => domain.test(text)).length;
  const analysis = /\b(?:trade[- ]?offs?|analy[sz]e|analysis|optimi[sz]e|research|think deeply|reason through|step by step)\b/iu.test(text);
  if (analysis || (synthesis && (acrossCards || constraints || uncertainty || domains >= 2)) ||
      (decision && (consequence || constraints || acrossCards)) ||
      (uncertainty && (working || acrossCards || domains >= 2)) ||
      (domains >= 2 && (constraints || decision)) ||
      (revision && !!input.selectedText && constraints)) return "deep";
  if (revision || input.selectedText || input.formState || synthesis || domains > 1 ||
      decision || uncertainty || constraints || consequence ||
      /\b(?:plan|organize|schedule|summari[sz]e|explain|prepare|design|draft|itinerary|breakdown|tutorial|detailed|recipe)\b/iu.test(text))
    return "standard";
  if (independentLookup(text)) return "quick";
  if (working || acrossCards || input.historyLength) return "standard";
  if (input.spokenReply || /^(?:how (?:warm|cold|many|much)|time|timer|convert|calculate|weather)\b/iu.test(text)) return "quick";
  return "standard";
}

// A tool can complete normally while the provider reports a failure.
// Only inspect the envelope. Returned records can contain arbitrary fields.
export function toolFailed({ status, content }: { status?: string; content: unknown }) {
  if (status === "error") return true;
  if (typeof content !== "string" || !/^\s*\{/.test(content)) return false;
  try {
    const { success, error, unavailable } = JSON.parse(content);
    return success === false || (success !== true && !!(error || unavailable));
  } catch {
    return false;
  }
}

// Reconsider on an already-required continuation only. Count executed
// calls and distinct sources from this turn, never claims in tool text.
// Tool retries and action authorization live elsewhere.
export function escalate(kind: Workload, progress: {
  round: number; toolCalls: number; sources: number; failures: number;
}): Workload {
  const { round, toolCalls, sources, failures } = progress;
  if (kind === "deep" || failures >= 2 ||
      (round >= 2 && toolCalls >= 3 && sources >= 2)) return "deep";
  if (failures || sources > 1 || toolCalls > 1 || round >= 2) return "standard";
  return kind;
}
