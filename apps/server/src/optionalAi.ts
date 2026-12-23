import type { CoachingCard } from "@unify/shared";

export async function maybeEnrichCard(card: CoachingCard): Promise<CoachingCard> {
  const openai = process.env.OPENAI_API_KEY;
  const anthropic = process.env.ANTHROPIC_API_KEY;
  if (!openai && !anthropic) return card;

  const prompt = `You are a real-estate ISA coach for Unify Real Estate Team, brokered by eXp Realty.
Rewrite nothing that quotes a home value, CMA, cash offer, or commission.
If the lead opted out, only acknowledge and end.
If they are signed or listed, only respect representation and end.
Return JSON with responses (2-3 short spoken lines), followUpQuestion, tonalityCue.
Utterance: ${card.utterance}
Current card: ${JSON.stringify({
    detected: card.detected,
    responses: card.responses,
    followUpQuestion: card.followUpQuestion,
  })}`;

  try {
    if (openai) {
      const response = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${openai}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: "gpt-4o-mini",
          temperature: 0.2,
          messages: [{ role: "user", content: prompt }],
        }),
      });
      if (!response.ok) return card;
      const data = (await response.json()) as {
        choices?: { message?: { content?: string } }[];
      };
      return mergeModelCard(card, data.choices?.[0]?.message?.content);
    }

    const response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "x-api-key": anthropic as string,
        "anthropic-version": "2023-06-01",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "claude-3-5-haiku-latest",
        max_tokens: 400,
        messages: [{ role: "user", content: prompt }],
      }),
    });
    if (!response.ok) return card;
    const data = (await response.json()) as { content?: { text?: string }[] };
    return mergeModelCard(card, data.content?.[0]?.text);
  } catch {
    return card;
  }
}

function mergeModelCard(card: CoachingCard, content?: string): CoachingCard {
  if (!content) return card;
  const match = content.match(/\{[\s\S]*\}/);
  if (!match) return card;
  try {
    const parsed = JSON.parse(match[0]) as {
      responses?: string[];
      followUpQuestion?: string;
      tonalityCue?: string;
    };
    if (card.complianceAction && card.complianceAction !== "none") return card;
    return {
      ...card,
      responses: parsed.responses?.slice(0, 3) ?? card.responses,
      followUpQuestion: parsed.followUpQuestion ?? card.followUpQuestion,
      tonalityCue: parsed.tonalityCue ?? card.tonalityCue,
    };
  } catch {
    return card;
  }
}

export async function lookupFubPerson(contactId: string): Promise<Record<string, unknown> | null> {
  const key = process.env.FUB_API_KEY;
  if (!key || !contactId) return null;
  try {
    const response = await fetch(`https://api.followupboss.com/v1/people/${encodeURIComponent(contactId)}`, {
      headers: {
        Authorization: `Basic ${Buffer.from(`${key}:`).toString("base64")}`,
        Accept: "application/json",
      },
    });
    if (!response.ok) return null;
    return (await response.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
}
