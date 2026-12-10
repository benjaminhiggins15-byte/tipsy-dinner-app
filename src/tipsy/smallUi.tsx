// Small, self-contained presentational components extracted from App.tsx
// (pure move, no behavior change): the generic "coming soon" placeholder
// screen (with its back arrow icon), and the recipe-generating typing dots.

function Placeholder({ title, back, kind, recipeId, groupingId, postId }: { title: string; back: () => void; kind?: "dish" | "menu"; recipeId?: string; groupingId?: string; postId?: string }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
      <div style={{ padding: "32px 24px 14px", flexShrink: 0 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 6 }}>
          <button onClick={back} aria-label="Back" style={{ background: "transparent", border: "none", padding: 0, cursor: "pointer", color: "#185FA5", display: "flex", alignItems: "center" }}>
            <BackArrow />
          </button>
        </div>
        <div style={{ fontFamily: "'Inter', sans-serif", fontSize: 28, fontWeight: 700, textTransform: "uppercase", color: "#042C53" }}>
          {title}
        </div>
      </div>
      <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", padding: 24, flexDirection: "column", gap: 16 }}>
        <div style={{ width: 32, height: 1, background: "#85B7EB" }} />
        <div style={{ fontFamily: "'Inter', sans-serif", fontSize: 20, fontWeight: 700, textTransform: "uppercase", color: "#042C53", textAlign: "center" }}>
          coming soon
        </div>
        <div style={{ fontSize: 12, color: "#185FA5", letterSpacing: "0.04em" }}>
          we're still simmering this one.
        </div>
      </div>
    </div>
  );
}

function BackArrow() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M19 12H5" />
      <path d="M12 19l-7-7 7-7" />
    </svg>
  );
}

function RecipeGeneratingIndicator() {
  return (
    <div style={{
      alignSelf: "flex-start",
      display: "flex",
      gap: 4,
      alignItems: "center",
      padding: "4px 0",
    }}>
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          style={{
            width: 4,
            height: 4,
            borderRadius: "50%",
            background: "rgba(35,60,0,0.5)",
            display: "inline-block",
            animation: `tipsyRecipeDot 1.4s ease-in-out ${i * 0.25}s infinite`,
          }}
        />
      ))}
      <style>{`@keyframes tipsyRecipeDot { 0%,100% { opacity: 0.2; transform: scale(0.8); } 50% { opacity: 0.8; transform: scale(1.1); } }`}</style>
    </div>
  );
}

export { Placeholder, BackArrow, RecipeGeneratingIndicator };
