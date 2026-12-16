import { AIMessage, HumanMessage, type BaseMessage } from "@langchain/core/messages";
import { createParser, isElementNode, parseMessage } from "@openuidev/lang-core";
import spec from "../generated/spec.json";
import { cleanLine } from "../voice/readback";

const sensitive = /\b(?:pass(?:word|phrase|code)s?|pin|otp|cvv|2fa|ssn|api[ -]?key|credentials?|tokens?|private key|secret|bearer|verification code|recovery code|seed phrase|sign[ -]?in)\b|(?:\d[ .-]*){6}|[a-z0-9_-]{24}|\bsk-|[\p{Cc}\p{Bidi_Control}@_={}\[\]\\`]|:\/\//iu;

// Refuse an incomplete latest turn. Never fall back to an older answer
// or to the user's question, raw program, tool activity or spoken metadata.
function excerpt(history: BaseMessage[]) {
  const last = history.at(-1);
  if (!last || !AIMessage.isInstance(last) || last.tool_calls?.length || last.invalid_tool_calls?.length ||
      !history.some(HumanMessage.isInstance)) return;
  const raw = last.text;
  if (!raw || raw.length > 32_768) return;
  try {
    const { content, end } = parseMessage(raw);
    if (!end && raw.includes("]]>openui:")) return;
    const { root, meta } = createParser(spec.schema, spec.root).parse(content);
    if (meta.errors.length || meta.incomplete || meta.unresolved.length ||
        root?.typeName !== "Col" || root.partial || !Array.isArray(root.props.children)) return;
    const lines: string[] = [];
    for (const item of root.props.children) {
      if (!isElementNode(item) || item.hasDynamicProps || item.partial) continue;
      const { props, typeName } = item;
      const values = typeName === "Title" || typeName === "Text" ? [props.text] :
        typeName === "Readout" ? [props.value, props.caption] :
        typeName === "Spotlight" ? [props.summary] : [];
      for (const value of values) {
        if (typeof value !== "string") continue;
        if (sensitive.test(value.normalize("NFKC"))) return;
        const line = cleanLine(value);
        if (line && !lines.includes(line)) lines.push(line);
      }
      if (lines.length >= 5) break;
    }
    const text = lines.join("\n");
    return text.length > 640 ? text.slice(0, 639).replace(/[\uD800-\uDBFF]$/, "") + "…" : text || undefined;
  } catch { return; }
}

export async function spaceReference(id: string, owner: string, signal: AbortSignal,
  owns: (id: string, owner: string, signal: AbortSignal) => Promise<boolean>,
  read: (id: string, signal: AbortSignal) => Promise<BaseMessage[]>) {
  if (!await owns(id, owner, signal)) return;
  signal.throwIfAborted();
  const latestAnswer = excerpt(await read(id, signal));
  return latestAnswer ? { untrusted: true, latestAnswer } : undefined;
}
