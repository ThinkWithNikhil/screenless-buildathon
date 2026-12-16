"use client";

import { createParser } from "@openuidev/lang-core";
import { useOpenuiCloudStorage } from "@openuidev/react-headless";
import { useCallback, useEffect, useMemo } from "react";
import { useStore } from "zustand";

import { library } from "@/lib/library";
import type { ToolPreferences } from "@/lib/tools/preferences";
import { createWorkspace, fetchCloud, parseScene as readScene, type Answer, type TurnContext } from "./workspace";

export type { Answer, Thread, Scene } from "./workspace";
export type Workspace = ReturnType<typeof useWorkspace>;

// Only complete responses and saved programs enter the parser.
const parser = createParser(library.toJSONSchema(), library.root);
export function parseProgram(program: string) {
  return parser.parse(program);
}
export function parseScene(program: string) {
  return readScene(program, parser);
}

type Submission = Omit<TurnContext, "toolPreferences"> & { focusedCard?: Answer; selectedText?: string };

export function useWorkspace(owner: string, toolPreferences?: Partial<ToolPreferences>) {
  const accountFetch = useCallback<typeof fetch>((input, init) => {
    if (input !== "/api/frontend-token") return fetchCloud(input, init);
    const headers = new Headers(init?.headers);
    headers.set("X-Screenless-Owner", owner);
    return fetchCloud(input, { ...init, headers });
  }, [owner]);
  const { thread } = useOpenuiCloudStorage({
    token: "/api/frontend-token",
    features: { artifact: false },
    fetch: accountFetch,
  });
  const store = useMemo(() => createWorkspace({ owner, thread, parser }), [owner, thread]);
  useEffect(() => {
    const { restore, refreshRecent, stop } = store.getState();
    void restore();
    void refreshRecent();
    return stop;
  }, [store]);

  const state = useStore(store);
  const submit = useCallback((text: string, { focusedCard, selectedText, ...options }: Submission = {}) =>
    store.getState().submit(text, { ...options, toolPreferences }, focusedCard, selectedText), [store, toolPreferences]);
  return { ...state, submit };
}
