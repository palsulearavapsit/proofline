"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Role } from "@/lib/auth";

interface DrawerMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  toolsUsed?: string[];
  mode?: "live" | "fallback";
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

interface SpeechRecognitionErrorEventLike {
  error: string;
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

interface WindowWithSpeech extends Window {
  SpeechRecognition?: SpeechRecognitionCtor;
  webkitSpeechRecognition?: SpeechRecognitionCtor;
}

const MAX_RECORDING_MS = 12_000;

const STARTER_PROMPTS: Record<Role, string[]> = {
  student: [
    "Run a 3-question Backend mock interview",
    "Why aren't all my skills Verified yet?",
    "Check my eligibility for upcoming drives",
  ],
  recruiter: [
    "Find verified Python + SQL candidates above 8.0 CGPA",
    "Extract standard skills from a JD",
  ],
  officer: [
    "Summarize top cohort skill gaps & pending agent approvals",
    "Check Four-Fifths fairness watches",
  ],
  dept_head: [
    "Which skill is hurting our department readiness most?",
    "Summarize pending lab attestations",
  ],
  uni_admin: [
    "Compare verified skill coverage across colleges",
  ],
};

const TOOL_LABELS: Record<string, string> = {
  get_my_skill_graph: "Verified Skill Graph",
  get_my_role_gap_and_path: "Role Gap & Path",
  get_my_drive_eligibility: "Drive Eligibility Rules",
  get_latest_mock_report: "Mock Drive Report",
  search_verified_candidates: "Verified Candidate Search",
  parse_jd_requirements: "ESCO/O*NET JD Parser",
  summarize_candidate_evidence: "Candidate Evidence",
  get_cohort_overview: "Cohort Metrics",
  get_pending_governance_items: "Governance & Fairness",
  draft_recruiter_outreach_or_parse_reply: "Outreach & Reply Draft",
  get_department_readiness: "Department Readiness",
  get_department_pending_attestations: "Dept Attestation Queue",
  get_university_cross_college_summary: "Cross-College Aggregates",
};

const ROLE_SUBTITLE: Record<Role, string> = {
  student: "Placement coach, mock interviewer & rule explainer",
  recruiter: "Evidence-first verified talent discovery",
  officer: "Campus operations, governance & fairness copilot",
  dept_head: "Department readiness & attestation triage",
  uni_admin: "Cross-college outcomes & NAAC/NIRF analyst",
};

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as WindowWithSpeech;
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

function getMediaRecorderSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof MediaRecorder !== "undefined" &&
    Boolean(navigator.mediaDevices?.getUserMedia)
  );
}

function pickSupportedAudioMimeType(): string | undefined {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") return undefined;
  for (const type of ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"]) {
    if (MediaRecorder.isTypeSupported(type)) return type;
  }
  return undefined;
}

