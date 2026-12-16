// Screen router: maps each Screen variant to its component. Adding a screen
// = add the variant to Screen in appTypes.ts + a case here. See
// claude/Nav_Rework_Session_Summary.md.

import { type Recipe, type SavedRecipe, type PendingReceivedRecipe, type SuggestedRecipeDetail, type DiscoveredRecipe, type CookPostDetail } from "./data";
import { type Screen, type TabId, type ProfileType, type BuildMessage, type ConversationMessage } from "./appTypes";
import { Categories } from "./Categories";
import { Recipes } from "./Recipes";
import { AllRecipes } from "./AllRecipes";
import { GroceryList } from "./GroceryList";
import { RecipeCard } from "./RecipeCard";
import { Cook } from "./Cook";
import AddYourOwn from "./AddYourOwn";
import NewCategory from "./NewCategory";
import Profile, { ProfileEdit, AccountPrivacy, DeleteAccountConfirm } from "./Profile";
import Home, { ReceivedPending, ReceivedRecipeView, SuggestionDetailView, DiscoveredDetailView } from "./Home";
import ChooseDishOrMenu from "./ChooseDishOrMenu";
import DishScreen from "./DishScreen";
import MenuScreen from "./MenuScreen";
import DishesMenusList from "./DishesMenusList";
import PlanDetail from "./PlanDetail";
import { CookFeedScreen, CookPostDetailScreen, DishMenuPostDetailScreen, type CookFeedState } from "./CookFeed";
import { type RecipeDraft } from "./aiPrompt";
import { Placeholder } from "./smallUi";

export function screenKey(s: Screen): string {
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

export function renderScreen(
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
