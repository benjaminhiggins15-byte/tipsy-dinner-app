import { useState, useRef, useEffect, useMemo, type CSSProperties } from "react";
import { getRecipesForCategory, getSavedRecipesAll, loadCustomCategories, saveRecipe, updateSavedRecipe, migrateRecipesFromLocalStorage, type Recipe, type SavedRecipe, type RecipeStep, parseSSEStream, getCookFeed, type CookFeedPost, COOK_FEED_PAGE_SIZE, deriveHandleFromName, type PendingReceivedRecipe, getPendingReceivedRecipes, type SuggestedRecipeDetail, getSuggestedRecipeDetail, getRecipeSnapshotByToken, type RecipeShareSnapshot, PENDING_SHARE_TOKEN_KEY, type DiscoveredRecipe, getAccessToken, getCookPost, getSavedGroupingIdForPost, type CookPostDetail, listMyPlans } from "./data";
import { type Screen, type TabId, type ProfileType } from "./appTypes";
import { BottomTabBar } from "./BottomTabBar";
import { Categories } from "./Categories";
import { Recipes } from "./Recipes";
import { AllRecipes } from "./AllRecipes";
import { GroceryList } from "./GroceryList";
import { RecipeCard } from "./RecipeCard";
import { type Big9Id, BIG9_DISPLAY_NAMES, effectiveAllergensForScan, scanIngredientsForBig9, scanFreeTextForBig9, type Big9Hit } from "./allergyMap";
import AddYourOwn from "./AddYourOwn";
import NewCategory from "./NewCategory";
import Onboarding from "./Onboarding";
import Profile, { ProfileEdit, AccountPrivacy, DeleteAccountConfirm } from "./Profile";
import SaveRecipeFlow from "./SaveRecipeFlow";
import AuthFlow from "./AuthFlow";
import SharedRecipeView from "./SharedRecipeView";
import ExpandedRecipeOverlay from "./ExpandedRecipeOverlay";
import Home, { ReceivedPending, ReceivedRecipeView, SuggestionDetailView, DiscoveredDetailView } from "./Home";
import LogCookTypePicker from "./LogCookTypePicker";
import ChooseDishOrMenu from "./ChooseDishOrMenu";
import DishScreen from "./DishScreen";
import MenuScreen from "./MenuScreen";
import DishesMenusList from "./DishesMenusList";
import PlanDetail from "./PlanDetail";
import { CookFeedScreen, CookPostDetailScreen, DishMenuPostDetailScreen, type CookFeedState } from "./CookFeed";
import { type RecipeDraft, buildSystemPrompt, parseRecipeFromAIResponse, scanRecipeDraftForBig9, MAX_ALLERGEN_SAFE_ATTEMPTS, buildAllergenCorrectionNote, allergenFailureMessage } from "./aiPrompt";
import { Placeholder, RecipeGeneratingIndicator } from "./smallUi";
import { supabase } from "../lib/supabase";
import { logEvent, isAccountDeletionInFlight } from "../lib/events";
import type { Session } from "@supabase/supabase-js";
import watermarkSquare from "../Logos/watermark_square.png";
import watermarkCircle from "../Logos/watermark_circle.png";
import { IconRefresh } from "@tabler/icons-react";
import { selectDailyChips, getRecentlyShownChipIds, recordShownChipIds } from "./chips";
import { ChatBubble, TypingBubble, CookInputBar } from "./ChatUI";

type BuildMessage = {
  id: number;
  role: "user" | "ai";
  text: string;
};

type ConversationMessage = {
  role: "user" | "assistant";
  content: string;
};

const S: Record<string, CSSProperties> = {
  page: {
    background: "#FAF7F2",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
  },
  phone: {
    width: "100%",
    maxWidth: 480,
    background: "#FAF7F2",
    overflow: "hidden",
    display: "flex",
    flexDirection: "column",
    position: "relative",
    paddingTop: "env(safe-area-inset-top)",
    paddingBottom: "env(safe-area-inset-bottom)",
  },
};

const DURATION = 300;
const EASE = "cubic-bezier(0.4, 0, 0.2, 1)";

function screenKey(s: Screen): string {
  switch (s.name) {
    case "cook": return s.resetKey ? `cook:${s.resetKey}` : "cook";
    case "addown": return s.editRecipe?.savedId ? `addown:edit:${s.editRecipe.savedId}` : "addown";
    case "newcategory": return "newcategory";
    case "newcategoryforrecipe": return "newcategoryforrecipe";
    case "editcategory": return `editcategory:${s.categoryKey}`;
    case "categories": return "categories";
    case "recipes": return `recipes:${s.categoryKey}`;
    case "allrecipes": return "allrecipes";
    case "recipe": return `recipe:${s.categoryLabel}:${s.recipe.title}`;
    case "grocerylist": return "grocerylist";
    case "profile": return "profile";
    case "profileedit": return `profileedit:${s.fieldKey}`;
    case "accountPrivacy": return "accountPrivacy";
    case "deleteAccountConfirm": return "deleteAccountConfirm";
    case "placeholder": return s.postId ? `placeholder:${s.title}:${s.postId}` : `placeholder:${s.title}`;
    case "chooseDishOrMenu": return "chooseDishOrMenu";
    case "dishScreen": return s.groupingId ? `dishScreen:${s.groupingId}` : `dishScreen:new:${s.recipe?.savedId ?? ""}`;
    case "menuScreen": return s.groupingId ? `menuScreen:${s.groupingId}` : `menuScreen:new:${s.recipe?.savedId ?? ""}`;
    case "dishesMenusList": return "dishesMenusList";
    case "planDetail": return `planDetail:${s.groupingId}`;
    case "newcategoryforplandetail": return `newcategoryforplandetail:${s.groupingId}:${s.recipeId}`;
    case "home": return "home";
    case "receivedPending": return "receivedPending";
    case "receivedRecipe": return `receivedRecipe:${s.item.sendId}`;
    case "newcategoryforreceived": return `newcategoryforreceived:${s.item.sendId}`;
    case "suggestionDetail": return `suggestionDetail:${s.recipe.id}`;
    case "newcategoryforsuggestion": return `newcategoryforsuggestion:${s.recipe.id}`;
    case "discoveredDetail": return `discoveredDetail:${s.recipe.shareToken}`;
    case "newcategoryfordiscovered": return `newcategoryfordiscovered:${s.recipe.shareToken}`;
    case "cookFeed": return "cookFeed";
    case "cookPostDetail": return `cookPostDetail:${s.postId}`;
    case "newcategoryforcookpost": return `newcategoryforcookpost:${s.postId}`;
    case "dishMenuPostDetail": return `dishMenuPostDetail:${s.postId}`;
    case "newcategoryfordishmenupost": return `newcategoryfordishmenupost:${s.postId}`;
  }
}

function renderScreen(
  s: Screen,
  push: (s: Screen) => void,
  back: () => void,
  isTabRoot: boolean,
  replaceRecipe?: (r: Recipe, label: string) => void,
  finishEditCategory?: (newLabel: string) => void,
  finishDeleteCategory?: () => void,
  finishDeleteRecipe?: () => void,
  finishCreateCategoryForRecipe?: (catKey: string, catLabel: string, draft: RecipeDraft, returnTo: "cook" | "addown") => void,
  finishCreateCategoryForReceived?: (catKey: string, catLabel: string, item: PendingReceivedRecipe) => void,
  finishCreateCategoryForSuggestion?: (catKey: string, catLabel: string, recipe: SuggestedRecipeDetail) => void,
  finishSaveRecipe?: (recipe: Recipe, categoryKey: string, categoryLabel: string) => void,
  onSignOut?: () => void,
  profile?: ProfileType | null,
  onUpdate?: (updates: Partial<ProfileType>) => Promise<void>,
  recipesByCategory?: Record<string, Recipe[]>,
  ensureRecipesLoaded?: (categoryKey: string, categoryLabel: string) => Promise<void>,
  clearRecipeCache?: (categoryKey: string) => void,
  buildMessages?: BuildMessage[],
  setBuildMessages?: (messages: BuildMessage[] | ((prev: BuildMessage[]) => BuildMessage[])) => void,
  buildConversationHistory?: ConversationMessage[],
  setBuildConversationHistory?: (history: ConversationMessage[] | ((prev: ConversationMessage[]) => ConversationMessage[])) => void,
  buildCurrentRecipe?: RecipeDraft | null,
  setBuildCurrentRecipe?: (recipe: RecipeDraft | null) => void,
  clearBuildConversation?: () => void,
  buildMessageIdRef?: React.MutableRefObject<number>,
  transferToRecipeChat?: (recipe: SavedRecipe, question: string, onCollisionCancel: () => void) => void,
  buildSeedTick?: number,
  seedBuildFromChip?: (prompt: string) => void,
  goToReceivedShelf?: () => void,
  switchToTab?: (tab: TabId, screen?: Screen) => void,
  finishCreateCategoryForDiscovered?: (catKey: string, catLabel: string, recipe: DiscoveredRecipe) => void,
  cookFeedState?: CookFeedState,
  finishCreateCategoryForCookPost?: (catKey: string, catLabel: string, postId: string) => void,
  currentUserId?: string | null,
  popChooseDishOrMenuWithToast?: (message: string) => void,
  finishCreateCategoryForDishMenuPost?: (catKey: string, catLabel: string, postId: string) => void,
  dishMenuPostDetailCache?: Record<string, { detail: CookPostDetail | null; savedGroupingId: string | null }>,
  ensureDishMenuPostDetailLoaded?: (postId: string) => Promise<void>,
  setDishMenuPostDetailSaved?: (postId: string, groupingId: string) => void,
  cookPostDetailCache?: Record<string, { detail: CookPostDetail | null; savedGroupingId: string | null }>,
  ensureCookPostDetailLoaded?: (postId: string) => Promise<void>,
  setCookPostDetailSaved?: (postId: string, groupingId: string) => void,
  finishDishOrMenuSaved?: (groupingId: string, kind: "dish" | "menu", toastMessage?: string) => void,
  popPlanDetailWithToast?: (message: string) => void,
  finishCreateCategoryForPlanDetail?: (catKey: string, catLabel: string, groupingId: string, kind: "dish" | "menu", recipeId: string) => void,
  hasPlans?: boolean,
) {
  // Fires after ANY successful cook log, from any launch point — simplest
  // correct mechanism for "the feed must show it next time it's viewed"
  // (nav-rework step 2, decision C): always refresh the already-fetched Feed
  // cache rather than special-casing posted-vs-not. When the log happened
  // FROM Feed (decision B), also jump back to the Feed tab root — switchToTab
  // resets a tab's stack to its root when it's already the active tab, which
  // it always is here since every fromFeed launch point is pushed onto the
  // feed tab's own stack.
  const onCookLogged = (fromFeed: boolean) => {
    cookFeedState?.refresh();
    if (fromFeed) switchToTab?.("feed");
  };
  switch (s.name) {
    case "cook": return (
      <Cook
        key={s.resetKey}
        back={back}
        push={push}
        finishSaveRecipe={(r, k, l) => finishSaveRecipe?.(r, k, l)}
        screen={s}
        isTabRoot={isTabRoot}
        profile={profile}
        onUpdate={onUpdate}
        messages={buildMessages || []}
        setMessages={setBuildMessages || (() => {})}
        conversationHistory={buildConversationHistory || []}
        setConversationHistory={setBuildConversationHistory || (() => {})}
        currentRecipe={buildCurrentRecipe || null}
        setCurrentRecipe={setBuildCurrentRecipe || (() => {})}
        onClearConversation={clearBuildConversation || (() => {})}
        messageIdRef={buildMessageIdRef || { current: 0 }}
        seedTick={buildSeedTick ?? 0}
      />
    );
    case "addown": return (
      <AddYourOwn
        back={back}
        goCategories={() => push({ name: "categories" })}
        goRecipe={(recipe, categoryKey, categoryLabel) => finishSaveRecipe?.(recipe, categoryKey, categoryLabel)}
        editRecipe={s.editRecipe}
        editCategoryLabel={s.editCategoryLabel}
        onSaveEdit={(updated, label) => replaceRecipe?.(updated, label)}
        onDeleted={() => finishDeleteRecipe?.()}
        clearRecipeCache={clearRecipeCache}
        initialDraft={s.draft ? { ...s.draft, step: 4, trayOpen: s.draft.trayOpen } : undefined}
        onCreateCategoryForRecipe={(payload) => push({ name: "newcategoryforrecipe", draft: payload, returnTo: "addown" })}
      />
    );
    case "newcategory": return <NewCategory back={back} onSaved={back} />;
    case "newcategoryforrecipe": return (
      <NewCategory
        back={back}
        onSaved={(cat) => {
          if (cat) finishCreateCategoryForRecipe?.(cat.key, cat.label, s.draft, s.returnTo);
        }}
      />
    );
    case "editcategory": return (
      <NewCategory
        back={back}
        onSaved={back}
        editKey={s.categoryKey}
        onEditSaved={(newLabel) => finishEditCategory?.(newLabel)}
        onDeleted={() => finishDeleteCategory?.()}
      />
    );
    case "categories": return <Categories push={push} back={back} isTabRoot={isTabRoot} ensureRecipesLoaded={ensureRecipesLoaded} />;
    case "recipes": return (
      <Recipes
        categoryKey={s.categoryKey}
        categoryLabel={s.categoryLabel}
        push={push}
        back={back}
        recipesByCategory={recipesByCategory ?? {}}
        clearRecipeCache={clearRecipeCache}
        ensureRecipesLoaded={ensureRecipesLoaded}
      />
    );
    case "allrecipes": return (
      <AllRecipes
        push={push}
        back={back}
        recipesByCategory={recipesByCategory ?? {}}
        ensureRecipesLoaded={ensureRecipesLoaded}
        pickForLog={s.pickForLog}
        fromFeed={s.fromFeed}
      />
    );
    case "recipe": return (
      <RecipeCard
        recipe={s.recipe}
        categoryLabel={s.categoryLabel}
        categoryKey={s.categoryKey}
        back={back}
        push={push}
        clearRecipeCache={clearRecipeCache}
        transferToRecipeChat={transferToRecipeChat}
        profile={profile}
        onUpdate={onUpdate}
        autoOpenLog={s.autoOpenLog}
        toastMessage={s.toastMessage}
        hasPlans={hasPlans ?? false}
        fromFeed={s.fromFeed}
        onCookLogged={onCookLogged}
      />
    );
    case "grocerylist": return <GroceryList push={push} back={back} />;
    case "profile": return <Profile back={back} openEdit={(k) => push({ name: "profileedit", fieldKey: k })} isTabRoot={isTabRoot} onSignOut={onSignOut!} profile={profile || null} onUpdate={onUpdate || (async () => {})} openAccountPrivacy={() => push({ name: "accountPrivacy" })} />;
    case "profileedit": return <ProfileEdit fieldKey={s.fieldKey} back={back} profile={profile || null} onUpdate={onUpdate || (async () => {})} />;
    case "accountPrivacy": return <AccountPrivacy back={back} openDeleteAccount={() => push({ name: "deleteAccountConfirm" })} />;
    case "deleteAccountConfirm": return <DeleteAccountConfirm back={back} onSignOut={onSignOut!} profile={profile || null} />;
    case "placeholder": return <Placeholder title={s.title} back={back} kind={s.kind} recipeId={s.recipeId} groupingId={s.groupingId} postId={s.postId} />;
    case "chooseDishOrMenu": return <ChooseDishOrMenu back={back} onLogged={(msg) => popChooseDishOrMenuWithToast?.(msg)} fromFeed={s.fromFeed} onCookLogged={onCookLogged} />;
    case "dishScreen": return <DishScreen back={back} push={push} groupingId={s.groupingId} seedRecipe={s.recipe} recipesByCategory={recipesByCategory ?? {}} ensureRecipesLoaded={ensureRecipesLoaded} onSaved={finishDishOrMenuSaved ?? (() => {})} fromFeed={s.fromFeed} onCookLogged={onCookLogged} />;
    case "menuScreen": return <MenuScreen back={back} push={push} groupingId={s.groupingId} seedRecipe={s.recipe} recipesByCategory={recipesByCategory ?? {}} ensureRecipesLoaded={ensureRecipesLoaded} onSaved={finishDishOrMenuSaved ?? (() => {})} fromFeed={s.fromFeed} onCookLogged={onCookLogged} />;
    case "dishesMenusList": return <DishesMenusList back={back} push={push} toastMessage={s.toastMessage} />;
    case "planDetail": return (
      <PlanDetail
        groupingId={s.groupingId}
        kind={s.kind}
        toastMessage={s.toastMessage}
        newCategory={s.newCategory}
        pendingRecipeId={s.pendingRecipeId}
        back={back}
        push={push}
        onDeleted={(msg) => popPlanDetailWithToast?.(msg)}
        onCookLogged={onCookLogged}
      />
    );
    case "newcategoryforplandetail": return (
      <NewCategory
        back={back}
        onSaved={(cat) => {
          if (cat) finishCreateCategoryForPlanDetail?.(cat.key, cat.label, s.groupingId, s.kind, s.recipeId);
        }}
      />
    );
    case "home": return <Home profile={profile || null} push={push} seedBuildFromChip={seedBuildFromChip || (() => {})} goToReceivedShelf={goToReceivedShelf || (() => {})} switchToTab={switchToTab || (() => {})} toastMessage={s.toastMessage} />;
    case "receivedPending": return <ReceivedPending items={s.items} back={back} push={push} />;
    case "receivedRecipe": return (
      <ReceivedRecipeView
        item={s.item}
        newCategory={s.newCategory}
        back={back}
        push={push}
        finishSaveRecipe={(r, k, l) => finishSaveRecipe?.(r, k, l)}
        clearRecipeCache={clearRecipeCache || (() => {})}
      />
    );
    case "newcategoryforreceived": return (
      <NewCategory
        back={back}
        onSaved={(cat) => {
          if (cat) finishCreateCategoryForReceived?.(cat.key, cat.label, s.item);
        }}
      />
    );
    case "suggestionDetail": return (
      <SuggestionDetailView
        recipe={s.recipe}
        newCategory={s.newCategory}
        back={back}
        push={push}
        finishSaveRecipe={(r, k, l) => finishSaveRecipe?.(r, k, l)}
        clearRecipeCache={clearRecipeCache || (() => {})}
      />
    );
    case "newcategoryforsuggestion": return (
      <NewCategory
        back={back}
        onSaved={(cat) => {
          if (cat) finishCreateCategoryForSuggestion?.(cat.key, cat.label, s.recipe);
        }}
      />
    );
    case "discoveredDetail": return (
      <DiscoveredDetailView
        recipe={s.recipe}
        newCategory={s.newCategory}
        back={back}
        push={push}
        finishSaveRecipe={(r, k, l) => finishSaveRecipe?.(r, k, l)}
        clearRecipeCache={clearRecipeCache || (() => {})}
      />
    );
    case "newcategoryfordiscovered": return (
      <NewCategory
        back={back}
        onSaved={(cat) => {
          if (cat) finishCreateCategoryForDiscovered?.(cat.key, cat.label, s.recipe);
        }}
      />
    );
    case "cookFeed": return (
      <CookFeedScreen
        state={cookFeedState ?? {
          posts: [], loaded: false, hasMore: false, loadingMore: false, error: false,
          ensureLoaded: async () => {}, loadMore: async () => {}, refresh: async () => {},
        }}
        back={back}
        push={push}
        isTabRoot={isTabRoot}
        hasPlans={hasPlans ?? false}
      />
    );
    case "cookPostDetail": return (
      <CookPostDetailScreen
        postId={s.postId}
        newCategory={s.newCategory}
        currentUserId={currentUserId ?? null}
        back={back}
        push={push}
        clearRecipeCache={clearRecipeCache || (() => {})}
        cachedEntry={cookPostDetailCache?.[s.postId]}
        ensureLoaded={ensureCookPostDetailLoaded ?? (async () => {})}
        onSaved={setCookPostDetailSaved ?? (() => {})}
      />
    );
    case "newcategoryforcookpost": return (
      <NewCategory
        back={back}
        onSaved={(cat) => {
          if (cat) finishCreateCategoryForCookPost?.(cat.key, cat.label, s.postId);
        }}
      />
    );
    case "dishMenuPostDetail": return (
      <DishMenuPostDetailScreen
        postId={s.postId}
        currentUserId={currentUserId ?? null}
        back={back}
        push={push}
        cachedEntry={dishMenuPostDetailCache?.[s.postId]}
        ensureLoaded={ensureDishMenuPostDetailLoaded ?? (async () => {})}
        onSaved={setDishMenuPostDetailSaved ?? (() => {})}
      />
    );
    case "newcategoryfordishmenupost": return (
      <NewCategory
        back={back}
        onSaved={(cat) => {
          if (cat) finishCreateCategoryForDishMenuPost?.(cat.key, cat.label, s.postId);
        }}
      />
    );
  }
}

