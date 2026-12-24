import type { CoachingCard } from "@unify/shared";
import { containsForbiddenLanguage, sanitizeText } from "./guardrails.js";
import { withLivePrompt } from "./livePrompt.js";

export function paidAiConfigured(): boolean {
  return Boolean(
    process.env.OPENAI_API_KEY?.trim() ||
      process.env.ANTHROPIC_API_KEY?.trim() ||
      process.env.DEEPGRAM_API_KEY?.trim(),
  );
}

export function languageModelConfigured(): boolean {
  return Boolean(process.env.OPENAI_API_KEY?.trim() || process.env.ANTHROPIC_API_KEY?.trim());
}

export function deepgramConfigured(): boolean {
  return Boolean(process.env.DEEPGRAM_API_KEY?.trim());
}

function lockedCompliance(card: CoachingCard): boolean {
  return (
    card.category === "dnc" ||
    card.category === "representation" ||
    card.category === "commission" ||
    card.category === "valuation" ||
    card.complianceAction === "log-dnc" ||
    card.complianceAction === "respect-representation" ||
    card.complianceAction === "refer-to-agent"
  );
}

function usableSayLine(text: string): string | null {
  const clean = sanitizeText(text.replace(/\s+/g, " ").trim());
  if (!clean || clean.length > 180) return null;
  if (containsForbiddenLanguage(clean)) return null;
  const sentences = clean.match(/[^.!?]+[.!?]+|[^.!?]+$/g) ?? [clean];
  if (sentences.length > 2) return null;
  return clean;
}

function recentConversationBlock(recentLines: string[]): string {
  const lines = recentLines.map((line) => line.trim()).filter(Boolean).slice(-6);
  if (!lines.length) return "";
  return `Recent conversation:\n${lines.join("\n")}\n`;
}

async function completeSayLine(
  utterance: string,
  fallback: string,
  recentLines: string[] = [],
): Promise<string | null> {
  const openai = process.env.OPENAI_API_KEY?.trim();
  const anthropic = process.env.ANTHROPIC_API_KEY?.trim();
  const system =
    "You coach a Unify Real Estate Team ISA. Reply with ONLY the exact 1-2 short sentences the ISA should say next. Never quote home value, CMA, cash offer, or commission. Never continue after a do-not-call or signed-agent request. Keep Unify brand phone (609) 757-9647 if a number is needed. Use the recent conversation. Do not repeat the saved script line.";
  const user = `${recentConversationBlock(recentLines)}Lead said: ${utterance}\nSaved script line: ${fallback}\nReturn only the spoken line.`;

  if (openai) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    try {
      const response = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${openai}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: "gpt-4o-mini",
          temperature: 0.2,
          max_tokens: 80,
          messages: [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        console.warn("OpenAI refine failed", { status: response.status });
      } else {
        const data = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> };
        const line = usableSayLine(data.choices?.[0]?.message?.content ?? "");
        if (line) return line;
      }
    } catch {
      console.warn("OpenAI refine failed", { status: 0 });
    } finally {
      clearTimeout(timer);
    }
  }

  if (anthropic) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    try {
      const response = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "x-api-key": anthropic,
          "anthropic-version": "2023-06-01",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: "claude-haiku-4-5",
          max_tokens: 80,
          temperature: 0.2,
          system,
          messages: [{ role: "user", content: user }],
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        console.warn("Anthropic refine failed", { status: response.status });
        return null;
      }
      const data = (await response.json()) as { content?: Array<{ text?: string }> };
      return usableSayLine(data.content?.[0]?.text ?? "");
    } catch {
      console.warn("Anthropic refine failed", { status: 0 });
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  return null;
}

export async function refineCoachingCard(
  card: CoachingCard,
  utterance: string,
  allowPaidAi: boolean,
  recentLines: string[] = [],
): Promise<CoachingCard> {
  const live = withLivePrompt(card);
  if (!allowPaidAi || !languageModelConfigured() || lockedCompliance(live)) return live;
  const fallback = live.sayLine || live.responses[0] || "";
  const refined = await completeSayLine(utterance, fallback, recentLines);
  if (!refined) return live;
  if (refined === fallback) return live;
  if (live.shortLabel === "Keep Listening") {
    return {
      ...live,
      sayLine: refined,
      shortLabel: refined.trim().endsWith("?") ? "Next Question" : "Suggested Line",
    };
  }
  return { ...live, sayLine: refined };
}

export type DeepgramTranscript = { ok: true; text: string } | { ok: false };

export async function transcribeWithDeepgram(audio: Buffer, contentType: string): Promise<DeepgramTranscript> {
  const key = process.env.DEEPGRAM_API_KEY?.trim();
  if (!key || audio.length === 0) return { ok: false };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch("https://api.deepgram.com/v1/listen?model=nova-2&smart_format=true", {
      method: "POST",
      headers: {
        Authorization: `Token ${key}`,
        "Content-Type": contentType || "audio/wav",
      },
      body: audio,
      signal: controller.signal,
    });
    if (!response.ok) {
      console.warn("Deepgram transcribe failed", { status: response.status });
      return { ok: false };
    }
    const data = (await response.json()) as {
      results?: { channels?: Array<{ alternatives?: Array<{ transcript?: string }> }> };
    };
    const text = data.results?.channels?.[0]?.alternatives?.[0]?.transcript?.trim() ?? "";
    return { ok: true, text };
  } catch {
    console.warn("Deepgram transcribe failed", { status: 0 });
    return { ok: false };
  } finally {
    clearTimeout(timer);
  }
}
