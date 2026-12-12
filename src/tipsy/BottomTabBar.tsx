// Extracted from App.tsx (pure move, no behavior change): the fixed bottom
// tab bar. Note: it holds one of the app's ~7 hardcoded tab-id lists (the
// inline `tabs` array below, icon + label per tab). Tab ids also live in
// TAB_ORDER/TabId/tabStacks (App.tsx) and Home.tsx's switchToTab prop type —
// all must change together whenever the tab set changes.

import { type TabId } from "./appTypes";
import {
  IconChefHat,
  IconBook,
  IconShoppingCart,
  IconNews,
  IconHome,
} from "@tabler/icons-react";

/* ---------------- Bottom Tab Bar ---------------- */
export function BottomTabBar({ activeTab, onTabClick }: { activeTab: TabId; onTabClick: (tab: TabId) => void }) {
  const tabs: { id: TabId; icon: React.ReactNode; label: string }[] = [
    { id: "home", icon: <IconHome size={22} stroke={1.5} />, label: "Home" },
    { id: "build", icon: <IconChefHat size={22} stroke={1.5} />, label: "Build" },
    { id: "recipes", icon: <IconBook size={22} stroke={1.5} />, label: "Recipes" },
    { id: "grocery", icon: <IconShoppingCart size={22} stroke={1.5} />, label: "Grocery" },
    { id: "feed", icon: <IconNews size={22} stroke={1.5} />, label: "Feed" },
  ];

  return (
    <div
      style={{
        position: "absolute",
        bottom: 0,
        left: 0,
        right: 0,
        background: "#FAF7F2",
        borderTop: "1px solid rgba(35,60,0,0.08)",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-around",
        padding: "0 8px 6px",
        zIndex: 100,
      }}
    >
      {tabs.map((tab) => {
        const isActive = activeTab === tab.id;
        return (
          <button
            key={tab.id}
            onClick={() => onTabClick(tab.id)}
            style={{
              flex: 1,
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              gap: 4,
              background: "transparent",
              border: "none",
              cursor: "pointer",
              padding: "6px 0 6px",
              color: isActive ? "#233C00" : "rgba(35,60,0,0.25)",
              position: "relative",
            }}
          >
            {tab.icon}
            <span
              style={{
                fontFamily: "Inter, sans-serif",
                fontSize: 10,
                fontWeight: 500,
                letterSpacing: "0.06em",
                textTransform: "uppercase",
              }}
            >
              {tab.label}
            </span>
            {isActive && (
              <div
                style={{
                  position: "absolute",
                  bottom: 2,
                  width: 4,
                  height: 4,
                  borderRadius: "50%",
                  background: "#233C00",
                }}
              />
            )}
          </button>
        );
      })}
    </div>
  );
}