const TAB_ORDER: TabId[] = ["home", "build", "recipes", "grocery", "feed"];

function getTabIndex(tab: TabId): number {
  return TAB_ORDER.indexOf(tab);
}

// In-memory only (NOT localStorage) — purely to cut network chatter from the
// three app_open call sites below. The real dedupe is server-side: log_event()
// collapses any app_open within a 2-minute window per user, which is what
// actually protects against duplicate rows (e.g. the documented duplicate-
// SIGNED_IN-on-tab-refocus event firing moments apart from a visibilitychange
// event).
let lastAppOpenAttempt = 0;
const APP_OPEN_CLIENT_THROTTLE_MS = 60_000;

type AppOpenTrigger = "load" | "visible" | "pageshow";

function fireAppOpen(trigger: AppOpenTrigger) {
  const now = Date.now();
  if (now - lastAppOpenAttempt < APP_OPEN_CLIENT_THROTTLE_MS) return;
  lastAppOpenAttempt = now;
  logEvent("app_open", { tz: Intl.DateTimeFormat().resolvedOptions().timeZone, trigger });
}

// A locally-persisted session can outlive the account it belongs to — e.g.
// the user closed the app on the post-delete "Done" screen before tapping
// Done, or deleted via another device/session. getSession() only reads the
// (still cryptographically valid but orphaned) JWT from local storage, so it
// can't detect this; getUser() hits the Auth server and fails for a deleted
// user. A missing profiles row is the same stale-session case from the data
// side. Only a genuine "this user is gone" rejection (401/403) counts as
// stale — any other error (network blip, etc.) is left alone so a flaky
// connection never signs a legitimate user out.
async function isSessionStale(session: Session): Promise<boolean> {
  const { data, error } = await supabase.auth.getUser();
  if (error) return error.status === 401 || error.status === 403;
  if (!data.user) return true;

  const { data: profileRow, error: profileError } = await supabase
    .from('profiles')
    .select('id')
    .eq('id', session.user.id)
    .maybeSingle();
  if (profileError) return false;
  return !profileRow;
}

