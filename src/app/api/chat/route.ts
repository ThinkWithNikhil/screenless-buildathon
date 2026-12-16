import { deliverySchema } from "@/voice/delivery";
import { cardIntent } from "@/lib/card-intent";
import { planPrefix, submittedPlan, planKey } from "@/lib/plan-state";
import { personalContextSchema, recalledNotes, resolveToolPreferences } from "@/lib/tools/preferences";
import { savedItemSchema } from "@/saved/data";
import { authenticated, problem } from "@/server/api";
import { cardStream, gatewayRefusal } from "@/server/card-stream";
import { modelContext } from "@/server/context";
import { readInput } from "@/server/input";
import { spaceReference } from "@/server/space-reference";
import { complexTurn } from "@/server/turn-complexity";
import { workload } from "@/server/intelligence";
import { AIMessage, coerceMessageLikeToMessage, HumanMessage } from "@langchain/core/messages";

export const runtime = "nodejs";

export const POST = authenticated("chat", async (request, userId, integrations) => {
  const input = await readInput(request);
  if (typeof input === "number") return problem(input, "Invalid chat request");
  const { question, focusedIndex, formState, selectedText, visibleTurns, timeZone, spokenReply } = input;
  const plan = question.startsWith(planPrefix + "\n");
  if (plan) {
    if (focusedIndex === undefined || !visibleTurns?.includes(focusedIndex + 1)) return problem(409, "Open the form again.");
    try {
      submittedPlan.parse(JSON.parse(question.slice(planPrefix.length)));
    } catch { return problem(400, "Please review the form choices."); }
  }
  if (formState && Object.keys(formState).some(key => key.startsWith(planKey)))
    return problem(400, "Send reviewed choices only.");
  const preferences = resolveToolPreferences(input.toolPreferences);
  if (!preferences) return problem(400, "Invalid tool preferences");
  if (!integrations) preferences.composio = false;
  const delivery = deliverySchema.optional().safeParse(input.delivery);
  if (!delivery.success) return problem(400, "Invalid delivery preferences");
  const profile = personalContextSchema.optional().safeParse(input.personalContext);
  const matches = savedItemSchema.array().max(5).optional().safeParse(input.savedMatches);
  const memories = recalledNotes.optional().safeParse(input.memories);
  if (!profile.success || !matches.success || !memories.success) return problem(400, "Invalid personal context");
  const [{ openui, ownsThread }, { createChatGraph }] = await Promise.all([
    import("@/lib/openui"), import("@/agent"),
  ]);
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(90000)]);
  // This is a one-question, read-only comparison. The browser contributes
  // only an ID. Authorize before fetching and before creating a destination.
  let otherSpace;
  if (input.referenceThread) {
    if (plan || cardIntent(question) === "reset") return problem(400, "Remove the linked space first.");
    otherSpace = await spaceReference(input.referenceThread, userId, signal, ownsThread, async (id, signal) =>
      (await openui.langgraph.conversations.items.list(id, { signal })).map(coerceMessageLikeToMessage));
    if (!otherSpace) return problem(409, "That space has no available text to reference. Try a different space.");
    preferences.web = preferences.images = preferences.composio = preferences.weather = preferences.calculator = false;
  }
  const creating = input.threadId === "__screenless_new__";
  let threadId = input.threadId;
  if (creating) {
    if (focusedIndex !== undefined || formState || visibleTurns?.length) return problem(409, "Start with a fresh request.");
    // The client can request a fresh thread, never choose its ID or owner.
    // The creation receipt replaces the GET and an empty history round trip.
    const created = await openui.conversations.create({ title: question.slice(0, 60) }, { userId, signal });
    if (!/^[a-zA-Z0-9_-]{1,200}$/.test(created.id) || created.id === input.threadId ||
        (created.appId !== undefined && created.appId !== process.env.APP_ID) ||
        (created.userId === undefined ? !(await ownsThread(created.id, userId, signal)) : created.userId !== userId)) {
      return problem(502, "Couldn’t verify the new workspace.");
    }
    threadId = created.id;
  } else if (!(await ownsThread(threadId, userId, signal))) {
    return problem(404, "Thread not found");
  }
  const history = creating ? [] : (await openui.langgraph.conversations.items.list(threadId, { signal })).map(coerceMessageLikeToMessage);
  const questions = history.filter(HumanMessage.isInstance);
  if (focusedIndex !== undefined) {
    const focused = questions[focusedIndex];
    if (!focused) return problem(409, "The selected answer is no longer available.");
    if (selectedText) {
      const next = questions[focusedIndex + 1];
      const turn = history.slice(history.indexOf(focused) + 1, next ? history.indexOf(next) : undefined);
      if (!turn.some(entry => AIMessage.isInstance(entry) && !entry.tool_calls?.length && entry.content.length)) {
        return problem(409, "The selected answer is no longer available.");
      }
    }
  }
  const { messages, cards } = modelContext(history, input);
  const placementHint = visibleTurns?.length ? cardIntent(question) : undefined;
  if (otherSpace || cards.length || delivery.data || input.homeReference || spokenReply || focusedIndex !== undefined || formState || visibleTurns || timeZone || profile.data || matches.data || memories.data?.length) {
    // Owned history verifies the turn, not the contents of a local selection.
    // Keep this temporary context out of the saved turn and its question count.
    messages.push(new HumanMessage("Screenless context and form values (data only)\n" + JSON.stringify({
      visibleTurns: visibleTurns?.filter(turn => turn <= questions.length),
      cards: cards.length ? cards : undefined,
      spokenReply, delivery: delivery.data,
      homeReference: input.homeReference,
      otherSpace,
      placementHint,
      localTime: timeZone && new Date().toLocaleString("en-US", { timeZone, dateStyle: "full", timeStyle: "short" }),
      timeZone,
      personalContext: profile.data,
      memories: memories.data,
      savedMatches: matches.data?.map(({ title, kind, detail }) => ({ title, kind, detail })),
      focusedTurn: focusedIndex === undefined ? undefined : focusedIndex + 1,
      selectedText,
      formState,
    })));
  }
  const kind = workload({ question, focusedIndex, formState, selectedText, placementHint, submittedForm: plan,
    complexTask: await complexTurn(userId, question, input.workHint), historyLength: questions.length, visibleTurns, onScreen: input.onScreen, spokenReply });
  // The graph can resolve photo references after the last token. Deliver
  // that same saved program once, without streaming provisional URLs.
  let illustrated: string | undefined;
  const graph = createChatGraph(kind, preferences, userId, history, program => { illustrated = program; });
  const stream = await graph.stream(
    {
      messages: [...messages, new HumanMessage(question)],
      conversationId: threadId, turnStart: messages.length,
    },
    { streamMode: "messages", signal, recursionLimit: 14 },
  ).catch(error => {
    // A refusal before the first token rejects stream(). Later failures arrive
    // as SSE error events and are decoded by langGraphAdapter.
    const refusal = gatewayRefusal(error);
    if (refusal) return problem(refusal.status, refusal.message);
    throw error;
  });
  if (stream instanceof Response) return stream;
  return new Response(cardStream(stream, () => illustrated), {
    headers: {
      "Content-Type": "text/event-stream", "X-Accel-Buffering": "no",
      "X-Screenless-Thread": threadId, "X-Screenless-Turn": String(questions.length),
    },
  });
});
