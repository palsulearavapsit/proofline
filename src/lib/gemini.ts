import "server-only";
import { GoogleGenAI, type Content, type FunctionDeclaration, type Part } from "@google/genai";

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

export interface GeminiCopilotResult {
  reply: string;
  toolsUsed: string[];
  mode: "live" | "fallback";
}

const DEFAULT_MODEL = "gemini-2.5-flash";
const MAX_TOOL_ROUNDS = 4;

export async function runGeminiCopilot(opts: {
  messages: ChatTurn[];
  systemInstruction: string;
  declarations: FunctionDeclaration[];
  executeTool: (name: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
  fallback: () => Promise<{ reply: string; toolsUsed: string[] }>;
}): Promise<GeminiCopilotResult> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    const fb = await opts.fallback();
    return { ...fb, mode: "fallback" };
  }

  const toolsUsed = new Set<string>();
  try {
    const ai = new GoogleGenAI({ apiKey });
    const model = process.env.GEMINI_MODEL?.trim() || DEFAULT_MODEL;
    const contents: Content[] = opts.messages.map((m) => ({
      role: m.role === "assistant" ? "model" : "user",
      parts: [{ text: m.content }],
    }));

    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const response = await ai.models.generateContent({
        model,
        contents,
        config: {
          systemInstruction: opts.systemInstruction,
          tools: opts.declarations.length ? [{ functionDeclarations: opts.declarations }] : undefined,
        },
      });

      const functionCalls = response.functionCalls;
      if (functionCalls && functionCalls.length > 0) {
        const modelContent = response.candidates?.[0]?.content ?? {
          role: "model",
          parts: functionCalls.map((fc) => ({ functionCall: fc })),
        };
        contents.push(modelContent);

        const responseParts: Part[] = [];
        for (const fc of functionCalls) {
          const name = fc.name ?? "";
          if (!name) continue;
          toolsUsed.add(name);
          const args = (fc.args && typeof fc.args === "object" ? fc.args : {}) as Record<string, unknown>;
          const result = await opts.executeTool(name, args);
          responseParts.push({
            functionResponse: {
              name,
              response: result,
            },
          });
        }
        contents.push({ role: "user", parts: responseParts });
        continue;
      }

      const text = response.text?.trim();
      if (text) {
        return { reply: text, toolsUsed: [...toolsUsed], mode: "live" };
      }
      break;
    }

    // One final synthesis turn without tools if tool rounds were exhausted
    const finalRes = await ai.models.generateContent({
      model,
      contents,
      config: { systemInstruction: opts.systemInstruction },
    });
    const finalText = finalRes.text?.trim();
    if (finalText) {
      return { reply: finalText, toolsUsed: [...toolsUsed], mode: "live" };
    }
  } catch {
    // Graceful degradation on API/rate-limit/network errors
  }

  const fb = await opts.fallback();
  return {
    reply: fb.reply,
    toolsUsed: [...new Set([...toolsUsed, ...fb.toolsUsed])],
    mode: "fallback",
  };
}
