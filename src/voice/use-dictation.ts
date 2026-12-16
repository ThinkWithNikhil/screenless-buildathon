"use client";

import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createDictation, initialVoice } from "./dictation";
import { interpret } from "./decision";
import type { Delivery } from "./delivery";
import { recorderFor } from "./recording";
import { startVoice } from "./session";
import { speechPlayer } from "./playback";
import { speechChannel } from "./speech-channel";

type Options = {
  onFinal(text: string, reply: boolean, delivery?: Delivery, workHint?: string): Promise<string | undefined>;
  capture(): void;
  read(): string | undefined;
  interrupt(): void;
  local(text: string): boolean;
  feedback(enabled: boolean): void;
  saved?: Delivery;
  persist(style?: Delivery): boolean;
  notify(text: string): void;
  busy: boolean;
  meter(level: number): void;
  lang?: string;
  owner?: string;
};

export function useDictation(options: Options) {
  const { owner, lang } = options;
  const handlers = useRef(options);
  useLayoutEffect(() => { handlers.current = options; });
  const [state, setState] = useState(initialVoice);
  const voice = useMemo(() => createDictation(setState, owner ? recorderFor(owner) : undefined), [owner]);
  useLayoutEffect(() => {
    let output: ReturnType<typeof speechChannel> | undefined;
    return voice.attach((...args) => handlers.current.onFinal(...args), owner ? {
      owner,
      connect(user, events) {
        // Overlap connection setup with WebRTC. Closing the mic always
        // retires the matching output, even on blur or account replacement.
        const close = startVoice(user, {
          ...events,
          onClose(reason) {
            output?.stop();
            output = undefined;
            events.onClose(reason);
          },
        }, handlers.current.lang);
        output = speechChannel(user);
        return close;
      },
      player: speechPlayer(owner, () => output, () => speechChannel(owner)),
      meter: level => handlers.current.meter(level),
      interrupt: () => handlers.current.interrupt(),
      busy: () => handlers.current.busy,
      capture: () => handlers.current.capture(),
      read: () => handlers.current.read(),
      feedback: enabled => handlers.current.feedback(enabled),
      local: text => handlers.current.local(text),
      saved: () => handlers.current.saved,
      persist: style => handlers.current.persist(style),
      notify: text => handlers.current.notify(text),
      decide: (text, live, signal) => interpret(owner, text, live, signal),
    } : undefined);
  }, [owner, voice]);
  const start = useCallback(() => voice.start(lang), [voice, lang]);
  return {
    ...state, active: state.live || state.status !== "idle", start,
    saveStyle: owner ? voice.saveStyle : options.persist, resetStyle: voice.resetStyle,
    stop: voice.stop, cancel: voice.cancel, silence: voice.silence, clearError: voice.clearError,
  };
}
