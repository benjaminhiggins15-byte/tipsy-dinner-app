// Extracted from App.tsx (pure move, no behavior change): the recipe search
// helper (also used by AllRecipes.tsx) and the single-category Recipes list
// screen.

import { useState, useRef, useEffect, useMemo } from "react";
import { type Screen } from "./appTypes";
import { type Recipe, normalizeStep, deleteCustomCategory } from "./data";
import { IconBook } from "@tabler/icons-react";

/* ---------------- Recipe List Search ---------------- */
// Shared by Recipes and AllRecipes. matchedFields is computed but not yet
// surfaced in the UI — it exists so ranking/highlighting can be added later
// without redoing the matching logic.
type RecipeSearchField = "title" | "description" | "ingredients" | "steps" | "notes";

export function searchRecipes(recipes: Recipe[], query: string): { recipe: Recipe; matchedFields: Set<RecipeSearchField> }[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const results: { recipe: Recipe; matchedFields: Set<RecipeSearchField> }[] = [];
  for (const recipe of recipes) {
    const matchedFields = new Set<RecipeSearchField>();
    if (recipe.title?.toLowerCase().includes(q)) matchedFields.add("title");
    if (recipe.description?.toLowerCase().includes(q)) matchedFields.add("description");
    if ((recipe.ingredients ?? []).some((ing) => ing.name.toLowerCase().includes(q))) matchedFields.add("ingredients");
    if ((recipe.steps ?? []).some((step) => {
      const { title, instruction } = normalizeStep(step);
      return title.toLowerCase().includes(q) || instruction.toLowerCase().includes(q);
    })) matchedFields.add("steps");
    if ((recipe.cookEvents ?? []).some((e) => (e.note ?? "").toLowerCase().includes(q))) matchedFields.add("notes");
    if (matchedFields.size > 0) results.push({ recipe, matchedFields });
  }
  return results;
}

