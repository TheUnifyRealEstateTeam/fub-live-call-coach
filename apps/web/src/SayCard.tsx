import type { CoachingCard } from "@unify/shared";

export function SayCard({ card }: { card: CoachingCard | null }) {
  if (!card) {
    return <p className="muted say-empty">The exact line to say appears here.</p>;
  }
  const badge = card.badge && card.badge !== "none" ? card.badge : "";
  return (
    <article className={`say-card ${badge}`}>
      <p className="say-label">{card.shortLabel || card.detected}</p>
      {badge && <span className={`say-badge ${badge}`}>{badge === "red" ? "Stop" : "Agent"}</span>}
      <p className="say-line">{card.sayLine || card.responses[0]}</p>
    </article>
  );
}
