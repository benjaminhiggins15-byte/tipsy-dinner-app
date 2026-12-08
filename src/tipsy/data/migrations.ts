// Data: one-time migration of recipes from localStorage to Supabase. Left in
// data.ts by chunk 2 pending this extraction — it depends on SavedRecipe/
// saveRecipe, which now live in data/recipes.ts.

import { getCurrentUserId } from './shared';
import { saveRecipe, type SavedRecipe } from './recipes';

// One-time migration from localStorage to Supabase
export async function migrateRecipesFromLocalStorage(): Promise<boolean> {
  try {
    // Check if there's anything to migrate
    if (typeof window === "undefined") return false;

    const localRecipes = window.localStorage.getItem('tipsyDinnerRecipes');
    if (!localRecipes) return false;

    // Check if user is logged in
    const userId = await getCurrentUserId();
    if (!userId) return false;

    // Parse recipes
    const recipes: SavedRecipe[] = JSON.parse(localRecipes);
    if (!Array.isArray(recipes) || recipes.length === 0) {
      // Nothing to migrate, remove the key
      window.localStorage.removeItem('tipsyDinnerRecipes');
      return false;
    }

    console.log(`Migrating ${recipes.length} recipes from localStorage to Supabase...`);

    // Migrate each recipe
    let successCount = 0;
    for (const recipe of recipes) {
      try {
        await saveRecipe(recipe, 'manual'); // Assume existing recipes are manual
        successCount++;
      } catch (error) {
        console.error(`Failed to migrate recipe "${recipe.title}":`, error);
      }
    }

    console.log(`Successfully migrated ${successCount}/${recipes.length} recipes`);

    // Remove localStorage key after successful migration
    if (successCount > 0) {
      window.localStorage.removeItem('tipsyDinnerRecipes');
      return true;
    }

    return false;
  } catch (error) {
    console.error('Error during recipe migration:', error);
    return false;
  }
}