export default function App() {
  const [activeTab, setActiveTab] = useState<TabId>("home");
  const [tabStacks, setTabStacks] = useState<Record<TabId, Screen[]>>({
    build: [{ name: "cook" }],
    recipes: [{ name: "categories" }],
    grocery: [{ name: "grocerylist" }],
    feed: [{ name: "cookFeed" }],
    home: [{ name: "home" }],
  });

  const currentStack = tabStacks[activeTab];
  const current = currentStack[currentStack.length - 1];
  const isTabRoot = currentStack.length === 1;

  // screen_view — fires once per actual screen change, name only (no params/content)
  useEffect(() => {
    logEvent("screen_view", { screen: current.name });
  }, [current]);

  const [session, setSession] = useState<Session | null | undefined>(undefined);
  // Kept in sync with `session` state below so the visibilitychange listener
  // (registered once, see its own effect) can read the current session
  // without closing over a stale value from its registration render.
  const sessionRef = useRef<Session | null | undefined>(undefined);
  useEffect(() => {
    sessionRef.current = session;
  }, [session]);
  const [authScreen, setAuthScreen] = useState<"signup" | "signin">("signup");
  const [showOnboarding, setShowOnboarding] = useState<boolean | null>(null);
  // Set only on the PASSWORD_RECOVERY auth event (verifyOtp({ type:
  // "recovery" })). Pins getCurrentView() to "auth" so the recovery session
  // doesn't get routed into onboarding/app before a new password is set.
  // Cleared by onPasswordRecoveryComplete (passed to AuthFlow) or on logout.
  const [passwordRecoveryActive, setPasswordRecoveryActive] = useState(false);
  const [profile, setProfile] = useState<ProfileType | null>(null);
  const [recipesByCategory, setRecipesByCategory] = useState<Record<string, Recipe[]>>({});
  // Whether the signed-in user has any saved dish/menu plan — gates
  // LogCookTypePicker's "Start from a saved dish or menu" link. Loaded once
  // at sign-in (runProfileInit) and refreshed after any plan create/save/
  // delete, so the picker sheet always opens in its final layout (see
  // refreshHasPlans below) instead of fetching on open and popping the link
  // in late.
  const [hasPlans, setHasPlans] = useState(false);

  // Logged-out arrival with ?share={token} (a stranger tapping "View in app"
  // from a public share page). undefined = not read yet, null = no token (or
  // the visitor dismissed the view into AuthFlow). Read once on mount —
  // client-only, since SSR has no window.
  const [sharedToken, setSharedToken] = useState<string | null | undefined>(undefined);
  // undefined = loading/not applicable yet, null = resolved to nothing (bad
  // token, legacy token with no recipe_shares row, or a fetch failure) —
  // either case falls through silently to the normal auth screen.
  const [sharedSnapshot, setSharedSnapshot] = useState<RecipeShareSnapshot | null | undefined>(undefined);

  useEffect(() => {
    if (typeof window === "undefined") return;
    setSharedToken(new URLSearchParams(window.location.search).get("share"));
  }, []);

  useEffect(() => {
    // Logged-in arrivals ignore the param entirely (today's behavior,
    // unchanged) — only resolve the snapshot once we know the visitor is
    // logged out, so a signed-in tap of a share link never triggers this
    // fetch at all.
    if (session === undefined) return;
    if (session !== null) return;
    if (sharedToken === undefined) return;
    if (!sharedToken) {
      setSharedSnapshot(null);
      return;
    }
    let ignore = false;
    getRecipeSnapshotByToken(sharedToken).then((snapshot) => {
      if (!ignore) setSharedSnapshot(snapshot);
    });
    return () => {
      ignore = true;
    };
  }, [session, sharedToken]);

  // Logged-in arrival with ?share={token} — same URL param as the logged-out
  // path above, but handled separately and much more simply: there's no
  // snapshot to fetch/render here, just a handoff to localStorage under the
  // SAME key Onboarding's Loader already reads (PENDING_SHARE_TOKEN_KEY), so
  // Home's own mount effect records the discovery and shows it on the
  // Discovered shelf. This is the "View in app" path for an already-signed-in
  // user re-opening a share link.
  useEffect(() => {
    if (session === undefined || session === null) return;
    if (!sharedToken) return;
    localStorage.setItem(PENDING_SHARE_TOKEN_KEY, sharedToken);
  }, [session, sharedToken]);

  // Build conversation state - lifted to survive tab switches
  const [buildMessages, setBuildMessages] = useState<BuildMessage[]>([]);
  const [buildConversationHistory, setBuildConversationHistory] = useState<ConversationMessage[]>([]);
  const [buildCurrentRecipe, setBuildCurrentRecipe] = useState<RecipeDraft | null>(null);
  const buildMessageIdRef = useRef(0);
  const buildAutoFireAI = useRef(false); // Flag to auto-fire AI on Build mount
  // Increments on every seed (transferToRecipeChat or seedBuildFromChip) so Cook's
  // auto-fire guard can re-arm per seed instead of once per Cook mount — Cook
  // survives ordinary tab switches, so a plain "have I fired yet" ref would only
  // ever fire once per app session without this.
  const [buildSeedTick, setBuildSeedTick] = useState(0);

  const profileInitialized = useRef(false);

  // Profile helpers
  const loadProfile = async (userId: string): Promise<ProfileType> => {
    if (!userId) {
      throw new Error('No userId provided - cannot load profile');
    }

    try {
      const { data, error } = await supabase
        .from('profiles')
        .select('*')
        .eq('id', userId)
        .single();

      if (error) {
        // If profile doesn't exist, create one
        if (error.code === 'PGRST116') {
          const newProfile: Partial<ProfileType> = {
            id: userId,
            palate: '',
            inspiration: '',
            constraints: '',
            display_name: '',
            onboarding_complete: false,
          };
          const { data: created, error: upsertError } = await supabase
            .from('profiles')
            .upsert(newProfile, { onConflict: 'id' })
            .select()
            .single();

          if (upsertError) throw upsertError;
          const profileData = created as ProfileType;
          setProfile(profileData);
          return profileData;
        }
        throw error;
      }

      const profileData = data as ProfileType;
      setProfile(profileData);
      return profileData;
    } catch (err) {
      console.error('Error loading profile:', err);
      throw err;
    }
  };

  const updateProfile = async (updates: Partial<ProfileType>, userId?: string): Promise<void> => {
    try {
      const effectiveUserId = userId || session?.user?.id;
      if (!effectiveUserId) {
        throw new Error('No active session - cannot update profile');
      }

      const { error } = await supabase
        .from('profiles')
        .upsert(
          { id: effectiveUserId, ...updates },
          { onConflict: 'id' }
        );

      if (error) throw error;

      // Update local state
      setProfile((prev) => (prev ? { ...prev, ...updates } : null));
    } catch (err) {
      console.error('Error updating profile:', err);
      throw err;
    }
  };

  const ensureRecipesLoaded = async (categoryKey: string, categoryLabel: string) => {
    if (recipesByCategory[categoryKey]) return;
    const recipes = categoryKey === "__all__"
      ? await getSavedRecipesAll()
      : await getRecipesForCategory(categoryKey, categoryLabel);
    setRecipesByCategory(prev => ({ ...prev, [categoryKey]: recipes }));
  };

  const clearRecipeCache = (categoryKey: string) => {
    setRecipesByCategory(prev => {
      const next = { ...prev };
      delete next[categoryKey];
      // "__all__" aggregates every category, so it's stale after any single-category
      // mutation too — clear it here so no call site has to remember a second key.
      delete next["__all__"];
      return next;
    });
  };

  // hasPlans cache loader. Unlike recipesByCategory's lazy per-key cache,
  // this is a single eager boolean — refetched in full each call since
  // listMyPlans() is a cheap list-all query, not a per-key fetch.
  const refreshHasPlans = async () => {
    const plans = await listMyPlans();
    setHasPlans(plans.length > 0);
  };

  // Cook Feed cache — same App-level-state pattern as recipesByCategory
  // above, for the same reason: ScreenStage remounts the outgoing screen
  // during every transition, so caching here (not in CookFeedScreen's own
  // local state) is what keeps a tab-switch from re-fetching or flashing
  // back to an empty list.
  const [cookFeedPosts, setCookFeedPosts] = useState<CookFeedPost[]>([]);
  const [cookFeedLoaded, setCookFeedLoaded] = useState(false);
  const [cookFeedHasMore, setCookFeedHasMore] = useState(true);
  const [cookFeedLoadingMore, setCookFeedLoadingMore] = useState(false);
  const [cookFeedError, setCookFeedError] = useState(false);

  const ensureCookFeedLoaded = async () => {
    if (cookFeedLoaded) return;
    try {
      const posts = await getCookFeed();
      setCookFeedPosts(posts);
      setCookFeedHasMore(posts.length >= COOK_FEED_PAGE_SIZE);
      setCookFeedLoaded(true);
      setCookFeedError(false);
    } catch {
      setCookFeedError(true);
    }
  };

  const loadMoreCookFeed = async () => {
    if (cookFeedLoadingMore || !cookFeedHasMore || cookFeedPosts.length === 0) return;
    setCookFeedLoadingMore(true);
    try {
      const last = cookFeedPosts[cookFeedPosts.length - 1];
      const more = await getCookFeed({ createdAt: last.created_at, postId: last.post_id });
      setCookFeedPosts(prev => [...prev, ...more]);
      setCookFeedHasMore(more.length >= COOK_FEED_PAGE_SIZE);
    } catch {
      // Leave hasMore/posts untouched — the "Load more" button stays visible
      // so the user can simply retry the tap.
    } finally {
      setCookFeedLoadingMore(false);
    }
  };

  const refreshCookFeed = async () => {
    try {
      const posts = await getCookFeed();
      setCookFeedPosts(posts);
      setCookFeedHasMore(posts.length >= COOK_FEED_PAGE_SIZE);
      setCookFeedLoaded(true);
      setCookFeedError(false);
    } catch {
      setCookFeedError(true);
    }
  };

  const cookFeedState: CookFeedState = {
    posts: cookFeedPosts,
    loaded: cookFeedLoaded,
    hasMore: cookFeedHasMore,
    loadingMore: cookFeedLoadingMore,
    error: cookFeedError,
    ensureLoaded: ensureCookFeedLoaded,
    loadMore: loadMoreCookFeed,
    refresh: refreshCookFeed,
  };

  // Dish/Menu post detail cache — same App-level-state pattern as
  // recipesByCategory/cookFeedState above, for the same reason: ScreenStage
  // remounts the outgoing screen into a fresh overlay-layer instance during
  // every transition, so caching the fetch here (not in
  // DishMenuPostDetailScreen's own local state) is what keeps the "View"
  // toast transition from flashing a blank refetch of the screen it's
  // navigating away from.
  const [dishMenuPostDetailCache, setDishMenuPostDetailCache] = useState<
    Record<string, { detail: CookPostDetail | null; savedGroupingId: string | null }>
  >({});

  const ensureDishMenuPostDetailLoaded = async (postId: string) => {
    if (dishMenuPostDetailCache[postId]) return;
    const [result, existingGroupingId] = await Promise.all([getCookPost(postId), getSavedGroupingIdForPost(postId)]);
    setDishMenuPostDetailCache(prev => ({ ...prev, [postId]: { detail: result, savedGroupingId: existingGroupingId } }));
  };

  const setDishMenuPostDetailSaved = (postId: string, groupingId: string) => {
    void refreshHasPlans(); // saving a feed post into the library creates a new plan
    setDishMenuPostDetailCache(prev => {
      const entry = prev[postId];
      if (!entry) return prev;
      return { ...prev, [postId]: { ...entry, savedGroupingId: groupingId } };
    });
  };

  // Recipe-post equivalent of dishMenuPostDetailCache/ensureDishMenuPostDetailLoaded/
  // setDishMenuPostDetailSaved above — same cache shape, same remount-flash
  // reasoning, for CookPostDetailScreen. getSavedGroupingIdForPost works
  // unchanged here too: save_grouping_from_post creates a groupings row for
  // a recipe-kind post save as well (see saveFeedRecipe's groupingId note in
  // data.ts), so the same dedup lookup pre-shows "Saved" on reopen.
  const [cookPostDetailCache, setCookPostDetailCache] = useState<
    Record<string, { detail: CookPostDetail | null; savedGroupingId: string | null }>
  >({});

  const ensureCookPostDetailLoaded = async (postId: string) => {
    if (cookPostDetailCache[postId]) return;
    const [result, existingGroupingId] = await Promise.all([getCookPost(postId), getSavedGroupingIdForPost(postId)]);
    setCookPostDetailCache(prev => ({ ...prev, [postId]: { detail: result, savedGroupingId: existingGroupingId } }));
  };

  const setCookPostDetailSaved = (postId: string, groupingId: string) => {
    setCookPostDetailCache(prev => {
      const entry = prev[postId];
      if (!entry) return prev;
      return { ...prev, [postId]: { ...entry, savedGroupingId: groupingId } };
    });
  };

  const migrateFromLocalStorage = async (userId: string): Promise<void> => {
    // Guard: skip migration if no userId provided
    if (!userId) {
      return;
    }

    try {
      const palate = localStorage.getItem("tipsyDinnerPalate");
      const inspiration = localStorage.getItem("tipsyDinnerInspiration");
      const constraints = localStorage.getItem("tipsyDinnerConstraints");
      const onboardingComplete = localStorage.getItem("tipsyDinnerOnboardingComplete") === "true";

      // Only migrate if at least one key exists
      if (palate || inspiration || constraints || onboardingComplete) {
        const updates: Partial<ProfileType> = {};
        if (palate) updates.palate = palate;
        if (inspiration) updates.inspiration = inspiration;
        if (constraints) updates.constraints = constraints;
        if (onboardingComplete) updates.onboarding_complete = true;

        // Upsert to Supabase
        await updateProfile(updates, userId);

        // Delete localStorage keys
        localStorage.removeItem("tipsyDinnerPalate");
        localStorage.removeItem("tipsyDinnerInspiration");
        localStorage.removeItem("tipsyDinnerConstraints");
        localStorage.removeItem("tipsyDinnerOnboardingComplete");

        console.log("Migrated profile from localStorage to Supabase");
      }
    } catch (err) {
      console.error("Migration error:", err);
    }
  };

  // Load profile, run migration, reload profile, check onboarding. Shared by
  // the SIGNED_IN/INITIAL_SESSION branch below and by
  // handlePasswordRecoveryComplete further down — a password-recovery
  // session deliberately skips that branch (see the PASSWORD_RECOVERY case
  // below), so this is the only other call site. Body is unchanged from the
  // original inline version; only pulled out so it can run a second time
  // outside of an onAuthStateChange event.
  const runProfileInit = async (session: Session) => {
    try {
      const initialProfile = await loadProfile(session.user.id);
      await migrateFromLocalStorage(session.user.id);

      // Backfill display_name from auth metadata the first time we see it
      // empty. Google OAuth populates user_metadata.full_name/name
      // automatically; the email/password form passes `name` explicitly
      // (see SignUp.tsx) — either way it was landing in auth metadata but
      // never being copied into profiles until now.
      const metadataName = (
        session.user.user_metadata?.full_name ||
        session.user.user_metadata?.name ||
        ''
      ).trim();
      if (!initialProfile.display_name && metadataName) {
        await updateProfile({ display_name: metadataName }, session.user.id);
      }

      // Silently derive a handle for genuinely new profiles. Existing
      // users already have one from the one-time migration, so this is
      // skipped for them. profiles.handle is unique via a
      // case-insensitive index (lower(handle)), and the profiles SELECT
      // policy is owner-only (id = auth.uid()) — this client can't
      // proactively query which handles other users already hold. So
      // "is it taken" is answered by attempting the real write: a
      // conflicting handle fails the unique index with Postgres error
      // 23505 regardless of RLS (uniqueness constraints aren't
      // RLS-scoped), and a non-conflicting write succeeds and IS the
      // persist step — no separate save call is needed afterward.
      if (!initialProfile.handle) {
        const nameForHandle = (initialProfile.display_name || metadataName).trim();
        const tryClaimHandle = async (candidate: string): Promise<boolean> => {
          const { error } = await supabase
            .from('profiles')
            .update({ handle: candidate })
            .eq('id', session.user.id);
          if (!error) return false;
          if (error.code === '23505') return true;
          throw error;
        };
        await deriveHandleFromName(nameForHandle, tryClaimHandle);
      }

      const finalProfile = await loadProfile(session.user.id);
      setShowOnboarding(!finalProfile.onboarding_complete);
      // Fire-and-forget: loads hasPlans once per sign-in, well before any
      // LogCookTypePicker sheet could open, so it never fetches on open.
      void refreshHasPlans();
    } catch (err) {
      console.error('Error initializing profile on sign in:', err);
      setShowOnboarding(false);
    }
  };

  useEffect(() => {
    if (typeof window === 'undefined') return;

    // Get initial session (no profile logic here)
    supabase.auth.getSession().then(({ data: { session } }) => {
      setSession(session);
    });

    // Listen for auth changes
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange(async (event, session) => {
      if (
        session &&
        (event === 'SIGNED_IN' || event === 'INITIAL_SESSION') &&
        !profileInitialized.current &&
        (await isSessionStale(session))
      ) {
        // Stale session for an already-deleted account. Sign out locally
        // (no server call needed — the account is already gone) and bail
        // before setSession/fireAppOpen/profile-init run, so nothing is
        // logged and no UI renders for a user that no longer exists. The
        // resulting SIGNED_OUT event re-enters this same handler and does
        // the normal logged-out reset (see the `!session` branch below).
        await supabase.auth.signOut({ scope: 'local' });
        return;
      }

      setSession(session);

      if (session && document.visibilityState === 'visible') {
        fireAppOpen('load');
      }

      if (session && (event === 'SIGNED_IN' || event === 'INITIAL_SESSION')) {
        if (profileInitialized.current) {
          // Already initialized — this is a tab refocus, not a real sign-in
          return;
        }
        profileInitialized.current = true;
        await runProfileInit(session);
      } else if (session && event === 'PASSWORD_RECOVERY') {
        // Code verified via verifyOtp({ type: "recovery" }) — this session
        // exists only to call updateUser({ password }). Deliberately skips
        // the profile-init block above (no onboarding check, no handle
        // derivation) since this isn't a real "logged in for app use" event.
        setPasswordRecoveryActive(true);
      } else if (!session) {
        profileInitialized.current = false; // Reset on logout
        setPasswordRecoveryActive(false); // Reset on logout
        // Reset to signin screen when logged out
        setAuthScreen("signin");
        setShowOnboarding(null);
        setProfile(null);
        // activeTab/tabStacks otherwise survive sign-out (App() doesn't
        // unmount across a sign-out -> sign-in in the same tab), so without
        // this a new account's first "app" render could inherit the previous
        // account's tab position (e.g. land on Profile instead of Home).
        setActiveTab("home");
        setTabStacks({
          build: [{ name: "cook" }],
          recipes: [{ name: "categories" }],
          grocery: [{ name: "grocerylist" }],
          feed: [{ name: "cookFeed" }],
          home: [{ name: "home" }],
        });
      }
    });

    return () => subscription.unsubscribe();
  }, []);

  // app_open heartbeat, fire point B: tab regains focus. Registered once;
  // reads sessionRef (not `session` state) so it never checks a value frozen
  // at registration time. Purely additive — does not touch the auth effect
  // above.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible' && sessionRef.current) {
        fireAppOpen('visible');
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, []);

  // app_open heartbeat, fire point C: bfcache restore. Mobile Safari (and
  // other browsers) can restore a "closed and reopened" tab from the
  // back/forward cache instead of doing a full reload — no React remount, no
  // fresh onAuthStateChange registration, so fire point A never runs and
  // fire point B's visibilitychange is not a reliable enough signal on its
  // own for this specific case. `pageshow` with `event.persisted === true`
  // is the standard, purpose-built signal for a bfcache restore. Registered
  // once, additive only. The module-level throttle is reset first because a
  // bfcache restore keeps old module state alive (unlike a full reload,
  // which would naturally reset it) — without this, a restore soon after the
  // page was frozen could be silently swallowed by the normal 60s throttle.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted && sessionRef.current) {
        lastAppOpenAttempt = 0;
        fireAppOpen('pageshow');
      }
    };
    window.addEventListener('pageshow', handlePageShow);
    return () => window.removeEventListener('pageshow', handlePageShow);
  }, []);

  // Migrate recipes from localStorage and cleanup old category data when session is available
  useEffect(() => {
    if (session) {
      migrateRecipesFromLocalStorage().catch((err) => {
        console.error('Migration error:', err);
      });

      // Remove old localStorage keys (categories, occasions, menus now in Supabase)
      try {
        localStorage.removeItem('tipsyDinnerCategories');
        localStorage.removeItem('tipsyDinnerOccasions');
        localStorage.removeItem('tipsyDinnerMenus');
      } catch (err) {
        console.error('Error removing old localStorage keys:', err);
      }
    }
  }, [session]);

  const [transition, setTransition] = useState<{
    from: Screen;
    to: Screen;
    direction: "forward" | "back";
    fromIsTabRoot?: boolean;
    toIsTabRoot?: boolean;
  } | null>(null);

  const [topLevelTransition, setTopLevelTransition] = useState<{
    from: "auth" | "onboarding" | "app";
    to: "auth" | "onboarding" | "app";
    direction: "forward" | "back";
  } | null>(null);

  const updateCurrentTabStack = (updater: (stack: Screen[]) => Screen[]) => {
    setTabStacks((stacks) => ({
      ...stacks,
      [activeTab]: updater(stacks[activeTab]),
    }));
  };

  const switchToTab = (tab: TabId, screen?: Screen) => {
    if (tab === activeTab) {
      // Tapping active tab resets to root
      // Use functional update to ensure atomic state changes
      setTabStacks((prevStacks) => {
        const stack = prevStacks[tab];
        const currentScreen = stack[stack.length - 1];
        const currentIsTabRoot = stack.length === 1;

        if (tab === "build") {
          // For Build tab, always create fresh cook screen to reset all internal state
          const freshCook: Screen = { name: "cook", resetKey: Date.now() };
          setTransition({
            from: currentScreen,
            to: freshCook,
            direction: "back",
            fromIsTabRoot: currentIsTabRoot,
            toIsTabRoot: true
          });
          return {
            ...prevStacks,
            build: [freshCook],
          };
        } else if (stack.length > 1) {
          // For other tabs, pop to root if not already there
          const root = stack[0];
          setTransition({
            from: currentScreen,
            to: root,
            direction: "back",
            fromIsTabRoot: false,
            toIsTabRoot: true
          });
          return {
            ...prevStacks,
            [tab]: [root],
          };
        }

        // Already at root, no change
        return prevStacks;
      });
      return;
    }

    // Calculate direction based on tab order
    const fromIndex = getTabIndex(activeTab);
    const toIndex = getTabIndex(tab);
    const direction = toIndex > fromIndex ? "forward" : "back";

    const targetStack = tabStacks[tab];
    const targetScreen = screen || targetStack[targetStack.length - 1];

    // Calculate isTabRoot for both screens
    const fromIsTabRoot = currentStack.length === 1;
    const toIsTabRoot = screen ? false : targetStack.length === 1;

    setTransition({
      from: current,
      to: targetScreen,
      direction,
      fromIsTabRoot,
      toIsTabRoot,
    });

    setActiveTab(tab);

    // If a specific screen is provided, navigate to it in the new tab
    if (screen) {
      setTabStacks((stacks) => ({
        ...stacks,
        [tab]: [...stacks[tab], screen],
      }));
    }
  };

  // Resets the Recipes tab to [categories, receivedPending] and switches to
  // it, landing directly on the received-recipes list — a dedicated function
  // rather than switchToTab("recipes", {name}) — that appends the screen to
  // whatever the tab's current stack already is, which would push a
  // duplicate root (or land under unrelated depth) if the Recipes tab was
  // previously left mid-navigation, e.g. inside a recipe detail. Fetches its
  // own copy of the pending items for the list screen — a one-off fetch
  // triggered by the tap, not lifted/shared state.
  const goToReceivedShelf = async () => {
    if (transition) return;
    const items = await getPendingReceivedRecipes();
    const root: Screen = { name: "categories" };
    const list: Screen = { name: "receivedPending", items };
    const fromIndex = getTabIndex(activeTab);
    const toIndex = getTabIndex("recipes");
    const direction = toIndex > fromIndex ? "forward" : "back";
    setTransition({
      from: current,
      to: list,
      direction,
      fromIsTabRoot: isTabRoot,
      toIsTabRoot: false,
    });
    setActiveTab("recipes");
    setTabStacks((stacks) => ({
      ...stacks,
      recipes: [root, list],
    }));
  };

  const push = (s: Screen) => {
    if (transition) return;

    // Special-case: when leaving addown to create a new category for the
    // in-progress recipe, persist the draft + tray state on the addown screen
    // beneath so back navigation restores it.
    if (s.name === "newcategoryforrecipe" && current.name === "addown") {
      const updatedAddown: Screen = { ...current, draft: { ...s.draft, trayOpen: true } };
      setTransition({ from: current, to: s, direction: "forward", fromIsTabRoot: isTabRoot, toIsTabRoot: false });
      updateCurrentTabStack((st) => {
        const next = st.slice();
        next[next.length - 1] = updatedAddown;
        next.push(s);
        return next;
      });
      return;
    }

    setTransition({ from: current, to: s, direction: "forward", fromIsTabRoot: isTabRoot, toIsTabRoot: false });
    updateCurrentTabStack((st) => [...st, s]);
  };

  const back = () => {
    if (transition) return;
    if (currentStack.length <= 1) return;
    const prev = currentStack[currentStack.length - 2];
    const prevIsTabRoot = currentStack.length === 2; // After popping, will be at root
    setTransition({ from: current, to: prev, direction: "back", fromIsTabRoot: isTabRoot, toIsTabRoot: prevIsTabRoot });
    updateCurrentTabStack((st) => st.slice(0, -1));
  };

  // Pop the current addown screen AND replace the recipe screen below
  // with the updated recipe data, then animate back to it.
  const replaceRecipeAndBack = (updated: Recipe, categoryLabel: string) => {
    if (transition) return;
    if (currentStack.length < 2) return;
    const prevIdx = currentStack.length - 2;
    const prev = currentStack[prevIdx];
    if (prev.name !== "recipe") {
      back();
      return;
    }
    // Clear recipe cache for this category
    if (updated.categoryKey) {
      setRecipesByCategory(prev => {
        const next = { ...prev };
        delete next[updated.categoryKey!];
        return next;
      });
    }
    const newPrev: Screen = { name: "recipe", recipe: updated, categoryLabel };
    const prevIsTabRoot = currentStack.length === 2;
    setTransition({ from: current, to: newPrev, direction: "back", fromIsTabRoot: isTabRoot, toIsTabRoot: prevIsTabRoot });
    updateCurrentTabStack((st) => {
      const next = st.slice(0, -1);
      next[next.length - 1] = newPrev;
      return next;
    });
  };

  // Logging a cook from ChooseDishOrMenu (step 3c's "Choose a dish or menu"
  // flow) pops that screen AND stamps a toastMessage onto whichever screen
  // sits below it — "home" or "recipe", the only two push({name:
  // "chooseDishOrMenu"}) call sites — so the screen the user actually
  // started from can show "Cook logged"/"Posted" after the back-transition
  // completes. Same pop-and-rewrite shape as replaceRecipeAndBack above.
  const popChooseDishOrMenuWithToast = (message: string) => {
    if (transition) return;
    if (currentStack.length < 2) return;
    const prev = currentStack[currentStack.length - 2];
    if (prev.name !== "home" && prev.name !== "recipe") {
      back();
      return;
    }
    const newPrev: Screen = { ...prev, toastMessage: message };
    const prevIsTabRoot = currentStack.length === 2;
    setTransition({ from: current, to: newPrev, direction: "back", fromIsTabRoot: isTabRoot, toIsTabRoot: prevIsTabRoot });
    updateCurrentTabStack((st) => {
      const next = st.slice(0, -1);
      next[next.length - 1] = newPrev;
      return next;
    });
  };

  // Plan Detail's onDeleted — same pop-and-rewrite shape as
  // popChooseDishOrMenuWithToast above, but the only screen below Plan
  // Detail that owns a toastMessage slot is dishesMenusList (step 5a/5b); any
  // other screen below (e.g. CookFeed's dishMenuPostDetail) just gets a plain
  // back() with no toast.
  const popPlanDetailWithToast = (message: string) => {
    if (transition) return;
    void refreshHasPlans(); // onDeleted — a plan delete just happened
    if (currentStack.length < 2) return;
    const prev = currentStack[currentStack.length - 2];
    if (prev.name !== "dishesMenusList") {
      back();
      return;
    }
    const newPrev: Screen = { ...prev, toastMessage: message };
    const prevIsTabRoot = currentStack.length === 2;
    setTransition({ from: current, to: newPrev, direction: "back", fromIsTabRoot: isTabRoot, toIsTabRoot: prevIsTabRoot });
    updateCurrentTabStack((st) => {
      const next = st.slice(0, -1);
      next[next.length - 1] = newPrev;
      return next;
    });
  };

  // DishScreen/MenuScreen's onSaved — a save (or a cook logged from the edit
  // screen) now lands on Plan Detail instead of staying on the editor.
  // Replaces the editor at the top of the stack (not a push, not a pop) so
  // back navigation from Plan Detail goes to wherever the editor itself was
  // opened from, same depth, forward-direction transition.
  const finishDishOrMenuSaved = (groupingId: string, kind: "dish" | "menu", toastMessage?: string) => {
    if (transition) return;
    void refreshHasPlans(); // a create or update just happened — refresh the hasPlans cache
    const target: Screen = { name: "planDetail", groupingId, kind, toastMessage };
    setTransition({ from: current, to: target, direction: "forward", fromIsTabRoot: isTabRoot, toIsTabRoot: isTabRoot });
    updateCurrentTabStack((st) => {
      const next = st.slice(0, -1); // remove the editor screen
      // If the editor was opened via Plan Detail's own Edit button, the same
      // grouping's Plan Detail is still sitting right below it — drop that
      // stale copy too so Save doesn't leave two Plan Detail entries back to
      // back (which would need an extra Back tap to actually leave it).
      const below = next[next.length - 1];
      if (below && below.name === "planDetail" && below.groupingId === groupingId) {
        next.pop();
      }
      next.push(target);
      return next;
    });
  };

  // Pop the editcategory screen and replace the recipes screen below with the
  // new label, animating back to it.
  const finishEditCategory = (newLabel: string) => {
    if (transition) return;
    if (currentStack.length < 2) return;
    const prev = currentStack[currentStack.length - 2];
    if (prev.name !== "recipes") {
      back();
      return;
    }
    const newPrev: Screen = { name: "recipes", categoryKey: prev.categoryKey, categoryLabel: newLabel };
    const prevIsTabRoot = currentStack.length === 2;
    setTransition({ from: current, to: newPrev, direction: "back", fromIsTabRoot: isTabRoot, toIsTabRoot: prevIsTabRoot });
    updateCurrentTabStack((st) => {
      const next = st.slice(0, -1);
      next[next.length - 1] = newPrev;
      return next;
    });
  };

  // Pop both the editcategory and the recipes screens, animating back to
  // categories (which sits below recipes in the stack).
  const finishDeleteCategory = () => {
    if (transition) return;
    // Find the nearest "categories" screen below current; fall back to back().
    const idx = (() => {
      for (let i = currentStack.length - 2; i >= 0; i--) {
        if (currentStack[i].name === "categories") return i;
      }
      return -1;
    })();
    if (idx === -1) {
      back();
      return;
    }
    const target = currentStack[idx];
    const targetIsTabRoot = idx === 0;
    setTransition({ from: current, to: target, direction: "back", fromIsTabRoot: isTabRoot, toIsTabRoot: targetIsTabRoot });
    updateCurrentTabStack((st) => st.slice(0, idx + 1));
  };

  // Pop the addown (edit) screen and the recipe screen, animating back to
  // the recipes list (which sits below the recipe screen in the stack).
  const finishDeleteRecipe = () => {
    if (transition) return;
    const idx = (() => {
      for (let i = currentStack.length - 2; i >= 0; i--) {
        if (currentStack[i].name === "recipes") return i;
      }
      return -1;
    })();
    if (idx === -1) {
      back();
      return;
    }
    const target = currentStack[idx];
    // Clear recipe cache for this category
    if (target.name === "recipes") {
      setRecipesByCategory(prev => {
        const next = { ...prev };
        delete next[target.categoryKey];
        return next;
      });
    }
    const targetIsTabRoot = idx === 0;
    setTransition({ from: current, to: target, direction: "back", fromIsTabRoot: isTabRoot, toIsTabRoot: targetIsTabRoot });
    updateCurrentTabStack((st) => st.slice(0, idx + 1));
  };

  // Save the in-progress recipe under the freshly created category and
  // Return to the parent screen with the newly created category selected in the save flow
  const finishCreateCategoryForRecipe = (catKey: string, catLabel: string, draft: RecipeDraft, returnTo: "cook" | "addown") => {
    if (transition) return;

    // Don't save the recipe yet - just return to the parent screen with the category selected
    if (returnTo === "cook") {
      // Return to cook screen with the new category and recipe draft
      updateCurrentTabStack((prev) => {
        const newStack = prev.slice(0, -1); // Remove newcategoryforrecipe screen
        return [...newStack, { name: "cook", newCategory: { key: catKey, label: catLabel }, draft }];
      });
    } else {
      // Return to addown screen with the new category
      updateCurrentTabStack((prev) => {
        const newStack = prev.slice(0, -1); // Remove newcategoryforrecipe screen
        return [...newStack, {
          name: "addown",
          draft: { ...draft, trayOpen: true, newCategory: { key: catKey, label: catLabel } }
        }];
      });
    }
  };

  // Mirrors finishCreateCategoryForRecipe's "cook" branch — receiving a
  // recipe has no addown-equivalent, so there's only one return target.
  const finishCreateCategoryForReceived = (catKey: string, catLabel: string, item: PendingReceivedRecipe) => {
    if (transition) return;
    updateCurrentTabStack((prev) => {
      const newStack = prev.slice(0, -1); // Remove newcategoryforreceived screen
      return [...newStack, { name: "receivedRecipe", item, newCategory: { key: catKey, label: catLabel } }];
    });
  };

  // Mirrors finishCreateCategoryForReceived — suggestion detail's own
  // create-category return target.
  const finishCreateCategoryForSuggestion = (catKey: string, catLabel: string, recipe: SuggestedRecipeDetail) => {
    if (transition) return;
    updateCurrentTabStack((prev) => {
      const newStack = prev.slice(0, -1); // Remove newcategoryforsuggestion screen
      return [...newStack, { name: "suggestionDetail", recipe, newCategory: { key: catKey, label: catLabel } }];
    });
  };

  // Mirrors finishCreateCategoryForSuggestion — discovered detail's own
  // create-category return target.
  const finishCreateCategoryForDiscovered = (catKey: string, catLabel: string, recipe: DiscoveredRecipe) => {
    if (transition) return;
    updateCurrentTabStack((prev) => {
      const newStack = prev.slice(0, -1); // Remove newcategoryfordiscovered screen
      return [...newStack, { name: "discoveredDetail", recipe, newCategory: { key: catKey, label: catLabel } }];
    });
  };

  // Mirrors finishCreateCategoryForDiscovered — cook post detail's own
  // create-category return target.
  const finishCreateCategoryForCookPost = (catKey: string, catLabel: string, postId: string) => {
    if (transition) return;
    updateCurrentTabStack((prev) => {
      const newStack = prev.slice(0, -1); // Remove newcategoryforcookpost screen
      return [...newStack, { name: "cookPostDetail", postId, newCategory: { key: catKey, label: catLabel } }];
    });
  };

  // Mirrors finishCreateCategoryForCookPost — dish/menu post detail's own
  // create-category return target.
  const finishCreateCategoryForDishMenuPost = (catKey: string, catLabel: string, postId: string) => {
    if (transition) return;
    updateCurrentTabStack((prev) => {
      const newStack = prev.slice(0, -1); // Remove newcategoryfordishmenupost screen
      return [...newStack, { name: "dishMenuPostDetail", postId, newCategory: { key: catKey, label: catLabel } }];
    });
  };

  // Mirrors finishCreateCategoryForDishMenuPost — Plan Detail's own
  // create-category return target. Carries recipeId (not just the grouping)
  // since Plan Detail's save target is the embedded recipe mid-promotion,
  // not the grouping identity itself — see PlanDetail.tsx's pendingRecipeId.
  const finishCreateCategoryForPlanDetail = (catKey: string, catLabel: string, groupingId: string, kind: "dish" | "menu", recipeId: string) => {
    if (transition) return;
    updateCurrentTabStack((prev) => {
      const newStack = prev.slice(0, -1); // Remove newcategoryforplandetail screen
      return [...newStack, { name: "planDetail", groupingId, kind, newCategory: { key: catKey, label: catLabel }, pendingRecipeId: recipeId }];
    });
  };

  // Transfer to Build with a recipe and question
  const transferToRecipeChat = (recipe: SavedRecipe, question: string, onCollisionCancel: () => void) => {
    if (transition) return;

    // Atomically seed new conversation (silently replaces any existing conversation)
    // Reset message ID counter for fresh conversation
    buildMessageIdRef.current = 0;

    // Transform SavedRecipe to RecipeDraft for mini player
    const recipeDraft: RecipeDraft = {
      title: recipe.title,
      description: recipe.description,
      ingredients: recipe.ingredients,
      steps: recipe.steps,
      sourceId: String(recipe.id), // Preserve origin for update-vs-save-as-new choice
      sourceTitle: recipe.title, // Snapshot origin's title to detect drift onto a different dish later
    };

    // Set the recipe as the in-progress recipe (shows in mini player)
    setBuildCurrentRecipe(recipeDraft);

    // Create user message (visible in chat)
    const userMessage: BuildMessage = {
      id: ++buildMessageIdRef.current,
      role: "user",
      text: question.trim(),
    };
    setBuildMessages([userMessage]);

    // Build conversation history with just the user question
    // Recipe context will be injected into system prompt instead of as a fake assistant turn
    setBuildConversationHistory([
      { role: "user", content: question.trim() },
    ]);

    // Set flag to auto-fire AI call when Cook mounts
    buildAutoFireAI.current = true;

    // New seed — re-arm Cook's auto-fire guard even if a prior seed already fired
    // once this session (see buildSeedTick declaration above).
    setBuildSeedTick((t) => t + 1);

    // Navigate to Build tab
    switchToTab("build");
  };

  // Seed Build with a bare prompt and no recipe attached (Home prompt-chip
  // launch). Same shape as transferToRecipeChat, minus the recipe object.
  const seedBuildFromChip = (prompt: string) => {
    if (transition) return;

    buildMessageIdRef.current = 0;
    setBuildCurrentRecipe(null);

    const userMessage: BuildMessage = {
      id: ++buildMessageIdRef.current,
      role: "user",
      text: prompt.trim(),
    };
    setBuildMessages([userMessage]);
    setBuildConversationHistory([{ role: "user", content: prompt.trim() }]);
    setBuildSeedTick((t) => t + 1);

    switchToTab("build");
  };

  // Clear Build state only (no transition, no navigation) — for atomic clear+seed
  const clearBuildStateOnly = () => {
    setBuildMessages([]);
    setBuildConversationHistory([]);
    setBuildCurrentRecipe(null);
    buildMessageIdRef.current = 0;
  };

  // Clear Build conversation and start fresh (with animated transition)
  const clearBuildConversation = () => {
    if (transition) return; // Guard against concurrent transitions

    // Clear lifted state
    clearBuildStateOnly();

    // Trigger transition to fresh Build screen (same pattern as double-tap Build reset)
    const currentBuildScreen = tabStacks.build[tabStacks.build.length - 1];
    const freshCook: Screen = { name: "cook", resetKey: Date.now() };

    setTransition({
      from: currentBuildScreen,
      to: freshCook,
      direction: "back",
      fromIsTabRoot: true,
      toIsTabRoot: true
    });

    setTabStacks(prev => ({
      ...prev,
      build: [freshCook]
    }));
  };

  // After a recipe is saved, switch to Recipes tab and navigate to the saved recipe
  const finishSaveRecipe = (recipe: Recipe, categoryKey: string, categoryLabel: string) => {
    if (transition) return;
    // Clear recipe cache for this category
    setRecipesByCategory(prev => {
      const next = { ...prev };
      delete next[categoryKey];
      return next;
    });
    const target: Screen = { name: "recipe", recipe, categoryLabel };

    // Build the Recipes tab stack: categories → recipes → recipe
    setTabStacks((stacks) => ({
      ...stacks,
      build: [{ name: "cook" }], // Reset Build tab to root
      home: [{ name: "home" }], // Reset Home tab to root — prevents a just-saved received recipe from lingering as a stale receivedRecipe/receivedPending screen
      recipes: [
        { name: "categories" },
        { name: "recipes", categoryKey, categoryLabel },
        target,
      ],
    }));

    // Switch to Recipes tab
    setActiveTab("recipes");
  };

  useEffect(() => {
    if (!transition) return;
    const t = setTimeout(() => setTransition(null), DURATION);
    return () => clearTimeout(t);
  }, [transition]);

  const topLevelTransKey = topLevelTransition
    ? `${topLevelTransition.from}->${topLevelTransition.to}:${topLevelTransition.direction}`
    : null;
  const [topLevelArmedKey, setTopLevelArmedKey] = useState<string | null>(null);
  const topLevelAnimPhase: "start" | "end" =
    topLevelTransKey && topLevelArmedKey !== topLevelTransKey ? "start" : "end";

  useEffect(() => {
    if (!topLevelTransKey) {
      if (topLevelArmedKey !== null) setTopLevelArmedKey(null);
      return;
    }
    if (topLevelArmedKey === topLevelTransKey) return;
    let r2 = 0;
    let cancelled = false;
    const r1 = requestAnimationFrame(() => {
      if (cancelled) return;
      r2 = requestAnimationFrame(() => {
        if (cancelled) return;
        setTopLevelArmedKey(topLevelTransKey);
      });
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(r1);
      if (r2) cancelAnimationFrame(r2);
    };
  }, [topLevelTransKey, topLevelArmedKey]);

  useEffect(() => {
    if (!topLevelTransition) return;
    const t = setTimeout(() => {
      setTopLevelTransition(null);
      // After transition completes, update session state
      if (topLevelTransition.to === "auth") {
        setSession(null);
        setShowOnboarding(null);
      }
    }, DURATION + 20);
    return () => clearTimeout(t);
  }, [topLevelTransition]);

  const handleSignOut = () => {
    // Trigger transition from app to auth
    setTopLevelTransition({
      from: "app",
      to: "auth",
      direction: "back",
    });
    setAuthScreen("signin");
  };

  const handleAuthSuccess = () => {
    // Session will be updated by onAuthStateChange listener
    // Onboarding check will happen automatically
  };

  // Called once the user has set a new password on the recovery session.
  // updateUser() fires USER_UPDATED, not SIGNED_IN/INITIAL_SESSION, so the
  // profile-init branch above never runs for this session — showOnboarding
  // would stay null forever, and getCurrentView() would return null (blank
  // screen) the moment passwordRecoveryActive clears. Fetching the live
  // session and running the SAME runProfileInit used by a normal sign-in
  // (setting profileInitialized.current first, exactly like that branch
  // does) puts this session through identical routing before the gate is
  // released, so the user lands on home/onboarding exactly as a normal
  // sign-in would — no blank-screen frame in between.
  const handlePasswordRecoveryComplete = async () => {
    const { data: { session: currentSession } } = await supabase.auth.getSession();
    if (currentSession) {
      setSession(currentSession);
      profileInitialized.current = true;
      await runProfileInit(currentSession);
    }
    setPasswordRecoveryActive(false);
  };

  // Tapping either CTA on the logged-out share view writes the pending token
  // (last write wins — a single key, no queue) then drops straight into
  // AuthFlow on the matching screen. localStorage, not URL params or
  // in-memory state, because this hold must survive a full OAuth redirect
  // round-trip (chunk 3 reads it back after signup/onboarding completes).
  // Setting sharedSnapshot to null is what moves getCurrentView() off
  // "shared-recipe" and onto "auth" — no topLevelTransition animation, same
  // as the plain swap used elsewhere when view-determining state changes.
  const handleShareSignUpTap = () => {
    if (sharedToken) localStorage.setItem(PENDING_SHARE_TOKEN_KEY, sharedToken);
    setAuthScreen("signup");
    // Clear both, not just the snapshot — sharedToken feeds the
    // session-resolving effect's dependency array, so leaving it set would
    // re-trigger a fetch (and resurface this view) on a later, unrelated
    // sign-out in the same tab.
    setSharedToken(null);
    setSharedSnapshot(null);
  };

  const handleShareSignInTap = () => {
    if (sharedToken) localStorage.setItem(PENDING_SHARE_TOKEN_KEY, sharedToken);
    setAuthScreen("signin");
    setSharedToken(null);
    setSharedSnapshot(null);
  };

  const renderTopLevelView = (view: "auth" | "onboarding" | "app" | "shared-recipe") => {
    if (view === "shared-recipe") {
      return (
        <SharedRecipeView
          snapshot={sharedSnapshot as RecipeShareSnapshot}
          shareToken={sharedToken as string}
          onSignUp={handleShareSignUpTap}
          onSignIn={handleShareSignInTap}
        />
      );
    }
    if (view === "auth") {
      return (
        <AuthFlow
          initialScreen={authScreen}
          onSuccess={handleAuthSuccess}
          onPasswordRecoveryComplete={handlePasswordRecoveryComplete}
        />
      );
    }
    if (view === "onboarding") {
      return <Onboarding onComplete={() => setShowOnboarding(false)} profile={profile} onUpdate={updateProfile} />;
    }
    return (
      <div style={{ display: "flex", flexDirection: "column", height: "100%", position: "relative", background: "#FAF7F2" }}>
        <ScreenStage
          current={current}
          transition={transition}
          push={push}
          back={back}
          isTabRoot={isTabRoot}
          replaceRecipe={replaceRecipeAndBack}
          finishEditCategory={finishEditCategory}
          finishDeleteCategory={finishDeleteCategory}
          finishDeleteRecipe={finishDeleteRecipe}
          finishCreateCategoryForRecipe={finishCreateCategoryForRecipe}
          finishCreateCategoryForReceived={finishCreateCategoryForReceived}
          finishCreateCategoryForSuggestion={finishCreateCategoryForSuggestion}
          finishCreateCategoryForDiscovered={finishCreateCategoryForDiscovered}
          finishSaveRecipe={finishSaveRecipe}
          onSignOut={handleSignOut}
          profile={profile}
          updateProfile={async (updates) => updateProfile(updates, session?.user?.id)}
          recipesByCategory={recipesByCategory}
          ensureRecipesLoaded={ensureRecipesLoaded}
          clearRecipeCache={clearRecipeCache}
          buildMessages={buildMessages}
          setBuildMessages={setBuildMessages}
          buildConversationHistory={buildConversationHistory}
          setBuildConversationHistory={setBuildConversationHistory}
          buildCurrentRecipe={buildCurrentRecipe}
          setBuildCurrentRecipe={setBuildCurrentRecipe}
          clearBuildConversation={clearBuildConversation}
          buildMessageIdRef={buildMessageIdRef}
          transferToRecipeChat={transferToRecipeChat}
          buildSeedTick={buildSeedTick}
          seedBuildFromChip={seedBuildFromChip}
          goToReceivedShelf={goToReceivedShelf}
          switchToTab={switchToTab}
          cookFeedState={cookFeedState}
          finishCreateCategoryForCookPost={finishCreateCategoryForCookPost}
          currentUserId={session?.user?.id ?? null}
          popChooseDishOrMenuWithToast={popChooseDishOrMenuWithToast}
          finishCreateCategoryForDishMenuPost={finishCreateCategoryForDishMenuPost}
          dishMenuPostDetailCache={dishMenuPostDetailCache}
          ensureDishMenuPostDetailLoaded={ensureDishMenuPostDetailLoaded}
          setDishMenuPostDetailSaved={setDishMenuPostDetailSaved}
          cookPostDetailCache={cookPostDetailCache}
          ensureCookPostDetailLoaded={ensureCookPostDetailLoaded}
          setCookPostDetailSaved={setCookPostDetailSaved}
          finishDishOrMenuSaved={finishDishOrMenuSaved}
          popPlanDetailWithToast={popPlanDetailWithToast}
          finishCreateCategoryForPlanDetail={finishCreateCategoryForPlanDetail}
          hasPlans={hasPlans}
        />
        <BottomTabBar activeTab={activeTab} onTabClick={switchToTab} />
      </div>
    );
  };

  const getCurrentView = (): "auth" | "onboarding" | "app" | "shared-recipe" | null => {
    if (passwordRecoveryActive) return "auth";
    if (session === undefined) return null;
    if (session === null) {
      // Logged-in arrivals with ?share= ignore the param entirely (unchanged
      // today's behavior) — this branch only ever runs for a logged-out
      // visitor. A bad/legacy token or a failed fetch resolves sharedSnapshot
      // to null, which falls through silently to the normal auth screen —
      // never an error wall.
      if (sharedToken === undefined) return null;
      if (sharedToken) {
        if (sharedSnapshot === undefined) return null;
        if (sharedSnapshot) return "shared-recipe";
      }
      return "auth";
    }
    if (showOnboarding === null) return null;
    if (showOnboarding) return "onboarding";
    return "app";
  };

  const currentView = getCurrentView();

  const layerBase: CSSProperties = {
    position: "absolute",
    inset: 0,
    height: "100%",
    display: "flex",
    flexDirection: "column",
    background: "#FAF7F2",
    willChange: "transform",
  };

  // Unified top-level tree structure
  const isTopLevelTransitioning = !!topLevelTransition;
  const topLevelFrom = topLevelTransition?.from;
  const topLevelDirection = topLevelTransition?.direction;

  // Calculate transforms and z-index for top-level transition
  let currentViewTransform = "translateX(0)";
  let topLevelFromTransform = "translateX(0)";
  let currentViewZ = 1;
  let topLevelFromZ = 1;

  if (isTopLevelTransitioning && topLevelDirection) {
    if (topLevelDirection === "forward") {
      currentViewTransform = topLevelAnimPhase === "start" ? "translateX(100%)" : "translateX(0)";
      topLevelFromTransform = topLevelAnimPhase === "start" ? "translateX(0)" : "translateX(-25%)";
      currentViewZ = 2;
      topLevelFromZ = 1;
    } else {
      currentViewTransform = topLevelAnimPhase === "start" ? "translateX(-25%)" : "translateX(0)";
      topLevelFromTransform = topLevelAnimPhase === "start" ? "translateX(0)" : "translateX(100%)";
      currentViewZ = 1;
      topLevelFromZ = 2;
    }
  }

  const topLevelTransitionStyle = isTopLevelTransitioning && topLevelAnimPhase !== "start"
    ? `transform ${DURATION}ms ${EASE}`
    : "none";

  return (
    <div style={S.page} className="td-fullscreen-height">
      <div style={S.phone} className="td-fullscreen-height">
        {currentView === null ? null : (
          <div style={{ position: "relative", width: "100%", height: "100%", overflow: "hidden", background: "#FAF7F2" }}>
            {/* Base layer - always renders currentView (stable tree position) */}
            <div
              style={{
                ...layerBase,
                position: isTopLevelTransitioning ? "absolute" : "relative",
                transform: currentViewTransform,
                transition: topLevelTransitionStyle,
                zIndex: currentViewZ,
                pointerEvents: isTopLevelTransitioning ? "none" : "auto",
              }}
            >
              {renderTopLevelView(currentView)}
            </div>

            {/* Overlay layer - only during transitions, renders from view */}
            {isTopLevelTransitioning && topLevelFrom && (
              <div
                style={{
                  ...layerBase,
                  position: "absolute",
                  inset: 0,
                  transform: topLevelFromTransform,
                  transition: topLevelTransitionStyle,
                  zIndex: topLevelFromZ,
                  pointerEvents: "none",
                }}
              >
                {renderTopLevelView(topLevelFrom)}
              </div>
            )}
          </div>
        )}
      </div>
      {import.meta.env.DEV && (
        <button
          onClick={async () => {
            await updateProfile({ onboarding_complete: false });
            setTabStacks({
              build: [{ name: "cook" }],
              recipes: [{ name: "categories" }],
              grocery: [{ name: "grocerylist" }],
              feed: [{ name: "cookFeed" }],
              home: [{ name: "home" }],
            });
            setActiveTab("build");
            setShowOnboarding(true);
          }}
          style={{
            position: "fixed",
            bottom: 12,
            right: 12,
            zIndex: 9999,
            background: "rgba(12,68,124,0.85)",
            color: "#EEF4F8",
            border: "none",
            borderRadius: 100,
            padding: "6px 12px",
            fontFamily: "'DM Sans', sans-serif",
            fontSize: 10,
            fontWeight: 500,
            letterSpacing: "0.12em",
            textTransform: "uppercase",
            cursor: "pointer",
            opacity: 0.7,
          }}
        >
          Reset onboarding
        </button>
      )}
    </div>
  );
}

