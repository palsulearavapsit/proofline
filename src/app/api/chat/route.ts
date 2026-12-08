import { NextResponse } from "next/server";
import { currentUser } from "@/lib/auth";
import {
  buildFallbackResponse,
  declarationsForRole,
  executeRoleTool,
  systemInstructionForRole,
  type CopilotIdentity,
} from "@/lib/chat-tools";
import { runGeminiCopilot, type ChatTurn } from "@/lib/gemini";

const MAX_TURNS = 12;
const MAX_MESSAGE_CHARS = 4000;

const VOICE_SYSTEM_SUFFIX = `

VOICE CONVERSATION MODE:
- Keep responses concise, natural, and spoken-friendly (2-4 crisp sentences per turn).
- Do not output giant Markdown tables, raw JSON dumps, or heavy formatting.
- End with a clear follow-up prompt or the next interview question.`;

function sanitizeMessages(raw: unknown): ChatTurn[] | null {
  if (!Array.isArray(raw)) return null;
  const sanitized: ChatTurn[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const role = (item as { role?: unknown }).role;
    const content = (item as { content?: unknown }).content;
    if ((role !== "user" && role !== "assistant") || typeof content !== "string") continue;
    const trimmed = content.trim().slice(0, MAX_MESSAGE_CHARS);
    if (!trimmed) continue;
    sanitized.push({ role, content: trimmed });
  }
  const windowed = sanitized.slice(-MAX_TURNS);
  if (!windowed.length || windowed[windowed.length - 1].role !== "user") return null;
  return windowed;
}

export async function POST(req: Request) {
  const user = await currentUser();
  if (!user) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }
  if (user.role !== "uni_admin" && !user.tenant_id) {
    return NextResponse.json({ error: "Tenant scope missing from session." }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const messages = sanitizeMessages((body as { messages?: unknown })?.messages);
  if (!messages) {
    return NextResponse.json({ error: "Provide a non-empty messages array ending with a user message." }, { status: 400 });
  }

  const identity: CopilotIdentity = {
    userId: user.id,
    role: user.role,
    tenantId: user.tenant_id,
    universityId: user.university_id,
    studentId: user.student_id,
    department: user.branch,
    name: user.name,
    tenantName: user.tenant_name,
  };

  const voiceMode = (body as { voiceMode?: unknown })?.voiceMode === true;
  const systemInstruction = voiceMode
    ? `${systemInstructionForRole(identity.role)}${VOICE_SYSTEM_SUFFIX}`
    : systemInstructionForRole(identity.role);

  const lastUserMessage = messages[messages.length - 1].content;
  const result = await runGeminiCopilot({
    messages,
    systemInstruction,
    declarations: declarationsForRole(identity.role),
    executeTool: (name, args) => executeRoleTool(identity, name, args),
    fallback: () => buildFallbackResponse(identity, lastUserMessage),
  });

  return NextResponse.json(result);
}