function stripMarkdownForSpeech(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/(^|\s)[*_]([^*_]+)[*_](?=\s|$)/g, "$1$2")
    .replace(/^\s*[-*•]\s+/gm, "")
    .replace(/\|/g, ", ")
    .replace(/[*#`~_]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function pickEnglishVoice(): SpeechSynthesisVoice | null {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return null;
  const voices = window.speechSynthesis.getVoices();
  if (!voices.length) return null;
  return (
    voices.find((v) => v.lang === "en-IN" && !v.localService) ??
    voices.find((v) => v.lang === "en-IN") ??
    voices.find((v) => v.lang.startsWith("en-US") && /natural|google|samantha|aria/i.test(v.name)) ??
    voices.find((v) => v.lang.startsWith("en")) ??
    voices[0]
  );
}

function MicIcon() {
  return (
    <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
      <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
      <line x1="12" x2="12" y1="19" y2="22" />
    </svg>
  );
}

function StopWaveformIcon() {
  return (
    <svg className="h-4 w-4 animate-pulse" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <rect x="4" y="8" width="2.5" height="8" rx="1.25" />
      <rect x="8.5" y="4" width="2.5" height="16" rx="1.25" />
      <rect x="13" y="6" width="2.5" height="12" rx="1.25" />
      <rect x="17.5" y="9" width="2.5" height="6" rx="1.25" />
    </svg>
  );
}

function SpinnerIcon() {
  return (
    <svg className="h-4 w-4 animate-spin" viewBox="0 0 24 24" fill="none" aria-hidden>
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 0 1 8-8v3a5 5 0 0 0-5 5H4z" />
    </svg>
  );
}

function SpeakerIcon({ active }: { active: boolean }) {
  return active ? (
    <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
      <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
      <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
    </svg>
  ) : (
    <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
      <line x1="22" x2="16" y1="9" y2="15" />
      <line x1="16" x2="22" y1="9" y2="15" />
    </svg>
  );
}

const emptySubscribe = () => () => {};
const getVoiceInputSupported = () => getMediaRecorderSupported() || Boolean(getSpeechRecognitionCtor());
const getTtsSupported = () => typeof window !== "undefined" && "speechSynthesis" in window;
const getServerFalse = () => false;

export function RoleCopilotDrawer({ role }: { role: Role }) {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<DrawerMessage[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Voice states
  const voiceInputSupported = useSyncExternalStore(emptySubscribe, getVoiceInputSupported, getServerFalse);
  const ttsSupported = useSyncExternalStore(emptySubscribe, getTtsSupported, getServerFalse);
  const [micDenied, setMicDenied] = useState(false);
  const [listening, setListening] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [voiceReplies, setVoiceReplies] = useState(false);
  const [liveVoice, setLiveVoice] = useState(false);
  const [speakingMessageId, setSpeakingMessageId] = useState<string | null>(null);

  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const nextIdRef = useRef(1);

  const messagesRef = useRef<DrawerMessage[]>(messages);
  const openRef = useRef(open);
  const liveVoiceRef = useRef(liveVoice);
  const voiceRepliesRef = useRef(voiceReplies);

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const maxRecordTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const serverTranscribeAvailableRef = useRef(true);
  const abortedRef = useRef(false);
  const finalTranscriptRef = useRef("");
  const rearmTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const speechCancelledRef = useRef(false);
  const startListeningRef = useRef<() => void>(() => {});

  useEffect(() => {
    messagesRef.current = messages;
    openRef.current = open;
    liveVoiceRef.current = liveVoice;
    voiceRepliesRef.current = voiceReplies;
  }, [messages, open, liveVoice, voiceReplies]);

  const clearTimers = useCallback(() => {
    if (rearmTimerRef.current) {
      clearTimeout(rearmTimerRef.current);
      rearmTimerRef.current = null;
    }
    if (maxRecordTimerRef.current) {
      clearTimeout(maxRecordTimerRef.current);
      maxRecordTimerRef.current = null;
    }
  }, []);

  const releaseMediaStream = useCallback(() => {
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      mediaStreamRef.current = null;
    }
  }, []);

  const stopSpeaking = useCallback(() => {
    speechCancelledRef.current = true;
    clearTimers();
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    setSpeakingMessageId(null);
  }, [clearTimers]);

  const stopListening = useCallback((abort = true) => {
    clearTimers();
    abortedRef.current = abort;

    if (mediaRecorderRef.current) {
      try {
        if (mediaRecorderRef.current.state !== "inactive") {
          mediaRecorderRef.current.stop();
        }
      } catch {
        // Ignore if already stopped
      }
      if (abort) {
        mediaRecorderRef.current = null;
        releaseMediaStream();
      }
    }

    if (recognitionRef.current) {
      try {
        if (abort) recognitionRef.current.abort();
        else recognitionRef.current.stop();
      } catch {
        // Ignore if already stopped
      }
      recognitionRef.current = null;
    }

    setListening(false);
  }, [clearTimers, releaseMediaStream]);

  const speakResponse = useCallback((messageId: string, rawText: string) => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    const spoken = stripMarkdownForSpeech(rawText);
    if (!spoken) return;

    speechCancelledRef.current = false;
    if (rearmTimerRef.current) {
      clearTimeout(rearmTimerRef.current);
      rearmTimerRef.current = null;
    }
    window.speechSynthesis.cancel();

    const utterance = new SpeechSynthesisUtterance(spoken);
    const voice = pickEnglishVoice();
    if (voice) utterance.voice = voice;
    utterance.lang = voice?.lang ?? "en-IN";
    utterance.rate = 1.03;
    utterance.pitch = 1.0;

    setSpeakingMessageId(messageId);
    utterance.onend = () => {
      setSpeakingMessageId((curr) => (curr === messageId ? null : curr));
      if (!speechCancelledRef.current && liveVoiceRef.current && openRef.current) {
        rearmTimerRef.current = setTimeout(() => {
          if (liveVoiceRef.current && openRef.current) {
            startListeningRef.current();
          }
        }, 400);
      }
    };
    utterance.onerror = () => {
      setSpeakingMessageId((curr) => (curr === messageId ? null : curr));
    };
    window.speechSynthesis.speak(utterance);
  }, []);

  const sendMessage = useCallback(async (text: string, opts?: { fromVoice?: boolean }) => {
    const trimmed = text.trim();
    if (!trimmed || loading) return;
    setError(null);
    const userMsg: DrawerMessage = { id: `u-${nextIdRef.current++}`, role: "user", content: trimmed };
    const nextHistory = [...messagesRef.current, userMsg];
    setMessages(nextHistory);
    setInput("");
    setLoading(true);

    const shouldSpeak = Boolean(opts?.fromVoice || voiceRepliesRef.current || liveVoiceRef.current);

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: nextHistory.map((m) => ({ role: m.role, content: m.content })),
          voiceMode: shouldSpeak,
        }),
      });
      const data = (await res.json()) as {
        reply?: string;
        toolsUsed?: string[];
        mode?: "live" | "fallback";
        error?: string;
      };
      if (!res.ok || !data.reply) {
        setError(data.error ?? "Could not reach Proofline AI.");
        return;
      }
      const assistantId = `a-${nextIdRef.current++}`;
      setMessages((prev) => [
        ...prev,
        {
          id: assistantId,
          role: "assistant",
          content: data.reply!,
          toolsUsed: data.toolsUsed ?? [],
          mode: data.mode ?? "live",
        },
      ]);
      if (shouldSpeak) {
        speakResponse(assistantId, data.reply);
      }
    } catch {
      setError("Network error while contacting Proofline AI.");
    } finally {
      setLoading(false);
    }
  }, [loading, speakResponse]);

  const startWebSpeechFallback = useCallback((initialLang = "en-IN") => {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      setError("Browser speech recognition is unavailable here. Please type your message or configure GEMINI_API_KEY.");
      return;
    }

    const runRecognition = (lang: string) => {
      abortedRef.current = false;
      finalTranscriptRef.current = "";
      const recognition = new Ctor();
      recognition.lang = lang;
      recognition.interimResults = true;
      recognition.continuous = false;

      recognition.onresult = (event) => {
        let finalChunk = "";
        let interimChunk = "";
        for (let i = 0; i < event.results.length; i++) {
          const result = event.results[i];
          const transcript = result[0]?.transcript ?? "";
          if (result.isFinal) finalChunk += transcript;
          else interimChunk += transcript;
        }
        finalTranscriptRef.current = finalChunk.trim();
        setInput(`${finalChunk}${interimChunk}`.trim());
      };

      recognition.onerror = (event) => {
        if (event.error === "language-not-supported" && lang === "en-IN") {
          recognitionRef.current = null;
          setListening(false);
          runRecognition("en-US");
          return;
        }
        if (event.error === "not-allowed" || event.error === "service-not-allowed") {
          setMicDenied(true);
          setLiveVoice(false);
          setError("Microphone permission denied. Allow mic access in your browser settings.");
        } else if (event.error === "network") {
          setLiveVoice(false);
          setError("This browser's built-in speech service is blocked or offline. Please type your message.");
        } else if (event.error !== "aborted" && event.error !== "no-speech") {
          setError("Could not capture voice input. Please try again or type your message.");
        }
        recognitionRef.current = null;
        setListening(false);
      };

      recognition.onend = () => {
        recognitionRef.current = null;
        setListening(false);
        if (abortedRef.current) return;
        const utterance = finalTranscriptRef.current.trim();
        if (utterance) {
          void sendMessage(utterance, { fromVoice: true });
        }
      };

      recognitionRef.current = recognition;
      try {
        recognition.start();
        setListening(true);
      } catch {
        recognitionRef.current = null;
        setListening(false);
        setError("Could not start microphone.");
      }
    };

    runRecognition(initialLang);
  }, [sendMessage]);

  const startListening = useCallback(async () => {
    if (micDenied || transcribing || loading) return;

    // Barge-in: immediately cancel any ongoing TTS
    stopSpeaking();
    stopListening(true);

    abortedRef.current = false;
    setError(null);
    setVoiceReplies(true);
    voiceRepliesRef.current = true;

    if (!getMediaRecorderSupported() || !serverTranscribeAvailableRef.current) {
      startWebSpeechFallback("en-IN");
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;
      chunksRef.current = [];

      const mimeType = pickSupportedAudioMimeType();
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunksRef.current.push(event.data);
      };

      recorder.onstop = async () => {
        if (maxRecordTimerRef.current) {
          clearTimeout(maxRecordTimerRef.current);
          maxRecordTimerRef.current = null;
        }
        mediaRecorderRef.current = null;
        releaseMediaStream();
        setListening(false);

        if (abortedRef.current) {
          chunksRef.current = [];
          return;
        }

        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || "audio/webm" });
        chunksRef.current = [];
        if (blob.size === 0) return;

        setTranscribing(true);
        try {
          const formData = new FormData();
          formData.append("audio", blob, "voice-query.webm");
          const res = await fetch("/api/transcribe", { method: "POST", body: formData });
          if (res.status === 503) {
            serverTranscribeAvailableRef.current = false;
            setTranscribing(false);
            if (getSpeechRecognitionCtor()) {
              startWebSpeechFallback("en-IN");
            } else {
              setError("Voice transcription requires GEMINI_API_KEY on the server or a browser supporting Web Speech.");
            }
            return;
          }
          const data = (await res.json()) as { transcript?: string; error?: string };
          if (!res.ok) {
            setError(data.error ?? "Could not transcribe your recording.");
            return;
          }
          const transcript = (data.transcript ?? "").trim();
          if (!transcript) {
            setError("No speech detected. Tap the mic and try again.");
            return;
          }
          setInput(transcript);
          await sendMessage(transcript, { fromVoice: true });
        } catch {
          setError("Network error while transcribing audio.");
        } finally {
          setTranscribing(false);
        }
      };

      recorder.start();
      setListening(true);
      maxRecordTimerRef.current = setTimeout(() => {
        if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
          stopListening(false);
        }
      }, MAX_RECORDING_MS);
    } catch (err) {
      releaseMediaStream();
      setListening(false);
      const name = err instanceof Error ? err.name : "";
      if (name === "NotAllowedError" || name === "PermissionDeniedError") {
        setMicDenied(true);
        setLiveVoice(false);
        setError("Microphone permission denied. Allow mic access in your browser settings.");
      } else {
        setError("Could not access your microphone. Check that a mic is connected.");
      }
    }
  }, [loading, micDenied, releaseMediaStream, sendMessage, startWebSpeechFallback, stopListening, stopSpeaking, transcribing]);

  useEffect(() => {
    startListeningRef.current = () => {
      void startListening();
    };
  }, [startListening]);

  const closeDrawer = useCallback(() => {
    stopListening(true);
    stopSpeaking();
    setOpen(false);
  }, [stopListening, stopSpeaking]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeDrawer();
    };
    window.addEventListener("keydown", onKeyDown);
    inputRef.current?.focus();
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, closeDrawer]);

  useEffect(() => {
    return () => {
      clearTimers();
      abortedRef.current = true;
      try {
        if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
          mediaRecorderRef.current.stop();
        }
      } catch {
        // Ignore
      }
      mediaRecorderRef.current = null;
      releaseMediaStream();
      try {
        recognitionRef.current?.abort();
      } catch {
        // Ignore
      }
      recognitionRef.current = null;
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.cancel();
      }
    };
  }, [clearTimers, releaseMediaStream]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, loading, transcribing]);

  const starters = STARTER_PROMPTS[role] ?? [];
  const scopeLabel = role === "uni_admin" ? "University Aggregates Only" : "Tenant RLS Isolated";
  const micDisabled = !voiceInputSupported || micDenied || loading || transcribing;
  const micLabel = transcribing
    ? "Transcribing audio"
    : listening
      ? "Stop recording"
      : !voiceInputSupported
        ? "Voice input not supported in this browser"
        : micDenied
          ? "Microphone permission denied"
          : "Start voice input";

  return (
    <div className="no-print">
      <button
        type="button"
        onClick={() => (open ? closeDrawer() : setOpen(true))}
        aria-expanded={open}
        aria-controls="proofline-copilot-drawer"
        className="btn btn-primary fixed bottom-5 right-5 z-40 shadow-lg"
      >
        <span className="inline-block h-2 w-2 rounded-full bg-emerald-400" aria-hidden />
        Ask Proofline AI
      </button>

      {open && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/25 backdrop-blur-[1px]"
          onClick={(e) => {
            if (e.target === e.currentTarget) closeDrawer();
          }}
        >
          <section
            id="proofline-copilot-drawer"
            role="dialog"
            aria-modal="true"
            aria-label="Ask Proofline AI"
            className="flex h-full w-full max-w-md flex-col border-l border-line bg-paper shadow-2xl"
          >
            <header className="border-b border-line bg-wash px-5 py-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="font-display text-base font-bold text-ink">Ask Proofline AI</p>
                  <p className="text-xs text-ink-2">{ROLE_SUBTITLE[role]}</p>
                </div>
                <div className="flex items-center gap-1.5">
                  {ttsSupported && (
                    <button
                      type="button"
                      onClick={() => {
                        const next = !voiceReplies;
                        setVoiceReplies(next);
                        if (!next) {
                          setLiveVoice(false);
                          stopSpeaking();
                        }
                      }}
                      aria-pressed={voiceReplies}
                      title={voiceReplies ? "Mute spoken replies" : "Enable spoken replies"}
                      className={`btn min-h-8 gap-1.5 px-2.5 py-1 text-xs ${voiceReplies ? "border-brand bg-emerald-50 text-verified" : ""}`}
                    >
                      <SpeakerIcon active={voiceReplies} />
                      <span>Voice</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={closeDrawer}
                    aria-label="Close Proofline AI"
                    className="btn min-h-8 px-2.5 py-1 text-xs"
                  >
                    Close
                  </button>
                </div>
              </div>

              <div className="mt-2.5 flex flex-wrap items-center gap-2">
                {voiceInputSupported && ttsSupported && (
                  <button
                    type="button"
                    disabled={micDenied}
                    onClick={() => {
                      const next = !liveVoice;
                      setLiveVoice(next);
                      if (next) {
                        setVoiceReplies(true);
                        if (!listening && !transcribing && !loading && !speakingMessageId) {
                          void startListening();
                        }
                      } else {
                        stopListening(true);
                        stopSpeaking();
                      }
                    }}
                    aria-pressed={liveVoice}
                    className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors ${
                      liveVoice
                        ? "border-brand bg-emerald-50 text-verified"
                        : "border-line bg-paper text-ink-2 hover:border-ink/40"
                    }`}
                  >
                    {liveVoice ? "● Live Voice Mode" : "Live Voice Mode"}
                  </button>
                )}
                {messages.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      stopListening(true);
                      stopSpeaking();
                      setMessages([]);
                      setError(null);
                    }}
                    className="ml-auto text-xs font-medium text-ink-2 underline decoration-line underline-offset-4 hover:text-ink"
                  >
                    Clear chat
                  </button>
                )}
              </div>
            </header>

            <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
              {messages.length === 0 ? (
                <div className="space-y-3">
                  <p className="text-sm text-ink-2">
                    Grounded in your role&rsquo;s verified data. Type, pick a prompt, or tap the mic to talk.
                  </p>
                  <div className="flex flex-col gap-2">
                    {starters.map((prompt) => (
                      <button
                        key={prompt}
                        type="button"
                        onClick={() => void sendMessage(prompt)}
                        className="rounded-md border border-line bg-wash px-3 py-2 text-left text-sm text-ink transition-colors hover:border-ink/40 hover:bg-accent-soft"
                      >
                        {prompt}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                messages.map((m) => (
                  <div key={m.id} className={`flex flex-col ${m.role === "user" ? "items-end" : "items-start"}`}>
                    <div
                      className={`max-w-[90%] whitespace-pre-wrap rounded-lg px-3.5 py-2.5 text-sm ${
                        m.role === "user"
                          ? "bg-ink text-white"
                          : "border border-line bg-wash text-ink"
                      }`}
                    >
                      {m.content}
                    </div>
                    {m.role === "assistant" && (
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        <span className="rounded-full border border-verified/30 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-verified">
                          {m.toolsUsed?.length
                            ? `Grounded in ${m.toolsUsed.map((t) => TOOL_LABELS[t] ?? t).join(", ")} · ${scopeLabel}`
                            : scopeLabel}
                        </span>
                        {m.mode === "fallback" && (
                          <span className="rounded-full border border-line bg-wash px-2 py-0.5 text-[11px] text-ink-2">
                            Offline Fallback
                          </span>
                        )}
                        {speakingMessageId === m.id && (
                          <button
                            type="button"
                            onClick={stopSpeaking}
                            className="rounded-full border border-expired/40 bg-red-50 px-2 py-0.5 text-[11px] font-medium text-expired hover:border-expired"
                          >
                            Stop Speaking
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                ))
              )}

              {(loading || transcribing) && (
                <div className="flex items-center gap-2 text-xs text-ink-2" aria-live="polite">
                  <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-brand" />
                  {transcribing ? "Transcribing voice input..." : "Querying verified data..."}
                </div>
              )}

              {error && (
                <p role="alert" className="rounded-md border border-expired/30 bg-red-50 px-3 py-2 text-xs text-expired">
                  {error}
                </p>
              )}
              <div ref={endRef} />
            </div>

            {listening && (
              <div className="flex items-center justify-between border-t border-line bg-emerald-50 px-4 py-2 text-xs text-verified" aria-live="polite">
                <span className="flex items-center gap-2 font-medium">
                  <span className="inline-block h-2 w-2 animate-ping rounded-full bg-red-500" />
                  Listening... tap to send
                </span>
                <button
                  type="button"
                  onClick={() => {
                    stopListening(true);
                    setInput("");
                  }}
                  className="font-medium text-ink-2 underline hover:text-ink"
                >
                  Cancel
                </button>
              </div>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                stopSpeaking();
                void sendMessage(input);
              }}
              className="flex gap-2 border-t border-line bg-paper px-4 py-3"
            >
              <input
                ref={inputRef}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder={listening ? "Listening..." : transcribing ? "Transcribing..." : "Ask a question..."}
                aria-label="Message Proofline AI"
                className="input flex-1"
                disabled={loading || transcribing}
                maxLength={4000}
              />
              {voiceInputSupported && (
                <button
                  type="button"
                  disabled={micDisabled}
                  title={micLabel}
                  aria-label={micLabel}
                  aria-pressed={listening}
                  onClick={() => {
                    if (listening) {
                      stopListening(false);
                    } else {
                      void startListening();
                    }
                  }}
                  className={`btn shrink-0 px-3 ${
                    listening
                      ? "border-red-500 bg-red-50 text-expired"
                      : transcribing
                        ? "border-brand bg-emerald-50 text-verified"
                        : ""
                  }`}
                >
                  {transcribing ? <SpinnerIcon /> : listening ? <StopWaveformIcon /> : <MicIcon />}
                </button>
              )}
              <button type="submit" disabled={loading || transcribing || !input.trim()} className="btn btn-primary shrink-0">
                Send
              </button>
            </form>
          </section>
        </div>
      )}
    </div>
  );
}