/* ---------------- Recipes List ---------------- */
export function Recipes({
  categoryKey,
  categoryLabel,
  push,
  back,
  recipesByCategory,
  clearRecipeCache,
  ensureRecipesLoaded,
}: {
  categoryKey: string;
  categoryLabel: string;
  push: (s: Screen) => void;
  back: () => void;
  recipesByCategory: Record<string, Recipe[]>;
  clearRecipeCache?: (categoryKey: string) => void;
  ensureRecipesLoaded?: (categoryKey: string, categoryLabel: string) => Promise<void>;
}) {
  const recipes = recipesByCategory[categoryKey] ?? [];
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchFocused, setSearchFocused] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!recipesByCategory[categoryKey]) {
      ensureRecipesLoaded?.(categoryKey, categoryLabel);
    }
  }, [categoryKey, recipesByCategory[categoryKey], categoryLabel, ensureRecipesLoaded]);

  const trimmedQuery = searchQuery.trim();
  const filteredRecipes = useMemo(() => {
    if (!trimmedQuery) return recipes;
    return searchRecipes(recipes, trimmedQuery).map((m) => m.recipe);
  }, [recipes, trimmedQuery]);

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
      {/* Header */}
      <div style={{ height: 56, display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0 24px", flexShrink: 0 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <button
            onClick={back}
            aria-label="Back"
            style={{ background: "transparent", border: "none", padding: 0, cursor: "pointer", display: "flex", alignItems: "center" }}
          >
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="rgba(35,60,0,0.6)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="15 18 9 12 15 6" />
            </svg>
          </button>
          <div style={{ display: "flex", flexDirection: "column", gap: 1 }}>
            <div style={{ fontFamily: "Inter, sans-serif", fontSize: 13, fontWeight: 500, letterSpacing: "0.1em", textTransform: "uppercase", color: "#233C00" }}>
              {categoryLabel}
            </div>
            <div style={{ fontFamily: "Inter, sans-serif", fontSize: 11, fontWeight: 400, color: "rgba(35,60,0,0.35)" }}>
              {recipes.length} {recipes.length === 1 ? "recipe" : "recipes"}
            </div>
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
          <button
            onClick={() => setSearchOpen((v) => !v)}
            aria-label="Search recipes"
            style={{ background: "transparent", border: "none", padding: 0, cursor: "pointer", display: "flex", alignItems: "center" }}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="rgba(35,60,0,0.5)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="11" cy="11" r="7" />
              <line x1="21" y1="21" x2="16.65" y2="16.65" />
            </svg>
          </button>
          <button
            onClick={() => push({ name: "editcategory", categoryKey })}
            aria-label="Edit category"
            style={{ background: "transparent", border: "none", padding: 0, cursor: "pointer", display: "flex", alignItems: "center" }}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="rgba(35,60,0,0.5)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 20h9" />
              <path d="M16.5 3.5a2.121 2.121 0 013 3L7 19l-4 1 1-4L16.5 3.5z" />
            </svg>
          </button>
          <button
            onClick={() => setConfirmDelete(true)}
            aria-label="Delete category"
            style={{ background: "transparent", border: "none", padding: 0, cursor: "pointer", display: "flex", alignItems: "center" }}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="rgba(35,60,0,0.5)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="3 6 5 6 21 6" />
              <path d="M19 6l-1 14a2 2 0 01-2 2H8a2 2 0 01-2-2L5 6" />
              <path d="M10 11v6M14 11v6" />
            </svg>
          </button>
        </div>
      </div>

      {/* Search bar */}
      {searchOpen && (
        <div style={{ padding: "0 20px 10px", flexShrink: 0 }}>
          <div style={{
            display: "flex", alignItems: "center", gap: 8,
            background: "transparent",
            borderBottom: `1px solid ${searchFocused ? "rgba(35,60,0,0.3)" : "rgba(35,60,0,0.12)"}`,
            padding: "8px 0 10px",
          }}>
            <input
              ref={searchInputRef}
              autoFocus
              className="recipe-search-input"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onFocus={() => setSearchFocused(true)}
              onBlur={() => setSearchFocused(false)}
              placeholder="search recipes"
              style={{
                flex: 1, background: "transparent", border: "none", outline: "none",
                fontFamily: "Inter, sans-serif", fontSize: 16, fontWeight: 400, color: "#233C00",
              }}
            />
            <button
              onClick={() => {
                if (searchQuery) {
                  setSearchQuery("");
                  searchInputRef.current?.focus();
                } else {
                  setSearchOpen(false);
                }
              }}
              aria-label={searchQuery ? "Clear search" : "Close search"}
              style={{ background: "transparent", border: "none", padding: 0, cursor: "pointer", display: "flex", alignItems: "center", flexShrink: 0 }}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="rgba(35,60,0,0.5)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>
          <style>{`.recipe-search-input::placeholder { color: rgba(35,60,0,0.3); }`}</style>
        </div>
      )}

      {/* Recipe List */}
      <div style={{ flex: 1, overflowY: "auto", padding: "4px 20px 16px", display: "flex", flexDirection: "column", gap: 10 }}>
        {trimmedQuery && filteredRecipes.length === 0 && (
          <div style={{
            fontFamily: "Fraunces, serif",
            fontStyle: "italic",
            fontSize: 14,
            color: "rgba(35,60,0,0.4)",
            textAlign: "center",
            padding: "40px 0",
          }}>
            nothing matches "{trimmedQuery}" — try another word.
          </div>
        )}
        {filteredRecipes.map((r, i) => (
          <div
            key={i}
            onClick={() => push({ name: "recipe", recipe: r, categoryLabel, categoryKey })}
            style={{
              height: 80,
              background: "rgba(35,60,0,0.06)",
              border: "1px solid rgba(35,60,0,0.1)",
              borderRadius: 14,
              display: "flex",
              alignItems: "center",
              padding: "0 18px",
              gap: 14,
              flexShrink: 0,
              cursor: "pointer",
            }}
          >
            {/* Thumbnail — photo if the recipe has one, else the existing icon placeholder */}
            <div style={{
              width: 40, height: 40, minWidth: 40,
              borderRadius: 10,
              background: "rgba(35,60,0,0.06)",
              display: "flex", alignItems: "center", justifyContent: "center",
              flexShrink: 0,
              overflow: "hidden",
            }}>
              {r.photo_url ? (
                <img
                  src={`${r.photo_url}?v=${r.photo_version ?? 0}`}
                  alt=""
                  loading="lazy"
                  style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
                />
              ) : (
                <IconBook size={22} stroke={1.5} color="rgba(35,60,0,0.2)" />
              )}
            </div>

            {/* Recipe info */}
            <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 3, minWidth: 0 }}>
              <div style={{
                fontFamily: "Inter, sans-serif",
                fontSize: 14,
                fontWeight: 700,
                letterSpacing: "0.06em",
                textTransform: "capitalize",
                color: "#233C00",
                lineHeight: 1.2,
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
              }}>
                {r.title}
              </div>
              <div style={{
                fontFamily: "Fraunces, serif",
                fontStyle: "italic",
                fontWeight: 300,
                fontSize: 12,
                color: "rgba(35,60,0,0.45)",
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
              }}>
                {r.description}
              </div>
              {r.yield && (
                <div style={{
                  fontFamily: "Inter, sans-serif",
                  fontSize: 10,
                  fontWeight: 500,
                  letterSpacing: "0.06em",
                  textTransform: "uppercase",
                  color: "rgba(35,60,0,0.25)",
                }}>
                  {r.yield}
                </div>
              )}
            </div>

            {/* Chevron */}
            <div style={{ flexShrink: 0 }}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="rgba(35,60,0,0.2)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="9 18 15 12 9 6" />
              </svg>
            </div>
          </div>
        ))}
      </div>

      {/* Delete confirmation modal */}
      {confirmDelete && (
        <div
          onClick={() => setConfirmDelete(false)}
          style={{
            position: "absolute",
            inset: 0,
            background: "rgba(35,60,0,0.25)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 20,
            padding: 24,
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              background: "#FAF7F2",
              borderRadius: 16,
              padding: "24px 20px",
              width: "100%",
              maxWidth: 280,
              display: "flex",
              flexDirection: "column",
              gap: 8,
              border: "0.5px solid rgba(35,60,0,0.1)",
            }}
          >
            <div style={{
              fontFamily: "'Inter', sans-serif",
              fontSize: 16,
              fontWeight: 700,
              letterSpacing: "0.04em",
              textTransform: "uppercase",
              color: "#233C00",
              textAlign: "center",
            }}>
              Delete this category?
            </div>
            <div style={{
              fontFamily: "'Inter', sans-serif",
              fontSize: 13,
              color: "#233C00",
              textAlign: "center",
              marginBottom: 12,
            }}>
              Your recipes will remain in your library.
            </div>
            <button
              onClick={() => setConfirmDelete(false)}
              style={{
                width: "100%",
                padding: "12px",
                borderRadius: 10,
                background: "transparent",
                border: "0.5px solid rgba(35,60,0,0.1)",
                color: "#233C00",
                fontFamily: "'Inter', sans-serif",
                fontSize: 13,
                fontWeight: 500,
                cursor: "pointer",
              }}
            >
              Cancel
            </button>
            <button
              onClick={async () => {
                await deleteCustomCategory(categoryKey);
                clearRecipeCache?.(categoryKey);
                setConfirmDelete(false);
                back();
              }}
              style={{
                width: "100%",
                padding: "12px",
                borderRadius: 10,
                background: "#B85C5C",
                border: "none",
                color: "#FAF7F2",
                fontFamily: "'Inter', sans-serif",
                fontSize: 13,
                fontWeight: 500,
                cursor: "pointer",
              }}
            >
              Delete
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
