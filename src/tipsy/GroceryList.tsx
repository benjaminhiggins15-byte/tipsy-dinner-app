// Extracted from App.tsx (pure move, no behavior change): the Grocery List
// screen (list, manual add, enrichment polling, share, clear). See "Grocery
// List" in FEATURE_SPECS.md.

import { useState, useRef, useEffect } from "react";
import { type Screen } from "./appTypes";
import {
  type GroceryItem,
  type GroceryRow,
  loadGroceryItems,
  toggleGroceryItemChecked,
  addManualGroceryItem,
  enrichGroceryItems,
  clearGroceryItems,
  groupGroceryItems,
  GROCERY_AISLE_LABELS,
  GROCERY_ENRICHMENT_HOLD_MS,
  shareGroceryList,
} from "./data";
import { logEvent } from "../lib/events";

export function GroceryList({ push, back }: { push: (s: Screen) => void; back: () => void }) {
  const [items, setItems] = useState<GroceryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [manualName, setManualName] = useState("");
  const [manualQty, setManualQty] = useState("");
  const [manualNameErr, setManualNameErr] = useState(false);
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const [isSharing, setIsSharing] = useState(false);
  const [shareConfirm, setShareConfirm] = useState(false);

  async function handleShareList() {
    if (isSharing) return;
    setIsSharing(true);
    try {
      const url = await shareGroceryList();
      if (!url) return;

      // grocery_list_shared — grocery list share link minted
      logEvent("grocery_list_shared", {});

      if (navigator.share) {
        try {
          await navigator.share({ url });
        } catch (err) {
          // User cancelled — silent fail
        }
      } else {
        await navigator.clipboard.writeText(url);
        setShareConfirm(true);
        setTimeout(() => setShareConfirm(false), 2000);
      }
    } catch (err) {
      console.error('Failed to share grocery list:', err);
    } finally {
      setIsSharing(false);
    }
  }

  useEffect(() => {
    let ignore = false;
    async function load() {
      const loaded = await loadGroceryItems();
      if (!ignore) {
        setItems(loaded);
        setLoading(false);
      }
    }
    load();
    return () => {
      ignore = true;
    };
  }, []);

  async function handleToggle(ids: string[], nextChecked: boolean) {
    setItems((prev) => prev.map((it) => (ids.includes(it.id) ? { ...it, checked: nextChecked } : it)));
    await Promise.all(ids.map((id) => toggleGroceryItemChecked(id, nextChecked)));
  }

  async function handleManualAdd() {
    const name = manualName.trim();
    if (!name) {
      setManualNameErr(true);
      return;
    }
    const quantity = manualQty.trim();
    setManualName("");
    setManualQty("");
    setManualNameErr(false);
    const insertedItems = await addManualGroceryItem(name, quantity);
    enrichGroceryItems(
      insertedItems.map((i) => ({ id: i.id, display_name: i.displayName, quantity: i.quantity }))
    ).catch((err) => console.error('Grocery enrichment failed:', err));
    setItems(await loadGroceryItems());
  }

  async function handleClear(mode: "all" | "checked") {
    await clearGroceryItems(mode);
    setShowClearConfirm(false);
    setItems(await loadGroceryItems());
  }

  const pollCountRef = useRef(0);
  useEffect(() => {
    const hasPending = items.some((it) => it.enrichmentStatus === "pending");
    if (!hasPending) {
      pollCountRef.current = 0;
      return;
    }
    if (pollCountRef.current >= 12) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      pollCountRef.current += 1;
      const fresh = await loadGroceryItems();
      if (!cancelled) setItems(fresh);
    }, 1500);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [items]);

  // Freshly-added items sit in a hold — shown only via the generic "Updating…"
  // indicator, never as raw rows that later reshuffle — until enrichment
  // resolves or GROCERY_ENRICHMENT_HOLD_MS elapses, whichever comes first.
  // Already-settled items (enriched, or pending items whose hold already
  // expired) are never gated behind this and render instantly.
  const [timedOutIds, setTimedOutIds] = useState<Set<string>>(new Set());
  const pendingTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  useEffect(() => {
    const pendingIds = new Set(items.filter((it) => it.enrichmentStatus === "pending").map((it) => it.id));

    for (const id of pendingIds) {
      if (!pendingTimersRef.current.has(id)) {
        const timer = setTimeout(() => {
          setTimedOutIds((prev) => {
            if (prev.has(id)) return prev;
            const next = new Set(prev);
            next.add(id);
            return next;
          });
        }, GROCERY_ENRICHMENT_HOLD_MS);
        pendingTimersRef.current.set(id, timer);
      }
    }

    for (const [id, timer] of pendingTimersRef.current) {
      if (!pendingIds.has(id)) {
        clearTimeout(timer);
        pendingTimersRef.current.delete(id);
        setTimedOutIds((prev) => {
          if (!prev.has(id)) return prev;
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
      }
    }
  }, [items]);

  useEffect(() => {
    return () => {
      for (const timer of pendingTimersRef.current.values()) clearTimeout(timer);
      pendingTimersRef.current.clear();
    };
  }, []);

  const heldItems = items.filter((it) => it.enrichmentStatus === "pending" && !timedOutIds.has(it.id));
  const heldIds = new Set(heldItems.map((it) => it.id));
  const visibleItems = items.filter((it) => !heldIds.has(it.id));

  const sections = groupGroceryItems(visibleItems);

  const renderRow = (row: GroceryRow, label: string | null) => (
    <div
      key={row.key}
      onClick={() => handleToggle(row.ids, !row.checked)}
      style={{ display: "flex", alignItems: "center", gap: 12, cursor: "pointer", padding: "4px 0" }}
    >
      <div
        style={{
          width: 20, height: 20, minWidth: 20,
          borderRadius: "50%",
          border: "1.5px solid rgba(35,60,0,0.3)",
          background: row.checked ? "#233C00" : "transparent",
          display: "flex", alignItems: "center", justifyContent: "center",
        }}
      >
        {row.checked && (
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="#FEE7C0" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="20 6 9 17 4 12" />
          </svg>
        )}
      </div>
      <div style={{ flex: 1, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
        {label && (
          <span
            style={{
              fontFamily: "Inter, sans-serif",
              fontSize: 15,
              fontWeight: 400,
              color: row.checked ? "rgba(35,60,0,0.35)" : row.pending ? "rgba(35,60,0,0.55)" : "#233C00",
              textDecoration: row.checked ? "line-through" : "none",
            }}
          >
            {label}
          </span>
        )}
        {row.quantityText && (
          <span
            style={{
              fontFamily: "Inter, sans-serif",
              fontSize: 13,
              fontWeight: 500,
              fontVariantNumeric: "tabular-nums",
              color: row.checked ? "rgba(35,60,0,0.25)" : "rgba(35,60,0,0.4)",
              textDecoration: row.checked ? "line-through" : "none",
              marginLeft: label ? "auto" : 0,
            }}
          >
            {row.quantityText}
          </span>
        )}
      </div>
    </div>
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
      {/* Header */}
      <div style={{ height: 56, display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0 24px", flexShrink: 0 }}>
        <div style={{ fontFamily: "Inter, sans-serif", fontSize: 13, fontWeight: 500, letterSpacing: "0.1em", textTransform: "uppercase", color: "#233C00" }}>
          Grocery List
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
          <button
            onClick={handleShareList}
            disabled={isSharing}
            aria-label="Share grocery list"
            style={{ background: "transparent", border: "none", padding: 0, cursor: isSharing ? "default" : "pointer", display: "flex", alignItems: "center" }}
          >
            {isSharing ? (
              <div
                style={{
                  width: 16, height: 16,
                  border: "1.5px solid rgba(35,60,0,0.25)",
                  borderTopColor: "rgba(35,60,0,0.6)",
                  borderRadius: "50%",
                  animation: "grocerySpin 0.8s linear infinite",
                }}
              />
            ) : (
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="rgba(35,60,0,0.5)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="18" cy="5" r="3" />
                <circle cx="6" cy="12" r="3" />
                <circle cx="18" cy="19" r="3" />
                <line x1="8.59" y1="13.51" x2="15.42" y2="17.49" />
                <line x1="15.41" y1="6.51" x2="8.59" y2="10.49" />
              </svg>
            )}
          </button>
          <button
            onClick={() => setShowClearConfirm(true)}
            aria-label="Clear list"
            style={{ background: "transparent", border: "none", padding: 0, cursor: "pointer", display: "flex", alignItems: "center" }}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="rgba(35,60,0,0.5)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="3 6 5 6 21 6" />
              <path d="M19 6l-1 14a2 2 0 01-2 2H8a2 2 0 01-2-2L5 6" />
              <path d="M10 11v6M14 11v6" />
            </svg>
          </button>
        </div>
        <style>{`@keyframes grocerySpin { to { transform: rotate(360deg); } }`}</style>
      </div>

      {/* List */}
      <div style={{ flex: 1, overflowY: "auto", padding: "4px 24px 16px" }}>
        {!loading && sections.length === 0 && heldItems.length === 0 && (
          <div
            style={{
              fontFamily: "Fraunces, serif",
              fontStyle: "italic",
              fontSize: 14,
              color: "rgba(35,60,0,0.4)",
              textAlign: "center",
              padding: "40px 0",
            }}
          >
            Your list is empty — add ingredients from a recipe, or jot down your own.
          </div>
        )}
        {heldItems.length > 0 && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              gap: 10,
              padding: "20px 0",
              borderBottom: sections.length > 0 ? "1px dotted rgba(35,60,0,0.1)" : "none",
              marginBottom: sections.length > 0 ? 4 : 0,
            }}
          >
            <div
              style={{
                width: 14, height: 14,
                border: "1.5px solid rgba(35,60,0,0.25)",
                borderTopColor: "rgba(35,60,0,0.6)",
                borderRadius: "50%",
                animation: "grocerySpin 0.8s linear infinite",
              }}
            />
            <span
              style={{
                fontFamily: "Inter, sans-serif",
                fontSize: 13,
                fontWeight: 500,
                letterSpacing: "0.04em",
                color: "rgba(35,60,0,0.6)",
              }}
            >
              Updating…
            </span>
            <style>{`@keyframes grocerySpin { to { transform: rotate(360deg); } }`}</style>
          </div>
        )}
        {sections.map((section, sectionIdx) => (
          <div
            key={section.aisle}
            style={{ padding: "12px 0", borderBottom: sectionIdx === sections.length - 1 ? "none" : "1px dotted rgba(35,60,0,0.1)" }}
          >
            <div
              style={{
                fontFamily: "Inter, sans-serif",
                fontSize: 11,
                fontWeight: 500,
                letterSpacing: "0.08em",
                textTransform: "uppercase",
                color: "rgba(35,60,0,0.35)",
                marginBottom: 8,
              }}
            >
              {GROCERY_AISLE_LABELS[section.aisle] ?? section.aisle}
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              {section.groups.map((group) => (
                <div key={group.label} style={{ padding: "8px 0" }}>
                  {group.rows.length === 1 ? (
                    renderRow(group.rows[0], group.label)
                  ) : (
                    <>
                      <div style={{ fontFamily: "Inter, sans-serif", fontSize: 15, fontWeight: 400, color: "#233C00", marginBottom: 8 }}>
                        {group.label}
                      </div>
                      <div style={{ display: "flex", flexDirection: "column", gap: 8, paddingLeft: 4 }}>
                        {group.rows.map((row) => renderRow(row, null))}
                      </div>
                    </>
                  )}
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>

      {/* Manual add */}
      <div style={{ display: "flex", flexDirection: "column", gap: 6, padding: "12px 24px", borderTop: "1px solid rgba(35,60,0,0.08)", flexShrink: 0 }}>
        <div style={{ display: "flex", gap: 8 }}>
          <input
            value={manualQty}
            onChange={(e) => setManualQty(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleManualAdd();
            }}
            placeholder="qty"
            style={{
              width: 80,
              minWidth: 80,
              textAlign: "center",
              fontVariantNumeric: "tabular-nums",
              background: "rgba(35,60,0,0.06)",
              border: "1px solid rgba(35,60,0,0.12)",
              borderRadius: 10,
              padding: "12px 8px",
              fontSize: 16,
              fontFamily: "Inter, sans-serif",
              fontWeight: 500,
              color: "#233C00",
              outline: "none",
            }}
          />
          <input
            value={manualName}
            onChange={(e) => {
              setManualName(e.target.value);
              if (manualNameErr) setManualNameErr(false);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleManualAdd();
            }}
            placeholder="add an item"
            style={{
              flex: 1,
              background: "rgba(35,60,0,0.06)",
              border: manualNameErr ? "1px solid #B85C5C" : "1px solid rgba(35,60,0,0.12)",
              borderRadius: 10,
              padding: "12px 14px",
              fontSize: 16,
              fontFamily: "Inter, sans-serif",
              color: "#233C00",
              outline: "none",
            }}
          />
          <button
            onClick={handleManualAdd}
            aria-label="Add item"
            style={{
              width: 44, height: 44, minWidth: 44,
              borderRadius: 10,
              background: "#1E3A42",
              border: "none",
              display: "flex", alignItems: "center", justifyContent: "center",
              cursor: "pointer",
            }}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#FEE7C0" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <line x1="12" y1="5" x2="12" y2="19" />
              <line x1="5" y1="12" x2="19" y2="12" />
            </svg>
          </button>
        </div>
        {manualNameErr && (
          <div style={{ fontFamily: "Inter, sans-serif", fontSize: 12, color: "#B85C5C", paddingLeft: 2 }}>
            Please enter an item name.
          </div>
        )}
      </div>

      {/* Share confirmation toast */}
      {shareConfirm && (
        <div
          style={{
            position: "fixed",
            bottom: "80px",
            left: "50%",
            transform: "translateX(-50%)",
            background: "#233C00",
            color: "#FEE7C0",
            padding: "8px 16px",
            borderRadius: "8px",
            fontSize: "12px",
            fontFamily: "Inter, sans-serif",
            fontWeight: 500,
            zIndex: 1000,
          }}
        >
          Link copied
        </div>
      )}

      {/* Clear confirmation modal */}
      {showClearConfirm && (
        <div
          onClick={() => setShowClearConfirm(false)}
          style={{ position: "absolute", inset: 0, background: "rgba(35,60,0,0.25)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 20, padding: 24 }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{ background: "#FAF7F2", borderRadius: 16, padding: "24px 20px", width: "100%", maxWidth: 280, display: "flex", flexDirection: "column", gap: 8, border: "0.5px solid rgba(35,60,0,0.1)" }}
          >
            <div style={{ fontFamily: "'Inter', sans-serif", fontSize: 16, fontWeight: 700, letterSpacing: "0.04em", textTransform: "uppercase", color: "#233C00", textAlign: "center" }}>
              Clear grocery list?
            </div>
            <div style={{ fontFamily: "'Inter', sans-serif", fontSize: 13, color: "#233C00", textAlign: "center", marginBottom: 12 }}>
              Choose what to remove.
            </div>
            <button
              onClick={() => setShowClearConfirm(false)}
              style={{ width: "100%", padding: "12px", borderRadius: 10, background: "transparent", border: "0.5px solid rgba(35,60,0,0.1)", color: "#233C00", fontFamily: "'Inter', sans-serif", fontSize: 13, fontWeight: 500, cursor: "pointer" }}
            >
              Cancel
            </button>
            <button
              onClick={() => handleClear("checked")}
              style={{ width: "100%", padding: "12px", borderRadius: 10, background: "#FEE7C0", border: "none", color: "#233C00", fontFamily: "'Inter', sans-serif", fontSize: 13, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.04em", cursor: "pointer" }}
            >
              Clear checked items only
            </button>
            <button
              onClick={() => handleClear("all")}
              style={{ width: "100%", padding: "12px", borderRadius: 10, background: "#B85C5C", border: "none", color: "#FAF7F2", fontFamily: "'Inter', sans-serif", fontSize: 13, fontWeight: 500, cursor: "pointer" }}
            >
              Clear everything
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
