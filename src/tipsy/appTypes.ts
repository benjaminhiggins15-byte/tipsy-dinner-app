// Extracted from App.tsx (pure move, no behavior change): the Screen union
// (every pushable screen in the nav stack) and the TabId union. Shared by
// App.tsx itself plus BottomTabBar.tsx, Categories.tsx, Recipes.tsx, and
// AllRecipes.tsx. Note: TabId also lives in TAB_ORDER/tabStacks (App.tsx) and
// Home.tsx's switchToTab prop type — all must change together.

import { type RecipeDraft } from "./aiPrompt";
import { type Recipe, type PendingReceivedRecipe, type SuggestedRecipeDetail, type DiscoveredRecipe, type StructuredAllergies } from "./data";

export type Screen =
  | { name: "cook"; newCategory?: { key: string; label: string }; draft?: RecipeDraft; resetKey?: number }
  | { name: "addown"; editRecipe?: Recipe; editCategoryLabel?: string; draft?: RecipeDraft & { trayOpen?: boolean; newCategory?: { key: string; label: string } } }
  | { name: "newcategory" }
  | { name: "newcategoryforrecipe"; draft: RecipeDraft; returnTo: "cook" | "addown" }
  | { name: "editcategory"; categoryKey: string }
  | { name: "categories" }
  | { name: "recipes"; categoryKey: string; categoryLabel: string }
  | { name: "allrecipes"; pickForLog?: boolean; fromFeed?: boolean }
  | { name: "recipe"; recipe: Recipe; categoryLabel: string; categoryKey: string; autoOpenLog?: boolean; toastMessage?: string; fromFeed?: boolean }
  | { name: "grocerylist" }
  | { name: "profile" }
  | { name: "profileedit"; fieldKey: "email" | "palate" | "inspiration" | "table" | "constraints" | "identity" | "drinks" }
  | { name: "accountPrivacy" }
  | { name: "deleteAccountConfirm" }
  | { name: "placeholder"; title: string; kind?: "dish" | "menu"; recipeId?: string; groupingId?: string; postId?: string }
  | { name: "chooseDishOrMenu"; fromFeed?: boolean }
  | { name: "dishScreen"; groupingId?: string; recipe?: Recipe; fromFeed?: boolean }
  | { name: "menuScreen"; groupingId?: string; recipe?: Recipe; fromFeed?: boolean }
  | { name: "dishesMenusList"; toastMessage?: string }
  | {
      name: "planDetail";
      groupingId: string;
      kind: "dish" | "menu";
      toastMessage?: string;
      newCategory?: { key: string; label: string };
      pendingRecipeId?: string;
    }
  | { name: "newcategoryforplandetail"; groupingId: string; kind: "dish" | "menu"; recipeId: string }
  | { name: "home"; toastMessage?: string }
  | { name: "receivedPending"; items: PendingReceivedRecipe[] }
  | { name: "receivedRecipe"; item: PendingReceivedRecipe; newCategory?: { key: string; label: string } }
  | { name: "newcategoryforreceived"; item: PendingReceivedRecipe }
  | { name: "suggestionDetail"; recipe: SuggestedRecipeDetail; newCategory?: { key: string; label: string } }
  | { name: "newcategoryforsuggestion"; recipe: SuggestedRecipeDetail }
  | { name: "discoveredDetail"; recipe: DiscoveredRecipe; newCategory?: { key: string; label: string } }
  | { name: "newcategoryfordiscovered"; recipe: DiscoveredRecipe }
  | { name: "cookFeed" }
  | { name: "cookPostDetail"; postId: string; newCategory?: { key: string; label: string } }
  | { name: "newcategoryforcookpost"; postId: string }
  | { name: "dishMenuPostDetail"; postId: string; newCategory?: { key: string; label: string } }
  | { name: "newcategoryfordishmenupost"; postId: string };

export type TabId = "build" | "recipes" | "grocery" | "feed" | "home";

export type ProfileType = {
  id: string;
  palate: string;
  inspiration: string;
  constraints: string;
  display_name: string;
  handle: string;
  onboarding_complete: boolean;
  taste_profile: string | null;
  allergies: StructuredAllergies | null;
  share_show_name: boolean;
  wants_pairings: boolean | null;
  drink_preference: string | null;
  alcohol_ok: boolean | null;
};

export type BuildMessage = {
  id: number;
  role: "user" | "ai";
  text: string;
};

export type ConversationMessage = {
  role: "user" | "assistant";
  content: string;
};
