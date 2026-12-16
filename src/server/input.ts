export async function readBody(request: Request | Response, type: string, limit: number) {
  if (request.headers.get("content-type")?.split(";")[0].trim() !== type) return 415;
  if (Number(request.headers.get("content-length")) > limit) return 413;
  const reader = request.body?.getReader();
  if (!reader) return 400;
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > limit) {
      await reader.cancel();
      return 413;
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

export async function readInput(request: Request) {
  const text = await readBody(request, "application/json", 256 * 1024);
  if (typeof text === "number") return text;
  try {
    const input = JSON.parse(text);
    const last = Array.isArray(input?.messages) && input.messages.at(-1);
    if (typeof input?.threadId !== "string" || !/^[a-zA-Z0-9_-]{1,200}$/.test(input.threadId) ||
        (last?.type !== "human" && last?.role !== "user") ||
        typeof last.content !== "string" || !last.content.trim() || last.content.length > 16000) return 400;
    const { focusedIndex, formState, selectedText, toolPreferences, visibleTurns, onScreen, timeZone, spokenReply } = input;
    if (visibleTurns !== undefined && (!Array.isArray(visibleTurns) || visibleTurns.length > 6 ||
        visibleTurns.some(turn => !Number.isSafeInteger(turn) || turn < 1) ||
        new Set(visibleTurns).size !== visibleTurns.length)) return 400;
    if (onScreen !== undefined && (!Array.isArray(onScreen) || onScreen.length > 6 ||
        onScreen.some(turn => !visibleTurns?.includes(turn)) || new Set(onScreen).size !== onScreen.length)) return 400;
    const reference = input.referenceThread;
    if (reference !== undefined && (typeof reference !== "string" || !/^[a-zA-Z0-9_-]{1,200}$/.test(reference) ||
        reference === input.threadId || reference === "__screenless_new__")) return 400;
    const focus = input.homeReference;
    if (focus !== undefined && (input.threadId !== "__screenless_new__" || typeof focus !== "string" ||
      !focus.trim() || focus.length > 640)) return 400;
    if (spokenReply !== undefined && typeof spokenReply !== "boolean") return 400;
    if (timeZone !== undefined) {
      if (typeof timeZone !== "string" || timeZone.length > 80) return 400;
      new Intl.DateTimeFormat("en", { timeZone });
    }
    if (focusedIndex !== undefined && (!Number.isSafeInteger(focusedIndex) || focusedIndex < 0)) return 400;
    if (selectedText !== undefined && (typeof selectedText !== "string" || selectedText.length > 1200 ||
        !selectedText.trim() || focusedIndex === undefined || !visibleTurns?.includes(focusedIndex + 1))) return 400;
    if (formState !== undefined && (!formState || typeof formState !== "object" || Array.isArray(formState) ||
        new TextEncoder().encode(JSON.stringify(formState)).length > 8192)) return 400;
    return {
      threadId: input.threadId as string,
      question: last.content as string,
      ...(reference !== undefined && { referenceThread: reference as string }),
      ...(focus !== undefined && { homeReference: focus as string }),
      ...(spokenReply === true && { spokenReply: true }),
      ...(onScreen !== undefined && { onScreen: onScreen as number[] }),
      ...(input.personalContext !== undefined && { personalContext: input.personalContext as unknown }),
      ...(typeof input.workHint === "string" && input.workHint.length <= 64 && { workHint: input.workHint }),
      ...(input.delivery !== undefined && { delivery: input.delivery as unknown }),
      ...(input.memories !== undefined && { memories: input.memories as unknown }),
      ...(input.savedMatches !== undefined && { savedMatches: input.savedMatches as unknown }),
      ...(visibleTurns !== undefined && { visibleTurns: visibleTurns as number[] }),
      ...(timeZone !== undefined && { timeZone: timeZone as string }),
      ...(toolPreferences !== undefined && { toolPreferences: toolPreferences as unknown }),
      ...(focusedIndex !== undefined && { focusedIndex: focusedIndex as number }),
      ...(selectedText !== undefined && { selectedText: selectedText.trim() as string }),
      ...(formState !== undefined && { formState: formState as Record<string, unknown> }),
    };
  } catch {
    return 400;
  }
}