function ScreenStage({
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

/* ---------------- Placeholder ---------------- */
/* ---------------- Cook ---------------- */
function Cook({ back, push, finishSaveRecipe, screen, isTabRoot, profile, onUpdate, messages, setMessages, conversationHistory, setConversationHistory, currentRecipe, setCurrentRecipe, onClearConversation, messageIdRef, seedTick }: {
  back: () => void;
  push: (s: Screen) => void;
  finishSaveRecipe: (recipe: Recipe, categoryKey: string, categoryLabel: string) => void;
  screen: Extract<Screen, { name: "cook" }>;
  isTabRoot: boolean;
  profile?: ProfileType | null;
  onUpdate?: (updates: Partial<ProfileType>) => Promise<void>;
  messages: BuildMessage[];
  setMessages: (messages: BuildMessage[] | ((prev: BuildMessage[]) => BuildMessage[])) => void;
  conversationHistory: ConversationMessage[];
  setConversationHistory: (history: ConversationMessage[] | ((prev: ConversationMessage[]) => ConversationMessage[])) => void;
  currentRecipe: RecipeDraft | null;
  setCurrentRecipe: (recipe: RecipeDraft | null) => void;
  onClearConversation: () => void;
  messageIdRef: React.MutableRefObject<number>;
  seedTick: number;
}) {

  const [trayOpen, setTrayOpen] = useState(!!screen.newCategory);
  const [newCategorySelection, setNewCategorySelection] = useState<{ key: string; label: string } | null>(screen.newCategory || null);
  const [showUpdateChoice, setShowUpdateChoice] = useState(false); // Two-button choice for update vs save-as-new
  const [showOverwriteConfirm, setShowOverwriteConfirm] = useState(false); // Confirm-before-destroy modal, shown after tapping Update
  const [showNameInput, setShowNameInput] = useState(false); // Name input for save-as-new
  const [saveAsNewName, setSaveAsNewName] = useState(""); // Temporary name for save-as-new
  const [typing, setTyping] = useState(false);
  const [input, setInput] = useState("");
  const [recipeRevealed, setRecipeRevealed] = useState(!!currentRecipe);
  const [miniBarVisible, setMiniBarVisible] = useState(!!currentRecipe);
  const [miniTitleVisible, setMiniTitleVisible] = useState(!!currentRecipe);
  const [expanded, setExpanded] = useState(false);
  const [generatingRecipe, setGeneratingRecipe] = useState(false);
  const [recipePulse, setRecipePulse] = useState(false);
  const [showRefreshConfirm, setShowRefreshConfirm] = useState(false);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const bottomBarRef = useRef<HTMLDivElement | null>(null);
  const [bottomBarHeight, setBottomBarHeight] = useState(0);
  const abortControllerRef = useRef<AbortController | null>(null);

  // iOS Safari doesn't shrink window.innerHeight (the layout viewport) when
  // the keyboard opens or pans the visual viewport to keep a focused input
  // visible — this screen's height:"100%" column (already correctly reserves
  // space for the overlaid BottomTabBar, see ScreenStage's paddingBottom:64)
  // doesn't account for either, so content behind the keyboard/pan gets
  // hidden. `keyboardGap` is the delta between the layout viewport and
  // window.visualViewport — ~0 with no keyboard (preserving the existing
  // height:"100%" sizing exactly), and the keyboard's height once it opens —
  // shrinking the column by exactly that amount keeps the input pinned just
  // above the keyboard instead of relying on native scroll compensation.
  const [keyboardGap, setKeyboardGap] = useState(0);
  useEffect(() => {
    const vv = typeof window !== "undefined" ? window.visualViewport : null;
    if (!vv) return;
    const update = () => setKeyboardGap(Math.max(0, window.innerHeight - vv.height));
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
    };
  }, []);

  // Moment-aware daily chips (same selection Home uses). Deterministic per
  // (userId, local date) so it's stable all day but recomputes across
  // days/users instead of freezing at first mount.
  const chipUserId = profile?.id ?? "anonymous";
  const chipTodayDateKey = new Date().toDateString();
  const displayChips = useMemo(() => {
    const today = new Date();
    return selectDailyChips({
      today,
      userId: chipUserId,
      tasteProfile: profile?.taste_profile ?? null,
      recentlyShownIds: getRecentlyShownChipIds(chipUserId, today),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chipUserId, chipTodayDateKey, profile?.taste_profile]);

  // Record today's picks into the ~14-day don't-repeat memory once per
  // (user, day) — this effect only reruns when its deps change, not on every
  // remount, so a same-day remount doesn't re-stack or corrupt the window.
  useEffect(() => {
    recordShownChipIds(chipUserId, displayChips.map((c) => c.prompt));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chipUserId, chipTodayDateKey]);

  useEffect(() => {
    const measure = () => {
      if (bottomBarRef.current) setBottomBarHeight(bottomBarRef.current.offsetHeight);
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [recipeRevealed]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, typing, miniBarVisible, keyboardGap]);

  useEffect(() => {
    if (recipePulse) {
      const timer = setTimeout(() => setRecipePulse(false), 800);
      return () => clearTimeout(timer);
    }
  }, [recipePulse]);

  // Auto-fire AI call when transferring from recipe chat, or when seeded from
  // a Home prompt chip. Guard is keyed on seedTick (bumped by App on every
  // seed) rather than a plain fired-once boolean, because Cook survives
  // ordinary tab switches — a plain boolean would only ever fire once per
  // app session, silently no-op-ing every seed after the first.
  const firedSeedTickRef = useRef<number | null>(null);
  useEffect(() => {
    const seededShape =
      !typing &&
      messages.length === 1 &&
      messages[0].role === "user" &&
      conversationHistory.length === 1 &&
      conversationHistory[0].role === "user" &&
      firedSeedTickRef.current !== seedTick;

    // Existing case: transferToRecipeChat (Recipe Card chat icon) — a recipe is attached.
    const isRecipeAttachedSeed = currentRecipe !== null;
    // New case: seedBuildFromChip (Home prompt chip) — no recipe attached.
    const isPromptOnlySeed = currentRecipe === null;

    const needsAutoFire = seededShape && (isRecipeAttachedSeed || isPromptOnlySeed);

    if (needsAutoFire) {
      firedSeedTickRef.current = seedTick; // Mark this seed as fired to prevent re-firing
      // Fire AI call with the existing conversation history
      fireAICall(conversationHistory);
    }
  }, [messages, conversationHistory, typing, currentRecipe, seedTick]);

  // Shared allergy-gated generation sequence used by fireAICall (auto-fire),
  // sendMessage, and handleChipClick: build system prompt → call ai-chat →
  // stream → parse → scanRecipeDraftForBig9, regenerating up to
  // MAX_ALLERGEN_SAFE_ATTEMPTS times on a hit before surfacing an honest
  // failure. The three call sites were identical except for the `history`
  // passed in and a few dev-console-only log strings, captured here via
  // `source`.
  const runAllergyGatedGeneration = async (history: ConversationMessage[], source: "auto-fire" | "send" | "chip") => {
    // Load user profile from state
    const palate = profile?.palate || "";
    const inspiration = profile?.inspiration || "";
    const constraints = profile?.constraints || "";
    const allergiesRaw = profile?.allergies ?? null;
    const userAllergens = effectiveAllergensForScan(allergiesRaw);

    try {
      if (source === "auto-fire") {
        console.log("Calling AI chat API (auto-fire)...");
      } else if (source === "send") {
        console.log("Calling AI chat API...");
      }

      // Get the real caller access token for authorization
      const accessToken = await getAccessToken();
      if (!accessToken) {
        throw new Error("No active session");
      }

      // Create AI message immediately — shared across allergen-retry attempts
      // below, so a regeneration updates this same bubble rather than
      // stacking a new one. `typing` stays true (TypingBubble keeps showing)
      // until the first streamed chunk actually arrives, below.
      const aiMessageId = ++messageIdRef.current;
      setMessages((m) => [...m, { id: aiMessageId, role: "ai", text: "" }]);

      let lastHits: Big9Hit[] = [];

      for (let attempt = 0; attempt < MAX_ALLERGEN_SAFE_ATTEMPTS; attempt++) {
        // Build system prompt (single source of truth — see buildSystemPrompt).
        // On a retry, append a louder, specific correction naming what slipped through.
        let finalSystemPrompt = buildSystemPrompt({ palate, inspiration, constraints, allergies: allergiesRaw }, currentRecipe);
        if (attempt > 0) {
          finalSystemPrompt += buildAllergenCorrectionNote(lastHits);
        }

        // Call Supabase Edge Function
        const response = await fetch(
          "https://xzpmmthreeyscidhwriv.supabase.co/functions/v1/ai-chat",
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Authorization": `Bearer ${accessToken}`,
            },
            body: JSON.stringify({
              messages: history,
              systemPrompt: finalSystemPrompt,
              call_type: "build-chat",
              user_id: profile?.id ?? null,
            }),
          }
        );

        if (!response.ok) {
          const errorText = await response.text();
          throw new Error(`Edge Function error: ${errorText}`);
        }

        const stream = parseSSEStream(response);

        let fullText = "";

        for await (const chunk of stream) {
          if (chunk.type === "content_block_delta" && chunk.delta.type === "text_delta") {
            // First real content of the response — stop showing TypingBubble.
            setTyping(false);
            fullText += chunk.delta.text;

            // Detect if recipe generation has started
            if (!generatingRecipe && fullText.includes("<recipe>")) {
              setGeneratingRecipe(true);
            }

            // Strip recipe XML from display text
            let displayText = fullText;
            displayText = displayText.replace(/<recipe>[\s\S]*?<\/recipe>/g, "");
            const recipeStartIndex = displayText.indexOf("<recipe>");
            if (recipeStartIndex !== -1) {
              displayText = displayText.substring(0, recipeStartIndex);
            }
            displayText = displayText.trim();

            setMessages((m) => m.map(msg =>
              msg.id === aiMessageId ? { ...msg, text: displayText } : msg
            ));
          }
        }

        if (source !== "chip") {
          console.log("Anthropic response received");
        }

        if (!fullText) {
          throw new Error("Empty response from API");
        }

        const parsedRecipe = parseRecipeFromAIResponse(fullText, currentRecipe?.sourceId, currentRecipe?.sourceTitle);

        // Deterministic allergen backstop — scan the ACTUAL parsed recipe (title,
        // description, ingredients, and step text) against this user's Big-9
        // allergens before showing or saving anything.
        const hits = parsedRecipe ? scanRecipeDraftForBig9(parsedRecipe, userAllergens) : [];

        if (hits.length === 0) {
          // Clean (or no recipe in this turn at all) — this is the response we keep.
          const displayText = fullText.replace(/<recipe>[\s\S]*?<\/recipe>/g, "").trim();
          setMessages((m) => m.map(msg =>
            msg.id === aiMessageId ? { ...msg, text: displayText || "..." } : msg
          ));

          // Update conversation history
          setConversationHistory([...history, { role: "assistant", content: fullText }]);

          // Handle recipe if present (update the existing recipe)
          if (parsedRecipe) {
            setCurrentRecipe(parsedRecipe);
            setGeneratingRecipe(false);

            // Trigger mini player animation
            if (!recipeRevealed) {
              setRecipeRevealed(true);
              setTimeout(() => {
                setMiniBarVisible(true);
                setTimeout(() => {
                  setMiniTitleVisible(true);
                  setRecipePulse(true);
                }, 200);
              }, 300);
            } else {
              setMiniBarVisible(true);
              setMiniTitleVisible(true);
              setRecipePulse(true);
            }
          }
          return;
        }

        // Hit — never render or save this recipe.
        lastHits = hits;
        if (attempt === MAX_ALLERGEN_SAFE_ATTEMPTS - 1) {
          console.error("Allergen backstop: exhausted retries without a clean recipe", hits);
          setGeneratingRecipe(false);
          const failureText = allergenFailureMessage(hits);
          setMessages((m) => m.map(msg =>
            msg.id === aiMessageId ? { ...msg, text: failureText } : msg
          ));
          setConversationHistory([...history, { role: "assistant", content: failureText }]);
          return;
        }
        console.warn(`Allergen backstop: attempt ${attempt + 1} contained a hit, regenerating`, hits);
      }
    } catch (error) {
      console.error(source === "auto-fire" ? "Error in auto-fire AI call:" : "Error sending message:", error);
      setTyping(false);
      setGeneratingRecipe(false);
      setMessages((m) => [
        ...m,
        {
          id: ++messageIdRef.current,
          role: "ai",
          text: `Error: ${error instanceof Error ? error.message : "Unknown error"}`,
        },
      ]);
    }
  };

  const fireAICall = async (history: ConversationMessage[]) => {
    if (isAccountDeletionInFlight()) return;
    setTyping(true);
    setGeneratingRecipe(false);
    await runAllergyGatedGeneration(history, "auto-fire");
  };

  const sendMessage = async () => {
    if (!input.trim() || typing) return;
    if (isAccountDeletionInFlight()) return;

    // Collapse expanded recipe card if open
    if (expanded) {
      setExpanded(false);
    }

    const userText = input.trim();
    const userMsg: BuildMessage = { id: ++messageIdRef.current, role: "user", text: userText };
    setMessages((m) => [...m, userMsg]);
    setInput("");
    setTyping(true);
    setGeneratingRecipe(false);

    // Add user message to conversation history
    const updatedHistory = [...conversationHistory, { role: "user" as const, content: userText }];
    setConversationHistory(updatedHistory);

    await runAllergyGatedGeneration(updatedHistory, "send");
  };

  const onUpdateRecipe = async () => {
    if (!currentRecipe || !currentRecipe.sourceId) return;

    try {
      // Step 5: Edge case handling - if updateSavedRecipe returns null, the recipe was deleted
      const updatedRecipe = await updateSavedRecipe(currentRecipe.sourceId, {
        title: currentRecipe.title,
        description: currentRecipe.description,
        ingredients: currentRecipe.ingredients,
        steps: currentRecipe.steps,
      });

      if (!updatedRecipe) {
        // Recipe was deleted - fall back to save-as-new path
        setTrayOpen(true);
        return;
      }

      // Re-anchor: keep sourceId pointing at the updated recipe (same ID), and
      // refresh sourceTitle to what was just written so the next AI turn's
      // drift check compares against the recipe's current true title.
      setCurrentRecipe({
        ...currentRecipe,
        sourceId: String(updatedRecipe.id), // Explicitly re-anchor for next save
        sourceTitle: updatedRecipe.title,
      });

      // Query the first category this recipe is in (for navigation)
      const userId = (await supabase.auth.getUser()).data.user?.id;
      if (userId) {
        const { data: categoryData } = await supabase
          .from('recipe_categories')
          .select('category_id, categories!inner(name)')
          .eq('recipe_id', updatedRecipe.id)
          .eq('user_id', userId)
          .limit(1)
          .single();

        if (categoryData) {
          const catKey = categoryData.category_id;
          const catLabel = (categoryData.categories as any).name;

          // Build Recipe object for navigation
          // (finishSaveRecipe handles cache clearing — no need to duplicate it here)
          const recipe: Recipe = {
            title: updatedRecipe.title,
            description: updatedRecipe.description,
            color: "linear-gradient(135deg, #C5DCF4 0%, #85B7EB 100%)",
            category: catLabel.toLowerCase(),
            ingredients: updatedRecipe.ingredients,
            steps: updatedRecipe.steps,
            savedId: updatedRecipe.id,
            categoryKey: catKey,
          };

          finishSaveRecipe(recipe, catKey, catLabel);
          return;
        }
      }

      // Fallback: if no category found, update succeeded but can't navigate
      // Rare edge case (recipe has no categories or query failed) — return to previous screen
      back();
    } catch (error) {
      console.error('Error in onUpdateRecipe:', error);
      // On error, fall back to save-as-new
      setTrayOpen(true);
    }
  };

  const onPickCategory = async (catKey: string, catLabel: string) => {
    if (!currentRecipe) return;

    const recipeId = await saveRecipe({
      id: Date.now(),
      title: currentRecipe.title,
      description: currentRecipe.description,
      category: catKey,
      ingredients: currentRecipe.ingredients,
      steps: currentRecipe.steps,
      createdAt: new Date().toISOString(),
    }, 'ai', catKey); // AI-generated recipe with category association

    // F&F-BET (swappable): For save-as-new, base stays anchored to original sourceId.
    // This allows spinning off multiple siblings from one base in a single chat session.
    // currentRecipe.sourceId is intentionally NOT updated here (would re-anchor to new recipe).
    // To reverse behavior: add `setCurrentRecipe({ ...currentRecipe, sourceId: recipeId })` here.

    const recipe: Recipe = {
      title: currentRecipe.title,
      description: currentRecipe.description,
      color: "linear-gradient(135deg, #C5DCF4 0%, #85B7EB 100%)",
      category: catLabel.toLowerCase(),
      ingredients: currentRecipe.ingredients,
      steps: currentRecipe.steps,
      savedId: recipeId,
      categoryKey: catKey,
    };
    setTrayOpen(false);
    // recipe_saved — recipe saved from Build/chat
    if (recipeId) logEvent("recipe_saved", { recipe_id: recipeId, source: "build_chat" });
    finishSaveRecipe(recipe, catKey, catLabel);
  };

  const onPickNewCategory = () => {
    if (!currentRecipe) return;

    setTrayOpen(false);
    push({
      name: "newcategoryforrecipe",
      draft: {
        title: currentRecipe.title,
        description: currentRecipe.description,
        ingredients: currentRecipe.ingredients,
        steps: currentRecipe.steps,
      },
      returnTo: "cook",
    });
  };

  const isEmpty = messages.length === 0;
  const placeholder = "ask anything";

  const handleChipClick = (text: string) => {
    if (typing) return;
    if (isAccountDeletionInFlight()) return;
    // Directly send the chip text as a message
    const userText = text.trim();
    const userMsg: BuildMessage = { id: ++messageIdRef.current, role: "user", text: userText };
    setMessages((m) => [...m, userMsg]);
    setTyping(true);
    setGeneratingRecipe(false);

    const updatedHistory = [...conversationHistory, { role: "user" as const, content: userText }];
    setConversationHistory(updatedHistory);

    (async () => {
      await runAllergyGatedGeneration(updatedHistory, "chip");
    })();
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", height: keyboardGap > 0 ? `calc(100% - ${keyboardGap}px)` : "100%", position: "relative", background: "#FAF7F2" }}>
      {/* Header - Logo (and Write your own button when empty) */}
      {!expanded && (
        <div style={{ height: 52, display: "flex", alignItems: "center", justifyContent: "flex-end", padding: "20px 24px 0 24px", flexShrink: 0, position: "relative", zIndex: 1 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            {isEmpty && (
              <button
                onClick={() => push({ name: "addown" })}
                style={{
                  fontSize: 10,
                  fontWeight: 500,
                  letterSpacing: "0.06em",
                  textTransform: "uppercase",
                  color: "rgba(35,60,0,0.6)",
                  border: "1px solid rgba(35,60,0,0.2)",
                  borderRadius: 20,
                  padding: "7px 14px",
                  background: "transparent",
                  cursor: "pointer",
                  fontFamily: "Inter, sans-serif",
                }}
              >
                Write a recipe
              </button>
            )}
            {!isEmpty && (
              <button
                onClick={() => setShowRefreshConfirm(true)}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  width: 36,
                  height: 36,
                  background: "transparent",
                  border: "none",
                  cursor: "pointer",
                  color: "rgba(35,60,0,0.5)",
                  padding: 0,
                }}
                aria-label="Refresh chat"
              >
                <IconRefresh size={20} stroke={1.5} />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Body */}
      {isEmpty ? (
        <>
          {/* Hero text */}
          <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", padding: "0 32px 20px", position: "relative", zIndex: 1 }}>
            <div style={{
              fontFamily: "Inter, sans-serif",
              fontStyle: "normal",
              fontSize: 30,
              fontWeight: 300,
              color: "#233C00",
              textTransform: "lowercase",
              lineHeight: 1.1,
              textAlign: "center",
            }}>
              what's on<br />the menu?
            </div>
          </div>

          {/* Prompt chips - horizontal scrolling row */}
          <div style={{
            flexShrink: 0,
            display: "flex",
            flexDirection: "row",
            overflowX: "auto",
            padding: "0 20px 8px",
            position: "relative",
            zIndex: 1,
            gap: 12,
            WebkitOverflowScrolling: "touch",
          }}>
            {displayChips.map((chip, index) => (
              <button
                key={index}
                onClick={() => handleChipClick(chip.prompt)}
                style={{
                  minWidth: 200,
                  height: 72,
                  background: "rgba(35,60,0,0.06)",
                  border: "1px solid rgba(35,60,0,0.1)",
                  borderRadius: 16,
                  padding: "14px 16px",
                  cursor: "pointer",
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "flex-start",
                  justifyContent: "center",
                  gap: 4,
                  flexShrink: 0,
                }}
              >
                <div style={{
                  fontFamily: "Inter, sans-serif",
                  fontWeight: 700,
                  fontSize: 15,
                  color: "#233C00",
                  lineHeight: 1.2,
                }}>
                  {chip.header}
                </div>
                <div style={{
                  fontFamily: "Fraunces, serif",
                  fontStyle: "italic",
                  fontWeight: 300,
                  fontSize: 13,
                  color: "rgba(35,60,0,0.55)",
                  lineHeight: 1.2,
                }}>
                  {chip.body}
                </div>
              </button>
            ))}
          </div>
        </>
      ) : (
        <div ref={scrollRef} style={{ flex: 1, overflowY: "auto", padding: "48px 20px 12px", display: "flex", flexDirection: "column", gap: 20, position: "relative", zIndex: 1 }}>
          {messages.map((m) => (
            <ChatBubble key={m.id} role={m.role} text={m.text} />
          ))}
          {typing && <TypingBubble />}
          {generatingRecipe && <RecipeGeneratingIndicator />}
        </div>
      )}

      {/* Expanded recipe overlay — grows upward out of the mini player */}
      {currentRecipe && (
        <ExpandedRecipeOverlay
          open={expanded}
          bottomOffset={bottomBarHeight}
          onSave={() => {
            // If recipe has a sourceId, show update-vs-save-as-new choice
            // Otherwise, go straight to normal save flow
            if (currentRecipe.sourceId) {
              setShowUpdateChoice(true);
            } else {
              setTrayOpen(true);
            }
          }}
          recipe={currentRecipe}
        />
      )}

      {/* Bottom bars (mini player + input) — never move, never hide */}
      <div ref={bottomBarRef} style={{ flexShrink: 0, position: "relative", zIndex: 60 }}>
        {recipeRevealed && currentRecipe && (
          <div
            onClick={() => setExpanded((v) => !v)}
            style={{
              background: "#FAF7F2",
              borderTop: "1px solid rgba(35,60,0,0.08)",
              padding: "12px 20px",
              display: "flex",
              alignItems: "center",
              gap: 12,
              cursor: "pointer",
              opacity: !miniBarVisible ? 0 : (generatingRecipe && recipeRevealed ? 0.5 : 1),
              transition: generatingRecipe ? "opacity 300ms ease" : "opacity 600ms ease",
              boxShadow: recipePulse ? "0 0 0 rgba(42, 78, 90, 0)" : "0 0 0 rgba(42, 78, 90, 0)",
              animation: recipePulse ? "tipsyRecipePulse 800ms ease-out" : "none",
            }}
          >
            <img
              src={watermarkSquare}
              alt=""
              style={{
                width: 40,
                height: 40,
                flexShrink: 0,
                display: "block",
                border: "none",
                background: "none",
              }}
            />
            <div style={{
              flex: 1, overflow: "hidden",
              opacity: miniTitleVisible ? 1 : 0,
              transition: "opacity 150ms ease",
            }}>
              <div style={{
                fontFamily: "Inter, sans-serif",
                fontSize: 10,
                textTransform: "uppercase",
                letterSpacing: "0.08em",
                color: "rgba(35,60,0,0.35)",
                fontWeight: 500,
              }}>
                Recipe ready
              </div>
              <div style={{
                fontFamily: "Inter, sans-serif",
                fontSize: 15,
                color: "#233C00",
                fontWeight: 500,
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
              }}>
                {currentRecipe.title}
              </div>
            </div>
            <div style={{ color: "rgba(35,60,0,0.35)", fontSize: 18, flexShrink: 0, lineHeight: 1 }}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                <polyline points={expanded ? "6 9 12 15 18 9" : "18 15 12 9 6 15"} />
              </svg>
            </div>
          </div>
        )}
        <style>{`
          @keyframes tipsyRecipePulse {
            0% {
              box-shadow: 0 0 0 0 rgba(42, 78, 90, 0.4);
            }
            50% {
              box-shadow: 0 0 20px 8px rgba(42, 78, 90, 0.3);
            }
            100% {
              box-shadow: 0 0 0 0 rgba(42, 78, 90, 0);
            }
          }
        `}</style>

        <CookInputBar
          value={input}
          onChange={setInput}
          onSend={sendMessage}
          placeholder={placeholder}
          disabled={typing}
          voiceEnabled
        />
      </div>

      {/* Update-vs-Save-as-New choice sheet */}
      {showUpdateChoice && currentRecipe && (
        <div
          onClick={() => setShowUpdateChoice(false)}
          style={{
            position: "absolute",
            inset: 0,
            background: "rgba(35, 60, 0, 0.08)",
            zIndex: 80,
            display: "flex",
            alignItems: "flex-end",
            justifyContent: "center",
            animation: "tipsy-fade 0.22s ease",
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              background: "#FAF7F2",
              borderRadius: "24px 24px 0 0",
              padding: "16px 20px 24px",
              width: "100%",
              animation: "tipsy-slideup 0.32s cubic-bezier(0.32, 0.72, 0, 1)",
            }}
          >
            {/* Handle */}
            <div style={{ width: 36, height: 4, borderRadius: 2, background: "rgba(35,60,0,0.15)", margin: "0 auto 20px" }} />

            {/* Buttons */}
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              {/* Primary: Update — labeled with the recipe being overwritten (sourceTitle),
                  not the in-progress recipe's title, so the label always names the same
                  row the write will target. Tapping opens a confirm step rather than
                  writing immediately. */}
              <button
                onClick={() => {
                  setShowUpdateChoice(false);
                  setShowOverwriteConfirm(true);
                }}
                style={{
                  width: "100%",
                  padding: "16px 20px",
                  background: "#233C00",
                  color: "#FAF7F2",
                  border: "none",
                  borderRadius: 14,
                  fontFamily: "Inter, sans-serif",
                  fontSize: 15,
                  fontWeight: 500,
                  textTransform: "uppercase",
                  letterSpacing: "0.05em",
                  cursor: "pointer",
                }}
              >
                Update {currentRecipe.sourceTitle ?? currentRecipe.title}
              </button>

              {/* Secondary: Save as new */}
              <button
                onClick={() => {
                  setShowUpdateChoice(false);
                  setSaveAsNewName(currentRecipe.title); // Prefill with base recipe's title
                  setShowNameInput(true);
                }}
                style={{
                  width: "100%",
                  padding: "16px 20px",
                  background: "rgba(35,60,0,0.06)",
                  color: "#233C00",
                  border: "1px solid rgba(35,60,0,0.12)",
                  borderRadius: 14,
                  fontFamily: "Inter, sans-serif",
                  fontSize: 15,
                  fontWeight: 500,
                  textTransform: "uppercase",
                  letterSpacing: "0.05em",
                  cursor: "pointer",
                }}
              >
                Save as new
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Overwrite confirmation modal — shown after tapping Update, before any write
          happens. Reuses the same centered-card pattern as the recipe-delete and
          Build-refresh confirm modals. Names the recipe being destroyed (sourceTitle)
          explicitly so the user can't mistake this for a routine save. Cancel writes
          nothing and returns to the update-vs-save-as-new sheet. */}
      {showOverwriteConfirm && currentRecipe && currentRecipe.sourceId && (() => {
        const destroyedTitle = currentRecipe.sourceTitle ?? currentRecipe.title;
        const sameName = destroyedTitle.trim().toLowerCase() === currentRecipe.title.trim().toLowerCase();
        const headline = sameName
          ? `Overwrite ${destroyedTitle}?`
          : `Replace ${destroyedTitle} with ${currentRecipe.title}?`;
        const body = sameName
          ? `Your saved ${destroyedTitle} will be permanently replaced with this version. This can't be undone.`
          : `${destroyedTitle} will be permanently overwritten. This can't be undone.`;

        return (
          <div
            onClick={() => {
              setShowOverwriteConfirm(false);
              setShowUpdateChoice(true);
            }}
            style={{
              position: "absolute",
              inset: 0,
              background: "rgba(35,60,0,0.25)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              zIndex: 90,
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
                {headline}
              </div>
              <div style={{
                fontFamily: "'Inter', sans-serif",
                fontSize: 13,
                color: "#233C00",
                textAlign: "center",
                marginBottom: 12,
              }}>
                {body}
              </div>
              <button
                onClick={() => {
                  setShowOverwriteConfirm(false);
                  setShowUpdateChoice(true);
                }}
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
                  setShowOverwriteConfirm(false);
                  await onUpdateRecipe();
                }}
                style={{
                  width: "100%",
                  padding: "12px",
                  borderRadius: 10,
                  background: "#FEE7C0",
                  border: "none",
                  color: "#233C00",
                  fontFamily: "'Inter', sans-serif",
                  fontSize: 13,
                  fontWeight: 700,
                  textTransform: "uppercase",
                  letterSpacing: "0.04em",
                  cursor: "pointer",
                }}
              >
                Overwrite
              </button>
            </div>
          </div>
        );
      })()}

      {/* Name input sheet for save-as-new */}
      {showNameInput && currentRecipe && (
        <div
          onClick={() => setShowNameInput(false)}
          style={{
            position: "absolute",
            inset: 0,
            background: "rgba(35, 60, 0, 0.08)",
            zIndex: 80,
            display: "flex",
            alignItems: "flex-end",
            justifyContent: "center",
            animation: "tipsy-fade 0.22s ease",
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              background: "#FAF7F2",
              borderRadius: "24px 24px 0 0",
              padding: "16px 20px 24px",
              width: "100%",
              animation: "tipsy-slideup 0.32s cubic-bezier(0.32, 0.72, 0, 1)",
            }}
          >
            {/* Handle */}
            <div style={{ width: 36, height: 4, borderRadius: 2, background: "rgba(35,60,0,0.15)", margin: "0 auto 20px" }} />

            {/* Label */}
            <div style={{
              fontFamily: "Inter, sans-serif",
              fontSize: 10,
              fontWeight: 500,
              textTransform: "uppercase",
              letterSpacing: "0.1em",
              color: "rgba(35,60,0,0.35)",
              marginBottom: 10,
            }}>
              Recipe name
            </div>

            {/* Name input */}
            <input
              type="text"
              value={saveAsNewName}
              onChange={(e) => setSaveAsNewName(e.target.value)}
              autoFocus
              style={{
                width: "100%",
                padding: "14px 16px",
                background: "rgba(35,60,0,0.05)",
                border: "1px solid rgba(35,60,0,0.12)",
                borderRadius: 10,
                fontFamily: "Inter, sans-serif",
                fontSize: 16,
                color: "#233C00",
                outline: "none",
                marginBottom: 16,
              }}
            />

            {/* Continue button */}
            <button
              onClick={() => {
                if (!saveAsNewName.trim()) return;
                setShowNameInput(false);
                // Update the currentRecipe title with the new name, then open save flow
                setCurrentRecipe({
                  ...currentRecipe,
                  title: saveAsNewName.trim(),
                });
                setTrayOpen(true);
              }}
              disabled={!saveAsNewName.trim()}
              style={{
                width: "100%",
                padding: "16px 20px",
                background: saveAsNewName.trim() ? "#233C00" : "rgba(35,60,0,0.2)",
                color: "#FAF7F2",
                border: "none",
                borderRadius: 14,
                fontFamily: "Inter, sans-serif",
                fontSize: 15,
                fontWeight: 500,
                textTransform: "uppercase",
                letterSpacing: "0.05em",
                cursor: saveAsNewName.trim() ? "pointer" : "not-allowed",
              }}
            >
              Continue
            </button>
          </div>
        </div>
      )}

      {/* Bottom sheet: pick a category to save the AI recipe */}
      {trayOpen && (
        <SaveRecipeFlow
          onClose={() => {
            setTrayOpen(false);
            setNewCategorySelection(null);
          }}
          onPick={onPickCategory}
          onNew={onPickNewCategory}
          initialSelectedCategory={newCategorySelection}
        />
      )}

      {/* Refresh confirmation modal */}
      {showRefreshConfirm && (
        <div
          onClick={() => setShowRefreshConfirm(false)}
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
              Refresh this chat?
            </div>
            <div style={{
              fontFamily: "'Inter', sans-serif",
              fontSize: 13,
              color: "#233C00",
              textAlign: "center",
              marginBottom: 12,
            }}>
              This will clear the conversation and start fresh.
            </div>
            <button
              onClick={() => setShowRefreshConfirm(false)}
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
              onClick={() => {
                onClearConversation();
                setShowRefreshConfirm(false);
              }}
              style={{
                width: "100%",
                padding: "12px",
                borderRadius: 10,
                background: "#FEE7C0",
                border: "none",
                color: "#233C00",
                fontFamily: "'Inter', sans-serif",
                fontSize: 13,
                fontWeight: 700,
                textTransform: "uppercase",
                letterSpacing: "0.04em",
                cursor: "pointer",
              }}
            >
              Refresh
            </button>
          </div>
        </div>
      )}
    </div>
  );
}



