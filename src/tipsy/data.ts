// Barrel: re-exports the data layer from ./data/*. Add new data code in the
// matching data/ module, not here.

export type { StructuredAllergies } from './allergyMap';
export {
  parseSSEStream,
  type RecipeStep,
  normalizeStep,
  withTimeout,
  getAccessToken,
} from './data/shared';
export { isValidHandleFormat, deriveHandleFromName } from './data/handles';
export { generateTasteProfile, generateOnboardingReflection } from './data/profile';
export {
  parseNoGosAnswer,
  splitConstraintItems,
  parseComposedConstraints,
  CONSTRAINTS_PARSE_TIMEOUT_MS,
  composeConstraintsAndAllergies,
  splitConstraintsForDisplay,
  buildConstraintsString,
  composeAllergyBoxEdit,
} from './data/constraints';
export {
  DRINK_PREFERENCE_PARSE_TIMEOUT_MS,
  parseDrinkPreference,
  type AlcoholOkConditionalWriter,
  saveDrinkPreference,
} from './data/drinks';
export {
  type SlicePickDetail,
  type ComputeSliceResult,
  computeMySlice,
  computeMySliceDeduped,
  type SuggestedRecipeDetail,
  getSuggestedRecipeDetail,
} from './data/slice';
export {
  categories,
  type CustomCategory,
  loadCustomCategories,
  saveCustomCategory,
  deleteCustomCategory,
  updateCustomCategory,
  findCustomCategory,
  getAllCategories,
} from './data/categories';
export {
  type Recipe,
  saveRecipe,
  updateSavedRecipe,
  getRecipesForCategory,
  type SavedRecipe,
  loadSavedRecipes,
  deleteSavedRecipe,
  getSavedRecipesForCategory,
  getSavedRecipesAll,
  getPublicRecipeByToken,
  shareRecipe,
  uploadRecipePhoto,
  removeRecipePhoto,
  uploadCookPhoto,
  removeCookPhoto,
  getCookPhotoSignedUrl,
} from './data/recipes';
export {
  type RecipeSendSnapshot,
  type GroupingPartSnapshot,
  type GroupingSnapshot,
  type CookEvent,
} from './data/types';
export {
  headlineRatingFromEvents,
  loadCookEventsForRecipe,
  addCookEvent,
  updateCookEvent,
  deleteCookEvent,
  postCook,
  unpostCook,
} from './data/cooks';
export { migrateRecipesFromLocalStorage } from './data/migrations';
export { backfillStepTitles } from './data/backfill';
export {
  PENDING_SHARE_TOKEN_KEY,
  type RecipeShareSnapshot,
  shareRecipeSnapshot,
  getRecipeSnapshotByToken,
  recordSharedRecipeDiscovery,
  dismissSharedRecipeDiscovery,
  type DiscoveredRecipe,
  getPendingDiscoveredRecipes,
  type SaveSharedRecipeResult,
  saveSharedRecipe,
} from './data/sharing';
export {
  type ProfileSearchResult,
  searchProfiles,
  getMyConnections,
  sendRecipeToFriends,
  type SaveReceivedRecipeResult,
  ReceivedRecipeSaveError,
  saveReceivedRecipe,
  dismissReceivedRecipe,
  type PendingReceivedRecipe,
  getPendingReceivedRecipes,
  retryReceivedRecipePhoto,
  type ReceivedRecipePhotoOwed,
  findReceivedRecipesWithPhotoOwed,
} from './data/sends';
export {
  type EnrichmentStatus,
  type GroceryItem,
  type GroceryRow,
  type GroceryGroup,
  type GroceryAisleSection,
  GROCERY_AISLE_ORDER,
  GROCERY_AISLE_LABELS,
  GROCERY_ENRICHMENT_HOLD_MS,
  groupGroceryItems,
  loadGroceryItems,
  addGroceryItems,
  addManualGroceryItem,
  toggleGroceryItemChecked,
  clearGroceryItems,
  enrichGroceryItems,
} from './data/grocery';
export {
  shareGroceryList,
  getPublicGroceryListByToken,
} from './data/grocery-sharing';
export {
  type CookFeedPost,
  type CookFeedCursor,
  COOK_FEED_PAGE_SIZE,
  type CookPostDetail,
  getCookFeed,
  getCookPost,
  type SaveFeedRecipeResult,
  saveFeedRecipe,
  saveGroupingFromPost,
  getSavedGroupingIdForPost,
} from './data/feed';
export {
  type MenuSection,
  type GroupingKind,
  type GroupingPartInput,
  createGrouping,
  updateGrouping,
  deleteGrouping,
  type MenuUsage,
  getMenusUsingDish,
  type PlanSummary,
  listMyPlans,
  type PlanPart,
  type PlanCook,
  type PlanDetail,
  getPlan,
  addRecipeToLibrary,
  type RecipePreview,
  getRecipePreview,
  getRecipeForLibraryNav,
  type LogGroupingCookInput,
  type LogGroupingCookResult,
  logGroupingCook,
} from './data/groupings';
