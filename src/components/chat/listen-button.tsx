"use client";

import { sessionFetch } from "../../lib/session-fetch";
import { Square, Volume2 } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Button } from "../ui/button";

// P07.9 Listen/Stop for one completed reply. Audio is requested only on tap, one reply
// plays at a time, and every temporary object URL is released when playback ends.

let playing: { owner: symbol; stop: () => void } | null = null;

/** Stop whatever is playing: before recording, a new playback, navigation or sign-out. */
export function stopPlayback() {
  const current = playing;
  playing = null;
  current?.stop();
}

type Result = { data?: { display: string; mime: string; audio: string }; error?: { message: string } };

const subscribe = () => () => {};
export function ListenButton({ conversationId, turnId }: { conversationId: string; turnId: string }) {
  const [phase, setPhase] = useState<"idle" | "loading" | "playing">("idle");
  const ready = useSyncExternalStore(subscribe, () => true, () => false);
  const [caption, setCaption] = useState("");
  const [notice, setNotice] = useState("");
  const me = useRef(Symbol("listen"));
  const abort = useRef<AbortController | null>(null);

  useEffect(() => {
    const owner = me.current;
    return () => {
      abort.current?.abort();
      if (playing?.owner === owner) stopPlayback();
    };
  }, []);

  async function listen() {
    if (phase !== "idle") {
      abort.current?.abort();
      if (playing?.owner === me.current) stopPlayback();
      setPhase("idle");
      return;
    }
    stopPlayback();
    setNotice("");
    setPhase("loading");
    const request = new AbortController();
    abort.current = request;
    const owner = me.current;
    // Loading speech is also cancellable when the mic or a different reply takes over.
    const loading = { owner, stop: () => { request.abort(); setPhase("idle"); } };
    playing = loading;
    try {
      const response = await sessionFetch("/api/voice/speak", {
        method: "POST", headers: { "Content-Type": "application/json" }, signal: request.signal,
        body: JSON.stringify({ conversation_id: conversationId, turn_id: turnId }),
      });
      const result = await response.json() as Result;
      if (request.signal.aborted) return;
      if (!response.ok || !result.data) { setNotice(result.error?.message ?? "Couldn't read this reply aloud."); setPhase("idle"); return; }
      setCaption(result.data.display);
      const bytes = Uint8Array.from(atob(result.data.audio), (char) => char.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: result.data.mime }));
      const audio = new Audio(url);
      const finish = () => {
        if (!audio.hasAttribute("src")) return;
        audio.onended = audio.onerror = null;
        audio.pause();
        audio.removeAttribute("src");
        URL.revokeObjectURL(url);
        if (playing?.owner === owner) playing = null;
        setPhase("idle");
      };
      playing = { owner, stop: finish };
      audio.onended = finish;
      audio.onerror = finish;
      setPhase("playing");
      await audio.play().catch(() => {
        if (!audio.hasAttribute("src")) return;
        finish();
        setNotice("Playback was blocked. Tap Listen to play.");
      });
    } catch {
      if (request.signal.aborted) return;
      setNotice("Couldn't read this reply aloud.");
      setPhase("idle");
    } finally {
      if (abort.current === request) abort.current = null;
      if (playing === loading) playing = null;
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
      <Button type="button" variant="outline" className="h-11 rounded-xl px-3" disabled={!ready} onClick={() => void listen()}
        aria-label={phase === "idle" ? "Listen to this reply" : "Stop reading this reply"}>
        {phase === "idle" ? <Volume2 aria-hidden="true" /> : <Square aria-hidden="true" />}
        {phase === "loading" ? "Loading…" : phase === "playing" ? "Stop" : "Listen"}
      </Button>
      {caption && <span data-testid="speech-caption" className="select-text">{caption}</span>}
      {notice && <span role="status">{notice}</span>}
    </div>
  );
}
