// The screen transition wrapper: renders the current screen plus, during a
// transition, the outgoing screen as a sliding overlay. See
// claude/Nav_Rework_Session_Summary.md.

import { useState, useEffect, type CSSProperties } from "react";
import { type Recipe, type SavedRecipe, type PendingReceivedRecipe, type SuggestedRecipeDetail, type DiscoveredRecipe, type CookPostDetail } from "./data";
import { type Screen, type TabId, type ProfileType, type BuildMessage, type ConversationMessage } from "./appTypes";
import { type CookFeedState } from "./CookFeed";
import { type RecipeDraft } from "./aiPrompt";
import { renderScreen, screenKey } from "./renderScreen";
import { DURATION, EASE } from "./appStyles";

export function ScreenStage({
  current,
  transition,
  push,
  back,
  isTabRoot,
  replaceRecipe,
  finishEditCategory,
  finishDeleteCategory,
  finishDeleteRecipe,
  finishCreateCategoryForRecipe,
  finishCreateCategoryForReceived,
  finishCreateCategoryForSuggestion,
  finishCreateCategoryForDiscovered,
  finishSaveRecipe,
  onSignOut,
  profile,
  updateProfile,
  recipesByCategory,
  ensureRecipesLoaded,
  clearRecipeCache,
  buildMessages,
  setBuildMessages,
  buildConversationHistory,
  setBuildConversationHistory,
  buildCurrentRecipe,
  setBuildCurrentRecipe,
  clearBuildConversation,
  buildMessageIdRef,
  transferToRecipeChat,
  buildSeedTick,
  seedBuildFromChip,
  goToReceivedShelf,
  switchToTab,
  cookFeedState,
  finishCreateCategoryForCookPost,
  currentUserId,
  popChooseDishOrMenuWithToast,
  finishCreateCategoryForDishMenuPost,
  dishMenuPostDetailCache,
  ensureDishMenuPostDetailLoaded,
  setDishMenuPostDetailSaved,
  cookPostDetailCache,
  ensureCookPostDetailLoaded,
  setCookPostDetailSaved,
  finishDishOrMenuSaved,
  popPlanDetailWithToast,
  finishCreateCategoryForPlanDetail,
  hasPlans,
}: {
  current: Screen;
  transition: { from: Screen; to: Screen; direction: "forward" | "back"; fromIsTabRoot?: boolean; toIsTabRoot?: boolean } | null;
  push: (s: Screen) => void;
  back: () => void;
  isTabRoot: boolean;
  replaceRecipe: (r: Recipe, label: string) => void;
  finishEditCategory: (newLabel: string) => void;
  finishDeleteCategory: () => void;
  finishDeleteRecipe: () => void;
  finishCreateCategoryForRecipe: (catKey: string, catLabel: string, draft: RecipeDraft, returnTo: "cook" | "addown") => void;
  finishCreateCategoryForReceived: (catKey: string, catLabel: string, item: PendingReceivedRecipe) => void;
  finishCreateCategoryForSuggestion: (catKey: string, catLabel: string, recipe: SuggestedRecipeDetail) => void;
  finishCreateCategoryForDiscovered: (catKey: string, catLabel: string, recipe: DiscoveredRecipe) => void;
  finishSaveRecipe: (recipe: Recipe, categoryKey: string, categoryLabel: string) => void;
  onSignOut: () => void;
  profile: ProfileType | null;
  updateProfile: (updates: Partial<ProfileType>) => Promise<void>;
  recipesByCategory: Record<string, Recipe[]>;
  ensureRecipesLoaded: (categoryKey: string, categoryLabel: string) => Promise<void>;
  clearRecipeCache: (categoryKey: string) => void;
  buildMessages: BuildMessage[];
  setBuildMessages: (messages: BuildMessage[] | ((prev: BuildMessage[]) => BuildMessage[])) => void;
  buildConversationHistory: ConversationMessage[];
  setBuildConversationHistory: (history: ConversationMessage[] | ((prev: ConversationMessage[]) => ConversationMessage[])) => void;
  buildCurrentRecipe: RecipeDraft | null;
  setBuildCurrentRecipe: (recipe: RecipeDraft | null) => void;
  clearBuildConversation: () => void;
  buildMessageIdRef: React.MutableRefObject<number>;
  transferToRecipeChat: (recipe: SavedRecipe, question: string, onCollisionCancel: () => void) => void;
  buildSeedTick: number;
  seedBuildFromChip: (prompt: string) => void;
  goToReceivedShelf: () => void;
  switchToTab: (tab: TabId, screen?: Screen) => void;
  cookFeedState: CookFeedState;
  finishCreateCategoryForCookPost: (catKey: string, catLabel: string, postId: string) => void;
  currentUserId: string | null;
  popChooseDishOrMenuWithToast: (message: string) => void;
  finishCreateCategoryForDishMenuPost: (catKey: string, catLabel: string, postId: string) => void;
  dishMenuPostDetailCache: Record<string, { detail: CookPostDetail | null; savedGroupingId: string | null }>;
  ensureDishMenuPostDetailLoaded: (postId: string) => Promise<void>;
  setDishMenuPostDetailSaved: (postId: string, groupingId: string) => void;
  cookPostDetailCache: Record<string, { detail: CookPostDetail | null; savedGroupingId: string | null }>;
  ensureCookPostDetailLoaded: (postId: string) => Promise<void>;
  setCookPostDetailSaved: (postId: string, groupingId: string) => void;
  finishDishOrMenuSaved: (groupingId: string, kind: "dish" | "menu", toastMessage?: string) => void;
  popPlanDetailWithToast: (message: string) => void;
  finishCreateCategoryForPlanDetail: (catKey: string, catLabel: string, groupingId: string, kind: "dish" | "menu", recipeId: string) => void;
  hasPlans: boolean;
}) {
  // Trigger animation on mount of incoming layer.
  // Phase is derived from state: when a new transition starts, phase begins as
  // "start" (renders incoming offscreen with NO css transition). After the
  // browser paints that frame, we flip to "end" so the CSS transition runs.
  const transKey = transition
    ? `${screenKey(transition.from)}->${screenKey(transition.to)}:${transition.direction}`
    : null;
  const [armedKey, setArmedKey] = useState<string | null>(null);
  const animPhase: "start" | "end" =
    transKey && armedKey !== transKey ? "start" : "end";

  useEffect(() => {
    if (!transKey) {
      if (armedKey !== null) setArmedKey(null);
      return;
    }
    if (armedKey === transKey) return;
    let r2 = 0;
    let cancelled = false;
    // Two RAFs to guarantee the browser paints the "start" frame first.
    const r1 = requestAnimationFrame(() => {
      if (cancelled) return;
      r2 = requestAnimationFrame(() => {
        if (cancelled) return;
        setArmedKey(transKey);
      });
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(r1);
      if (r2) cancelAnimationFrame(r2);
    };
  }, [transKey, armedKey]);

  const layerBase: CSSProperties = {
    position: "absolute",
    inset: 0,
    height: "100%",
    display: "flex",
    flexDirection: "column",
    background: "#FAF7F2",
    willChange: "transform",
  };

  // Unified tree structure - always render current in same position
  const isTransitioning = !!transition;
  const from = transition?.from;
  const direction = transition?.direction;
  const fromIsTabRoot = transition?.fromIsTabRoot ?? isTabRoot;

  // Calculate transforms and z-index for both layers
  let currentTransform = "translateX(0)";
  let fromTransform = "translateX(0)";
  let currentZ = 1;
  let fromZ = 1;

  if (isTransitioning && direction) {
    if (direction === "forward") {
      // current (= to) slides in from right, from slides left underneath
      currentTransform = animPhase === "start" ? "translateX(100%)" : "translateX(0)";
      fromTransform = animPhase === "start" ? "translateX(0)" : "translateX(-25%)";
      currentZ = 2;  // incoming on top
      fromZ = 1;
    } else {  // "back"
      // current (= to) sits underneath, from slides right on top
      currentTransform = animPhase === "start" ? "translateX(-25%)" : "translateX(0)";
      fromTransform = animPhase === "start" ? "translateX(0)" : "translateX(100%)";
      currentZ = 1;
      fromZ = 2;  // outgoing on top
    }
  }

  const transitionStyle = isTransitioning && animPhase !== "start"
    ? `transform ${DURATION}ms ${EASE}`
    : "none";

  return (
    <div style={{ position: "relative", height: "100%", background: "#FAF7F2" }}>
      {/* Base layer - always renders current screen (stable tree position) */}
      <div style={{
        ...layerBase,
        position: isTransitioning ? "absolute" : "relative",
        transform: currentTransform,
        transition: transitionStyle,
        zIndex: currentZ,
        pointerEvents: isTransitioning ? "none" : "auto",
        paddingBottom: 64 // nav-bar clearance — may need tuning after device testing
      }}>
        {renderScreen(current, push, back, isTabRoot, replaceRecipe, finishEditCategory, finishDeleteCategory, finishDeleteRecipe, finishCreateCategoryForRecipe, finishCreateCategoryForReceived, finishCreateCategoryForSuggestion, finishSaveRecipe, onSignOut, profile, updateProfile, recipesByCategory, ensureRecipesLoaded, clearRecipeCache, buildMessages, setBuildMessages, buildConversationHistory, setBuildConversationHistory, buildCurrentRecipe, setBuildCurrentRecipe, clearBuildConversation, buildMessageIdRef, transferToRecipeChat, buildSeedTick, seedBuildFromChip, goToReceivedShelf, switchToTab, finishCreateCategoryForDiscovered, cookFeedState, finishCreateCategoryForCookPost, currentUserId, popChooseDishOrMenuWithToast, finishCreateCategoryForDishMenuPost, dishMenuPostDetailCache, ensureDishMenuPostDetailLoaded, setDishMenuPostDetailSaved, cookPostDetailCache, ensureCookPostDetailLoaded, setCookPostDetailSaved, finishDishOrMenuSaved, popPlanDetailWithToast, finishCreateCategoryForPlanDetail, hasPlans)}
      </div>

      {/* Overlay layer - only during transitions, renders from screen */}
      {isTransitioning && from && (
        <div style={{
          ...layerBase,
          transform: fromTransform,
          transition: transitionStyle,
          zIndex: fromZ,
          pointerEvents: "none",
          paddingBottom: 64 // nav-bar clearance — may need tuning after device testing
        }}>
          {renderScreen(from, push, back, fromIsTabRoot, replaceRecipe, finishEditCategory, finishDeleteCategory, finishDeleteRecipe, finishCreateCategoryForRecipe, finishCreateCategoryForReceived, finishCreateCategoryForSuggestion, finishSaveRecipe, onSignOut, profile, updateProfile, recipesByCategory, ensureRecipesLoaded, clearRecipeCache, buildMessages, setBuildMessages, buildConversationHistory, setBuildConversationHistory, buildCurrentRecipe, setBuildCurrentRecipe, clearBuildConversation, buildMessageIdRef, transferToRecipeChat, buildSeedTick, seedBuildFromChip, goToReceivedShelf, switchToTab, finishCreateCategoryForDiscovered, cookFeedState, finishCreateCategoryForCookPost, currentUserId, popChooseDishOrMenuWithToast, finishCreateCategoryForDishMenuPost, dishMenuPostDetailCache, ensureDishMenuPostDetailLoaded, setDishMenuPostDetailSaved, cookPostDetailCache, ensureCookPostDetailLoaded, setCookPostDetailSaved, finishDishOrMenuSaved, popPlanDetailWithToast, finishCreateCategoryForPlanDetail, hasPlans)}
        </div>
      )}
    </div>
  );
}

