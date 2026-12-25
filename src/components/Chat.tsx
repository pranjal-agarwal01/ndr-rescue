"use client";
// The customer's side: a WhatsApp-style chat in the browser. It stands in for the real
// WhatsApp channel during the pilot. It also carries the voice-call bonus: when the
// agent "calls", the browser speaks the agent's words and listens for the answer.
import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { api, clock } from "@/lib/client";

interface ChatMessage { id: string; from: "me" | "agent" | "team" | "system"; text: string; at: string }
interface ChatState { brand: string; name: string; language: string; closed: boolean; human: boolean; ringing: boolean; messages: ChatMessage[] }

const SPEECH_LANG: Record<string, string> = { en: "en-IN", hinglish: "hi-IN", hi: "hi-IN", ta: "ta-IN" };

// The Web Speech API is not in TypeScript's DOM types yet, so describe the part we use.
interface Recognition {
  lang: string; interimResults: boolean; maxAlternatives: number;
  onresult: ((e: { results: { 0: { transcript: string } }[] }) => void) | null;
  onerror: (() => void) | null; onend: (() => void) | null;
  start(): void; stop(): void;
}
function newRecognition(): Recognition | null {
  const w = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
  const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
  return Ctor ? new Ctor() : null;
}

export function Chat({ token }: { token: string }) {
  const [info, setInfo] = useState<Omit<ChatState, "messages"> | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [pending, setPending] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const [call, setCall] = useState<"idle" | "live">("idle");
  const [callNote, setCallNote] = useState("");
  const lastId = useRef("0");
  const end = useRef<HTMLDivElement>(null);
  const recognition = useRef<Recognition | null>(null);
  const callLive = useRef(false);

  const load = useCallback(async () => {
    try {
      const data = await api<ChatState>(`/api/chat/${token}?after=${lastId.current}`);
      const { messages: fresh, ...rest } = data;
      setInfo(rest);
      if (fresh.length) {
        lastId.current = fresh[fresh.length - 1].id;
        setMessages((old) => [...old, ...fresh.filter((m) => !old.some((o) => o.id === m.id))]);
      }
      setError("");
      return fresh;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load the chat.");
      return [];
    }
  }, [token]);

  useEffect(() => {
    load();
    const timer = setInterval(() => { if (!document.hidden) load(); }, 2500);
    return () => clearInterval(timer);
  }, [load]);

  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [messages.length, pending]);

  const send = useCallback(async (text: string, channel: "chat" | "voice" = "chat"): Promise<string[]> => {
    const clean = text.trim();
    if (!clean) return [];
    setPending(clean);
    setError("");
    try {
      const result = await api<{ replies: string[] }>(`/api/chat/${token}`, { body: { text: clean, channel } });
      await load();
      return result.replies;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Message not sent. Please try again.");
      return [];
    } finally {
      setPending(null);
    }
  }, [token, load]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const text = draft;
    setDraft("");
    if (!callLive.current) return void send(text);
    // Typed during a call (for browsers that cannot listen): the reply is still read aloud.
    for (const reply of await send(text, "voice")) await speak(reply, info?.language ?? "en");
  }
  function onKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); submit(event); }
  }

  // ---------- voice call ----------
  const speak = useCallback((text: string, lang: string) => new Promise<void>((resolve) => {
    if (!("speechSynthesis" in window)) return resolve();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = SPEECH_LANG[lang] ?? "en-IN";
    u.onend = () => resolve();
    u.onerror = () => resolve();
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(u);
  }), []);

  const listenThenReply = useCallback((lang: string) => {
    if (!callLive.current) return;
    const rec = newRecognition();
    if (!rec) { setCallNote("This browser cannot listen. Type your answer below; the agent will read its reply aloud."); return; }
    recognition.current = rec;
    rec.lang = SPEECH_LANG[lang] ?? "en-IN";
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    let heard = "";
    rec.onresult = (e) => { heard = e.results[0][0].transcript; };
    rec.onerror = () => setCallNote("Could not hear you. Tap Speak to try again, or type your answer.");
    rec.onend = async () => {
      if (!callLive.current || !heard) return;
      setCallNote("Working on it");
      const replies = await send(heard, "voice");
      const fresh = await api<ChatState>(`/api/chat/${token}?after=0`).catch(() => null);
      const replyLang = fresh?.language ?? lang;
      for (const reply of replies) await speak(reply, replyLang);
      if (replies.length) { setCallNote("Listening"); listenThenReply(replyLang); }
      else hangUp();
    };
    setCallNote("Listening");
    rec.start();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [send, speak, token]);

  function hangUp() {
    callLive.current = false;
    recognition.current?.stop();
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
    setCall("idle");
    setCallNote("");
  }

  async function answer() {
    if (!info) return;
    callLive.current = true;
    setCall("live");
    setCallNote("Dellivery is speaking");
    const lastAgent = [...messages].reverse().find((m) => m.from === "agent");
    if (lastAgent) await speak(lastAgent.text, info.language);
    listenThenReply(info.language);
  }

  if (!info && error) return <main className="center"><p className="error" role="alert">{error}</p></main>;

  return (
    <main className="chat">
      <header className="chat-head">
        <div className="chat-avatar" aria-hidden="true">D</div>
        <div>
          <div style={{ fontWeight: 650 }}>Dellivery</div>
          <div className="sub">{info ? `Delivery partner for your ${info.brand} order` : "Loading"}</div>
        </div>
      </header>

      <div className="chat-thread" aria-live="polite">
        {info?.ringing && call === "idle" ? (
          <div className="callbar" role="alert">
            <span>Dellivery is calling you about your delivery</span>
            <button className="btn btn-primary" onClick={answer}>Answer</button>
          </div>
        ) : null}
        {call === "live" ? (
          <div className="callbar">
            <span>On a call with Dellivery. {callNote}</span>
            <span style={{ display: "flex", gap: 8 }}>
              <button className="btn" onClick={() => listenThenReply(info?.language ?? "en")}>Speak</button>
              <button className="btn btn-primary" onClick={hangUp}>End call</button>
            </span>
          </div>
        ) : null}
        {messages.map((m) => (
          m.from === "system"
            ? <p key={m.id} className="typing" style={{ alignSelf: "center" }}>{m.text}, {clock(m.at)}</p>
            : <div key={m.id} className={`bubble ${m.from}`}>{m.text}<time dateTime={m.at}>{m.from === "team" ? "Dellivery team, " : ""}{clock(m.at)}</time></div>
        ))}
        {pending ? <div className="bubble me pending">{pending}</div> : null}
        {pending ? <p className="typing">Dellivery is typing</p> : null}
        {error ? <p className="error small" role="alert">{error}</p> : null}
        <div ref={end} />
      </div>

      {info?.closed ? (
        <p className="chat-compose small muted" style={{ gridTemplateColumns: "1fr" }}>You have unsubscribed. We will not message you again about this order.</p>
      ) : (
        <form className="chat-compose" onSubmit={submit} style={{ gridTemplateColumns: "1fr auto" }}>
          <label>
            <span className="sr-only">Your message</span>
            <textarea className="input" rows={1} value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={onKey} placeholder="Type a message" maxLength={2000} />
          </label>
          <button className="btn btn-primary round" disabled={!draft.trim() || pending !== null} aria-label="Send message">
            <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M3 20.5 21 12 3 3.5v6.6l11 1.9-11 1.9z" /></svg>
          </button>
        </form>
      )}
    </main>
  );
}
