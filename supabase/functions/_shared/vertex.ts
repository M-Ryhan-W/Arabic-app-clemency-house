// The Gemini model behind every AI feature. Change it here, or set the
// VERTEX_MODEL secret in Supabase to switch without editing code.
// Retirement dates: https://docs.cloud.google.com/vertex-ai/generative-ai/docs/learn/model-versions
export const VERTEX_MODEL = Deno.env.get("VERTEX_MODEL") || "gemini-3.1-flash-lite";

// Gemini 3 models are served from "global", not from single regions such as us-central1.
const VERTEX_LOCATION = "global";

export function vertexUrl(projectId: string, method: "generateContent" | "streamGenerateContent" = "generateContent"): string {
  const url = `https://aiplatform.googleapis.com/v1/projects/${projectId}/locations/${VERTEX_LOCATION}/publishers/google/models/${VERTEX_MODEL}:${method}`;
  return method === "streamGenerateContent" ? `${url}?alt=sse` : url;
}

// Thinking tokens count towards maxOutputTokens, so a tight limit on its own can cut a reply short.
const THINKING_ALLOWANCE = 512;

// Temperature is left out on purpose: Google advises keeping the default on Gemini 3.
export function generationConfig(maxReplyTokens: number, options: { json?: boolean } = {}) {
  return {
    maxOutputTokens: maxReplyTokens + THINKING_ALLOWANCE,
    thinkingConfig: { thinkingLevel: "MINIMAL" },
    ...(options.json ? { responseMimeType: "application/json" } : {}),
  };
}

// The reply text, without any thinking parts.
// deno-lint-ignore no-explicit-any
export function extractResponseText(geminiData: any): string {
  // deno-lint-ignore no-explicit-any
  const parts: any[] = geminiData?.candidates?.[0]?.content?.parts || [];
  return parts.filter((part) => !part.thought && part.text).map((part) => part.text).join("");
}
