// Extracted from App.tsx (pure move, no behavior change): the Recipes-tab
// category grid screen, including the "View all" entry point and the
// received-recipes pending pill (relocated here from Home).

import { useState, useEffect } from "react";
import { type Screen } from "./appTypes";
import { getAllCategories, getRecipesForCategory, type PendingReceivedRecipe, getPendingReceivedRecipes } from "./data";
import { IconBook } from "@tabler/icons-react";
import { DishIcon } from "./LogCookTypePicker";

/* ---------------- Categories ---------------- */
export function Categories({ push, back, isTabRoot, ensureRecipesLoaded }: { push: (s: Screen) => void; back: () => void; isTabRoot: boolean; ensureRecipesLoaded?: (categoryKey: string, categoryLabel: string) => Promise<void> }) {
  const [cats, setCats] = useState<{ key: string; label: string; gradient: string }[]>([]);
  const [recipeCounts, setRecipeCounts] = useState<Record<string, number>>({});
  const [pendingReceived, setPendingReceived] = useState<PendingReceivedRecipe[]>([]);

  // Independent from Home's own slim-summary fetch of the same function —
  // this one loads the full list, used for the pending-count button's count
  // and passed straight through to the ReceivedPending screen it opens.
  useEffect(() => {
    let ignore = false;
    (async () => {
      const items = await getPendingReceivedRecipes();
      if (ignore) return;
      setPendingReceived(items);
    })();
    return () => {
      ignore = true;
    };
  }, []);

  useEffect(() => {
    let ignore = false;
    async function loadCategories() {
      const categories = await getAllCategories();
      if (ignore) return;

      // Fetch all recipe counts in parallel
      const counts: Record<string, number> = {};
      await Promise.all(
        categories.map(async (cat) => {
          const recipes = await getRecipesForCategory(cat.key, cat.label);
          counts[cat.key] = recipes.length;
        })
      );

      if (ignore) return;
      // Single batched update — both categories and counts set together
      setCats(categories);
      setRecipeCounts(counts);
    }
    loadCategories();
    return () => {
      ignore = true;
    };
  }, []);

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
      {/* Header */}
      <div style={{ height: 56, display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0 24px", flexShrink: 0 }}>
        <div style={{ fontFamily: "Inter, sans-serif", fontSize: 13, fontWeight: 500, letterSpacing: "0.1em", textTransform: "uppercase", color: "#233C00" }}>
          Recipes
        </div>
        <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
          <button
            onClick={async () => {
              await ensureRecipesLoaded?.("__all__", "All Recipes");
              push({ name: "allrecipes" });
            }}
            aria-label="View all recipes"
            style={{
              height: 32,
              padding: "0 14px",
              borderRadius: 16,
              border: "1px solid rgba(35,60,0,0.25)",
              background: "transparent",
              display: "flex", alignItems: "center", justifyContent: "center",
              cursor: "pointer",
              fontFamily: "Inter, sans-serif",
              fontSize: 12,
              fontWeight: 500,
              letterSpacing: "0.04em",
              color: "#233C00",
              whiteSpace: "nowrap",
            }}
          >
            View all
          </button>
          <button
            onClick={() => push({ name: "dishesMenusList" })}
            aria-label="Dishes & Menus"
            style={{
              height: 32,
              padding: "0 14px",
              borderRadius: 16,
              border: "1px solid rgba(35,60,0,0.25)",
              background: "transparent",
              display: "flex", alignItems: "center", justifyContent: "center",
              gap: 6,
              cursor: "pointer",
              fontFamily: "Inter, sans-serif",
              fontSize: 11,
              fontWeight: 600,
              letterSpacing: "0.05em",
              textTransform: "uppercase",
              color: "#233C00",
              whiteSpace: "nowrap",
            }}
          >
            <DishIcon />
            Dishes & Menus
          </button>
        </div>
      </div>

      {/* Compact pending-received control — relocated here from Home. Quiet,
          hairline styling (not a heavy tile); opens the existing
          ReceivedPending list screen. Surface/nav only, same functions. */}
      {pendingReceived.length > 0 && (
        <div style={{ flexShrink: 0, padding: "0 20px 12px" }}>
          <button
            onClick={() => push({ name: "receivedPending", items: pendingReceived })}
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              padding: "8px 14px",
              borderRadius: 20,
              border: "1px solid rgba(35,60,0,0.15)",
              background: "rgba(35,60,0,0.04)",
              cursor: "pointer",
              fontFamily: "Inter, sans-serif",
              fontSize: 12,
              fontWeight: 500,
              color: "#233C00",
            }}
          >
            Received ({pendingReceived.length})
          </button>
        </div>
      )}

      {/* Grid */}
      <div style={{ flex: 1, overflowY: "auto", padding: "8px 20px 16px" }}>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(2, 1fr)", gridAutoRows: "160px", gap: 12 }}>
          {/* New category card */}
          <div
            onClick={() => push({ name: "newcategory" })}
            style={{
              background: "rgba(35,60,0,0.04)",
              border: "1px dashed rgba(35,60,0,0.2)",
              borderRadius: 16,
              display: "flex", alignItems: "center", justifyContent: "center",
              cursor: "pointer",
            }}
          >
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="rgba(35,60,0,0.25)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <line x1="12" y1="5" x2="12" y2="19" />
              <line x1="5" y1="12" x2="19" y2="12" />
            </svg>
          </div>
          {cats.map((c) => {
            const count = recipeCounts[c.key] ?? 0;
            return (
              <div
                key={c.key}
                onClick={async () => {
                  await ensureRecipesLoaded?.(c.key, c.label);
                  push({ name: "recipes", categoryKey: c.key, categoryLabel: c.label });
                }}
                style={{
                  background: "rgba(35,60,0,0.06)",
                  border: "1px solid rgba(35,60,0,0.1)",
                  borderRadius: 16,
                  display: "flex", flexDirection: "column",
                  justifyContent: "space-between",
                  padding: 16,
                  cursor: "pointer",
                }}
              >
                <div style={{ fontSize: 28, lineHeight: 1 }}>
                  <IconBook size={28} stroke={1.5} color="rgba(35,60,0,0.2)" />
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                  <div style={{ fontFamily: "Inter, sans-serif", fontSize: 11, fontWeight: 400, color: "rgba(35,60,0,0.4)" }}>
                    {count} {count === 1 ? "recipe" : "recipes"}
                  </div>
                  <div style={{ fontFamily: "Inter, sans-serif", fontSize: 15, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", color: "#233C00", lineHeight: 1.15 }}>
                    {c.label}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
