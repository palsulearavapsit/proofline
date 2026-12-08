import { NextResponse } from "next/server";
import { GoogleGenAI } from "@google/genai";
import { currentUser } from "@/lib/auth";

const MAX_AUDIO_BYTES = 10 * 1024 * 1024;
const ALLOWED_MIME_TYPES = new Set(["audio/webm", "audio/mp4", "audio/ogg", "audio/mpeg", "audio/wav"]);
const DEFAULT_MODEL = "gemini-2.5-flash";

function normalizeMimeType(rawType: string): string {
  const base = rawType.split(";")[0].trim().toLowerCase();
  if (ALLOWED_MIME_TYPES.has(base)) return base;
  if (base === "video/webm") return "audio/webm";
  return "audio/webm";
}

export async function POST(req: Request) {
  const user = await currentUser();
  if (!user) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  let formData: FormData;
  try {
    formData = await req.formData();
  } catch {
    return NextResponse.json({ error: "Invalid multipart form data." }, { status: 400 });
  }

  const audio = formData.get("audio");
  if (!(audio instanceof Blob) || audio.size === 0) {
    return NextResponse.json({ error: "Provide a non-empty audio recording." }, { status: 400 });
  }
  if (audio.size > MAX_AUDIO_BYTES) {
    return NextResponse.json({ error: "Audio recording exceeds 10 MB limit." }, { status: 413 });
  }

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    return NextResponse.json(
      { error: "Server speech transcription is not configured (GEMINI_API_KEY missing)." },
      { status: 503 },
    );
  }

  try {
    const buffer = Buffer.from(await audio.arrayBuffer());
    const mimeType = normalizeMimeType(audio.type || "audio/webm");
    const ai = new GoogleGenAI({ apiKey });
    const model = process.env.GEMINI_MODEL?.trim() || DEFAULT_MODEL;

    const response = await ai.models.generateContent({
      model,
      contents: [
        {
          role: "user",
          parts: [
            { inlineData: { data: buffer.toString("base64"), mimeType } },
            { text: "Transcribe this spoken user query accurately into plain English text. Return only the transcription with no commentary." },
          ],
        },
      ],
    });

    const transcript = (response.text ?? "").trim();
    return NextResponse.json({ transcript });
  } catch {
    return NextResponse.json(
      { error: "Could not transcribe audio right now. Please try typing or try again." },
      { status: 502 },
    );
  }
}
