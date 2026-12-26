"use client";

import { sessionFetch } from "../../lib/session-fetch";
import { Mic, Square, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "../ui/button";

// P07.9 voice input. A tap starts recording, Stop sends the clip for transcription and the
// words land in the composer as an editable draft. Nothing is ever sent to Genie from here.

const MAX_MS = 20_000;
const formats = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"];
type Result = { data?: { text?: string; draft: string; uncertain?: boolean }; error?: { code: string; message: string } };
type Recognition = { lang: string; interimResults: boolean; maxAlternatives: number; start(): void; abort(): void;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null; onerror: (() => void) | null; onend: (() => void) | null };
const offerBrowserAfter = new Set(["VOICE_UNAVAILABLE", "VOICE_QUOTA", "VOICE_BUSY", "UNSUPPORTED_AUDIO", "RATE_LIMITED"]);

function browserRecognition(): (new () => Recognition) | null {
  const scope = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition ?? null;
}

export function VoiceInput({ disabled, ensureRoom, onStart, onDraft, onNotice }: {
  disabled: boolean;
  ensureRoom: () => Promise<string>;
  /** Called before the microphone opens: stop playback and drop any typed-approval handoff. */
  onStart: () => void;
  onDraft: (text: string, draft: string, uncertain: boolean) => void;
  onNotice: (message: string) => void;
}) {
  const [phase, setPhase] = useState<"idle" | "recording" | "sending">("idle");
  const [seconds, setSeconds] = useState(0);
  const [offerBrowser, setOfferBrowser] = useState(false);
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const chunks = useRef<Blob[]>([]);
  const timer = useRef<number | null>(null);
  const startedAt = useRef(0);
  // Each recording has a generation; Discard, unmount or a new recording makes late results stale.
  const generation = useRef(0);
  const inflight = useRef<AbortController | null>(null);
  const recognition = useRef<Recognition | null>(null);

  const release = useCallback(() => {
    if (timer.current !== null) window.clearInterval(timer.current);
    timer.current = null;
    stream.current?.getTracks().forEach((track) => track.stop());
    stream.current = null;
  }, []);

  const discard = useCallback(() => {
    generation.current++;
    inflight.current?.abort();
    recognition.current?.abort();
    const active = recorder.current;
    recorder.current = null;
    try { if (active && active.state !== "inactive") active.stop(); } catch { /* Release tracks below. */ }
    chunks.current = [];
    release();
    setPhase("idle");
  }, [release]);

  useEffect(() => discard, [discard]);

  async function send(clip: Blob, duration: number, mine: number) {
    setPhase("sending");
    const abort = new AbortController();
    inflight.current = abort;
    try {
      const room = await ensureRoom();
      const form = new FormData();
      form.append("conversation_id", room);
      form.append("duration_ms", String(Math.round(duration)));
      form.append("audio", clip, "clip");
      const response = await sessionFetch("/api/voice/transcribe", { method: "POST", body: form, signal: abort.signal });
      const result = await response.json() as Result;
      if (mine !== generation.current) return;
      if (!response.ok || !result.data?.text) {
        onNotice(result.error?.message ?? "Voice is unavailable right now. Type your message instead.");
        if (browserRecognition() && offerBrowserAfter.has(result.error?.code ?? "")) setOfferBrowser(true);
        return;
      }
      onDraft(result.data.text, result.data.draft, Boolean(result.data.uncertain));
    } catch {
      if (mine === generation.current) onNotice("Voice is unavailable right now. Type your message instead.");
    } finally {
      if (mine === generation.current) setPhase("idle");
      if (inflight.current === abort) inflight.current = null;
    }
  }

  async function start() {
    onStart();
    onNotice("");
    setOfferBrowser(false);
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      onNotice("Voice input isn't supported in this browser. Type your message instead.");
      if (browserRecognition()) setOfferBrowser(true);
      return;
    }
    const mine = ++generation.current;
    let media: MediaStream;
    try {
      media = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      if (mine === generation.current) onNotice("Microphone access is off. You can keep typing.");
      return;
    }
    if (mine !== generation.current) { media.getTracks().forEach((track) => track.stop()); return; }
    stream.current = media;
    const failed = () => {
      if (mine !== generation.current) return;
      discard();
      setOfferBrowser(Boolean(browserRecognition()));
      onNotice("Recording failed. You can keep typing.");
    };
    try {
      const type = formats.find((format) => MediaRecorder.isTypeSupported(format));
      const active = new MediaRecorder(media, type ? { mimeType: type } : undefined);
      recorder.current = active;
      chunks.current = [];
      active.ondataavailable = (event) => { if (mine === generation.current && event.data.size) chunks.current.push(event.data); };
      active.onerror = failed;
      active.onstop = () => {
        if (mine !== generation.current) return;
        const duration = performance.now() - startedAt.current;
        const clip = new Blob(chunks.current, { type: active.mimeType || type || "audio/webm" });
        chunks.current = [];
        release();
        recorder.current = null;
        if (!clip.size) { setPhase("idle"); onNotice("I didn't catch anything. Try again or type your message."); return; }
        void send(clip, Math.min(duration, MAX_MS), mine);
      };
      startedAt.current = performance.now();
      setSeconds(0);
      active.start();
      setPhase("recording");
      timer.current = window.setInterval(() => {
        const elapsed = performance.now() - startedAt.current;
        setSeconds(Math.floor(elapsed / 1_000));
        if (elapsed >= MAX_MS) stop();
      }, 250);
    } catch {
      failed();
    }
  }

  function stop() {
    const active = recorder.current;
    if (timer.current !== null) window.clearInterval(timer.current);
    timer.current = null;
    if (active && active.state !== "inactive") active.stop();
  }

  async function browserSpeech() {
    const Speech = browserRecognition();
    if (!Speech) return;
    onStart();
    onNotice("Listening with your browser's speech recognition…");
    setOfferBrowser(false);
    const mine = ++generation.current;
    let engine: Recognition;
    try { engine = new Speech(); } catch {
      onNotice("Browser speech recognition stopped. Type your message instead.");
      return;
    }
    recognition.current = engine;
    engine.lang = "en-IN";
    engine.interimResults = false;
    engine.maxAlternatives = 1;
    engine.onresult = (event) => {
      engine.onresult = null;
      const text = event.results[0]?.[0]?.transcript?.trim() ?? "";
      if (mine !== generation.current) return;
      if (!text) { onNotice("I didn't catch anything. Try again or type your message."); return; }
      void (async () => {
        try {
          const room = await ensureRoom();
          const response = await sessionFetch("/api/voice/transcribe", {
            method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ conversation_id: room, source: "browser" }),
          });
          const result = await response.json() as Result;
          if (mine !== generation.current) return;
          if (!response.ok || !result.data) { onNotice(result.error?.message ?? "Voice is unavailable right now. Type your message instead."); return; }
          onDraft(text, result.data.draft, false);
        } catch {
          if (mine === generation.current) onNotice("Voice is unavailable right now. Type your message instead.");
        }
      })();
    };
    engine.onerror = () => { if (mine === generation.current) onNotice("Browser speech recognition stopped. Type your message instead."); };
    engine.onend = () => { if (recognition.current === engine) recognition.current = null; };
    try { engine.start(); } catch { recognition.current = null; engine.onerror?.(); }
  }

  if (phase === "recording") {
    return (
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Voice recording">
        <span role="status" className="inline-flex items-center gap-2 text-sm font-semibold text-tomato-ink tabular-nums">
          <span aria-hidden="true" className="size-2.5 animate-pulse rounded-full bg-tomato" />Listening… {seconds}s / 20s
        </span>
        <Button type="button" size="sm" variant="outline" className="rounded-full" onClick={stop}><Square aria-hidden="true" className="fill-current" /> Stop</Button>
        <Button type="button" size="sm" variant="ghost" className="rounded-full" onClick={discard}><Trash2 aria-hidden="true" /> Discard</Button>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-1">
      {phase === "sending" && <span role="status" className="text-sm text-muted-foreground">Transcribing…</span>}
      {phase === "sending" && <Button type="button" size="sm" variant="ghost" className="rounded-full" onClick={discard}><Trash2 aria-hidden="true" /> Discard</Button>}
      {offerBrowser && phase === "idle" && <Button type="button" size="sm" variant="outline" className="rounded-full" onClick={() => void browserSpeech()}>Try browser speech</Button>}
      <Button type="button" size="icon" variant="ghost" className="rounded-full text-foreground" aria-label="Record a voice message" aria-describedby="voice-privacy"
        disabled={disabled || phase !== "idle"} onClick={() => void start()}><Mic aria-hidden="true" className="size-5" /></Button>
    </div>
  );
}
