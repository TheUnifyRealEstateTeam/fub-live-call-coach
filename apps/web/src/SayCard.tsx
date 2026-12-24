import type { CoachingCard } from "@unify/shared";

export function SayCard({
  card,
  pinned = false,
  onTogglePin,
}: {
  card: CoachingCard | null;
  pinned?: boolean;
  onTogglePin?: () => void;
}) {
  if (!card) {
    return <p className="muted say-empty">The exact line to say appears here.</p>;
  }
  const badge = card.badge && card.badge !== "none" ? card.badge : "";
  return (
    <article className={`say-card ${badge}${pinned ? " pinned" : ""}`}>
      <div className="say-card-top">
        <p className="say-label">{card.shortLabel || card.detected}</p>
        {onTogglePin && (
          <button
            type="button"
            className={`say-hold${pinned ? " on" : ""}`}
            aria-pressed={pinned}
            onClick={onTogglePin}
          >
            {pinned ? "Pinned" : "Hold"}
          </button>
        )}
      </div>
      {badge && <span className={`say-badge ${badge}`}>{badge === "red" ? "Stop" : "Agent"}</span>}
      <p className="say-line">{card.sayLine || card.responses[0]}</p>
    </article>
  );
}
