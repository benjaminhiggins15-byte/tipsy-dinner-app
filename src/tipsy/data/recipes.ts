// Data: Recipes — Recipe/SavedRecipe CRUD (load/save/update/delete, category
// listing), the legacy live-share pair (shareRecipe/getPublicRecipeByToken),
// and Recipe Photos / Cook Photos (upload/remove/signed-url). Recipe and
// getRecipesForCategory were left behind in data.ts by chunk 2 pending this
// extraction (they depend on CookEvent/getSavedRecipesForCategory, both now
// available). mapCookEventRow/headlineRatingFromEvents come from
// data/cooks.ts, which this file depends on one-way (cooks.ts never imports
// back from here).

import { supabase } from '../../lib/supabase';
import { compressImageFile, type CropRect } from '../image';
import { getCurrentUserId, type RecipeStep } from './shared';
import { generateGradientFromUUID } from './categories';
import { type CookEvent } from './types';
import { mapCookEventRow, headlineRatingFromEvents } from './cooks';

export type Recipe = {
  title: string;
  description: string;
  color: string;
  category: string;
  yield?: string;
  ingredients?: { name: string; qty: string }[];
  steps?: RecipeStep[];
  savedId?: number | string; // Can be UUID from Supabase or legacy number from localStorage
  categoryKey?: string;
  cookEvents?: CookEvent[];
  headlineRating?: number | null;
  photo_url?: string | null;
  photo_version?: number;
  created_at?: string;
  inspired_by_name?: string | null;
};

export async function getRecipesForCategory(key: string, label: string): Promise<Recipe[]> {
  return await getSavedRecipesForCategory(key, label);
}

// ==================== RECIPES ====================

export type SavedRecipe = {
  id: number | string; // Can be UUID from Supabase or legacy number from localStorage
  title: string;
  description: string;
  category: string; // category key
  ingredients: { name: string; qty: string }[];
  steps: RecipeStep[];
  createdAt: string;
  source?: 'ai' | 'manual';
  photo_url?: string | null;
  photo_version?: number;
};

// Load all saved recipes for current user
export async function loadSavedRecipes(): Promise<SavedRecipe[]> {
  const userId = await getCurrentUserId();
  if (!userId) {
    return [];
  }

  try {
    // Fetch recipes with ingredients in one query using join
    const { data: recipes, error } = await supabase
      .from('recipes')
      .select(`
        id,
        title,
        description,
        steps,
        created_at,
        source,
        photo_url,
        photo_version,
        ingredients (
          name,
          quantity,
          sort_order
        )
      `)
      .eq('user_id', userId)
      .order('created_at', { ascending: false });

    if (error) throw error;

    // Transform to SavedRecipe format
    return (recipes || []).map((recipe: any) => ({
      id: recipe.id,
      title: recipe.title,
      description: recipe.description,
      category: '',
      ingredients: (recipe.ingredients || [])
        .sort((a: any, b: any) => a.sort_order - b.sort_order)
        .map((ing: any) => ({
          name: ing.name,
          qty: ing.quantity,
        })),
      steps: recipe.steps || [],
      createdAt: recipe.created_at,
      source: recipe.source,
      photo_url: recipe.photo_url ?? null,
      photo_version: recipe.photo_version ?? 0,
    }));
  } catch (error) {
    console.error('Error loading recipes:', error);
    return [];
  }
}

// Save recipe to Supabase
export async function saveRecipe(r: SavedRecipe, source: 'ai' | 'manual' = 'manual', categoryId?: string): Promise<string> {
  const userId = await getCurrentUserId();
  if (!userId) {
    console.error('Cannot save recipe: no user session');
    throw new Error('No user session');
  }

  try {
    // Insert recipe (let Supabase generate the UUID)
    const { data: recipe, error: recipeError } = await supabase
      .from('recipes')
      .insert({
        user_id: userId,
        title: r.title,
        description: r.description,
        steps: r.steps,
        created_at: r.createdAt,
        source: source,
        photo_url: r.photo_url ?? null,
      })
      .select()
      .single();

    if (recipeError) throw recipeError;

    // Insert ingredients using the generated recipe UUID
    if (r.ingredients && r.ingredients.length > 0) {
      const ingredientsToInsert = r.ingredients.map((ing, index) => ({
        recipe_id: recipe.id,  // Use the UUID returned by Supabase
        user_id: userId,
        name: ing.name,
        quantity: ing.qty,
        sort_order: index,
      }));

      const { error: ingredientsError } = await supabase
        .from('ingredients')
        .insert(ingredientsToInsert);

      if (ingredientsError) throw ingredientsError;
    }

    // Insert category association if categoryId provided
    if (categoryId) {
      const { error: categoryError } = await supabase
        .from('recipe_categories')
        .insert({
          recipe_id: recipe.id,
          category_id: categoryId,
          user_id: userId,
        });

      if (categoryError) throw categoryError;
    }

    return recipe.id;
  } catch (error) {
    console.error('Error saving recipe:', error);
    throw error;
  }
}

// Update saved recipe
export async function updateSavedRecipe(
  id: number | string,
  patch: Partial<Pick<SavedRecipe, "title" | "description" | "ingredients" | "steps" | "photo_url" | "photo_version">>,
): Promise<SavedRecipe | null> {
  const userId = await getCurrentUserId();
  if (!userId) {
    console.error('Cannot update recipe: no user session');
    return null;
  }

  try {
    // Build update object (only fields that are provided)
    const updateData: any = {};
    if (patch.title !== undefined) updateData.title = patch.title;
    if (patch.description !== undefined) updateData.description = patch.description;
    if (patch.steps !== undefined) updateData.steps = patch.steps;
    if (patch.photo_url !== undefined) updateData.photo_url = patch.photo_url;
    if (patch.photo_version !== undefined) updateData.photo_version = patch.photo_version;

    // Update recipe
    if (Object.keys(updateData).length > 0) {
      const { data: updateResult, error: updateError } = await supabase
        .from('recipes')
        .update(updateData)
        .eq('id', id)
        .eq('user_id', userId);

      if (updateError) throw updateError;
    }

    // Update ingredients if provided (match saveRecipe's gate: truthy AND length > 0)
    if (patch.ingredients && patch.ingredients.length > 0) {
      // Fetch existing ingredients as backup (for best-effort restoration on failure)
      const { data: oldIngredients } = await supabase
        .from('ingredients')
        .select('name, quantity, sort_order')
        .eq('recipe_id', id)
        .order('sort_order');

      // Delete existing ingredients
      const { data: deleteData, error: deleteError } = await supabase
        .from('ingredients')
        .delete()
        .eq('recipe_id', id);

      if (deleteError) throw deleteError;

      // Insert new ingredients (with user_id to satisfy RLS policy)
      try {
        const ingredientsToInsert = patch.ingredients.map((ing, index) => ({
          recipe_id: id,
          user_id: userId, // FIX: Add user_id to satisfy RLS insert policy (matches saveRecipe pattern)
          name: ing.name,
          quantity: ing.qty,
          sort_order: index,
        }));

        const { data: insertData, error: insertError } = await supabase
          .from('ingredients')
          .insert(ingredientsToInsert);

        if (insertError) throw insertError;
      } catch (insertError) {
        // INSERT failed - attempt best-effort restoration of old ingredients
        if (oldIngredients && oldIngredients.length > 0) {
          try {
            const restoreData = oldIngredients.map(ing => ({
              recipe_id: id,
              user_id: userId,
              name: ing.name,
              quantity: ing.quantity,
              sort_order: ing.sort_order,
            }));
            await supabase.from('ingredients').insert(restoreData);
          } catch (restoreErr) {
            // Restoration failed; original error will be re-thrown below
          }
        }
        // Re-throw original error after restoration attempt
        throw insertError;
      }
    }

    // Fetch and return updated recipe
    const { data: recipe, error: fetchError } = await supabase
      .from('recipes')
      .select(`
        id,
        title,
        description,
        steps,
        created_at,
        source,
        photo_url,
        photo_version,
        ingredients (
          name,
          quantity,
          sort_order
        )
      `)
      .eq('id', id)
      .eq('user_id', userId)
      .single();

    if (fetchError) throw fetchError;

    return {
      id: recipe.id,
      title: recipe.title,
      description: recipe.description,
      category: '', // Categories stored in recipe_categories join table, not on recipes row (matches loadSavedRecipes pattern)
      ingredients: (recipe.ingredients || [])
        .sort((a: any, b: any) => a.sort_order - b.sort_order)
        .map((ing: any) => ({
          name: ing.name,
          qty: ing.quantity,
        })),
      steps: recipe.steps || [],
      createdAt: recipe.created_at,
      source: recipe.source,
      photo_url: recipe.photo_url ?? null,
      photo_version: recipe.photo_version ?? 0,
    };
  } catch (error) {
    console.error('Error updating recipe:', error);
    return null;
  }
}

// Delete saved recipe (handles both number and UUID).
// Returns true only if a row was actually removed. A delete whose WHERE
// clause (id + user_id, further narrowed by RLS) matches zero rows is NOT
// a Postgres error - it's a normal empty response - so callers must check
// this return value rather than assume success just because nothing threw.
//
// Before the DB delete, sweeps every cook_events row for this recipe's own
// potential storage objects — each event's live cook photo
// (cook-photos-private, {userId}/cook-{eventId}.jpg) and, if that cook was
// ever posted, its post's frozen photo (recipe-photos, {userId}/post-{postId}.jpg).
// cook_events and cook_posts both cascade away in the DB once the recipe row
// is deleted (ON DELETE CASCADE, both tables), but Postgres cascades never
// touch object storage — left unswept, this would leave a private cook photo
// orphaned forever, or worse, a now-ownerless but still world-readable object
// in the PUBLIC recipe-photos bucket. ABORTS (throws, returns false) before
// the recipe delete if any removal fails — same "change nothing you can't
// still call unchanged" bias as uploadRecipePhoto/removeRecipePhoto above,
// NOT the soft-fail pattern used for the received-recipe photo copy (that
// one leaves a complete, merely photoless recipe behind on failure; a failed
// sweep here would leave exactly the public-bucket orphan this feature's
// privacy design exists to prevent).
// Does NOT fix the separate, pre-existing gap that a recipe's own hero photo
// ({userId}/{recipeId}.jpg in recipe-photos) is never swept on delete
// (flagged in CLAUDE.md Standing Cleanup) — out of scope here; this only
// covers the new cook-photo/cook-post paths.
export async function deleteSavedRecipe(id: number | string): Promise<boolean> {
  const userId = await getCurrentUserId();
  if (!userId) {
    console.error('Cannot delete recipe: no user session');
    return false;
  }

  try {
    const { data: events, error: eventsFetchError } = await supabase
      .from('cook_events')
      .select('id, photo_url')
      .eq('recipe_id', id)
      .eq('user_id', userId);

    if (eventsFetchError) throw eventsFetchError;

    const eventIds = (events ?? []).map((e) => e.id);
    const cookPhotoPaths = (events ?? [])
      .filter((e) => e.photo_url)
      .map((e) => `${userId}/cook-${e.id}.jpg`);

    let postPhotoPaths: string[] = [];
    if (eventIds.length > 0) {
      const { data: posts, error: postsFetchError } = await supabase
        .from('cook_posts')
        .select('id, photo_url')
        .in('cook_event_id', eventIds)
        .eq('user_id', userId);

      if (postsFetchError) throw postsFetchError;

      postPhotoPaths = (posts ?? [])
        .filter((p) => p.photo_url)
        .map((p) => `${userId}/post-${p.id}.jpg`);
    }

    if (cookPhotoPaths.length > 0) {
      const { error: removeCookPhotosError } = await supabase.storage
        .from('cook-photos-private')
        .remove(cookPhotoPaths);
      if (removeCookPhotosError) {
        throw new Error(`Couldn't remove cook photos: ${removeCookPhotosError.message}`);
      }
    }

    if (postPhotoPaths.length > 0) {
      const { error: removePostPhotosError } = await supabase.storage
        .from('recipe-photos')
        .remove(postPhotoPaths);
      if (removePostPhotosError) {
        throw new Error(`Couldn't remove post photos: ${removePostPhotosError.message}`);
      }
    }

    const { data, error } = await supabase
      .from('recipes')
      .delete()
      .eq('id', id)
      .eq('user_id', userId)
      .select('id');

    if (error) throw error;

    if (!data || data.length === 0) {
      console.error('Delete recipe matched 0 rows (id/user_id mismatch or already deleted):', id);
      return false;
    }

    return true;
  } catch (error) {
    console.error('Error deleting recipe:', error);
    return false;
  }
}

// Get recipes for a specific category
export async function getSavedRecipesForCategory(categoryId: string, label: string): Promise<Recipe[]> {
  const userId = await getCurrentUserId();
  if (!userId) {
    return [];
  }

  try {
    // Query recipe_categories with JOIN to recipes and ingredients
    const { data: recipeCategories, error } = await supabase
      .from('recipe_categories')
      .select(`
        recipes!inner (
          id,
          title,
          description,
          steps,
          created_at,
          source,
          photo_url,
          photo_version,
          inspired_by_name,
          ingredients (
            name,
            quantity,
            sort_order
          ),
          cook_events (
            id,
            recipe_id,
            cooked_on,
            score,
            note,
            created_at,
            photo_url,
            photo_version,
            cook_posts (
              id,
              is_posted
            )
          )
        )
      `)
      .eq('category_id', categoryId)
      .eq('user_id', userId)
      .eq('recipes.in_library', true)
      .order('cooked_on', { ascending: false, foreignTable: 'recipes.cook_events' });

    if (error) throw error;

    // Transform to Recipe format
    return (recipeCategories || []).map((rc: any) => {
      const recipe = rc.recipes;
      const cookEvents = (recipe.cook_events || []).map(mapCookEventRow);
      return {
        title: recipe.title,
        description: recipe.description,
        color: generateGradientFromUUID(categoryId),
        category: label?.toLowerCase() ?? "",
        ingredients: (recipe.ingredients || [])
          .sort((a: any, b: any) => a.sort_order - b.sort_order)
          .map((ing: any) => ({
            name: ing.name,
            qty: ing.quantity,
          })),
        steps: recipe.steps || [],
        savedId: recipe.id,
        categoryKey: categoryId,
        cookEvents,
        headlineRating: headlineRatingFromEvents(cookEvents),
        photo_url: recipe.photo_url ?? null,
        photo_version: recipe.photo_version ?? 0,
        created_at: recipe.created_at,
        inspired_by_name: recipe.inspired_by_name ?? null,
      };
    });
  } catch (error) {
    console.error('Error loading recipes for category:', error);
    return [];
  }
}

// Unfiltered sibling of getSavedRecipesForCategory — same shape, no category_id
// filter. A recipe can belong to multiple categories (recipe_categories is a
// join table), so recipe_categories rows are de-duped by recipe id; the first
// row encountered wins for that recipe's displayed category/categoryKey.
export async function getSavedRecipesAll(): Promise<Recipe[]> {
  const userId = await getCurrentUserId();
  if (!userId) {
    return [];
  }

  try {
    const { data: recipeCategories, error } = await supabase
      .from('recipe_categories')
      .select(`
        category_id,
        categories (
          name
        ),
        recipes!inner (
          id,
          title,
          description,
          steps,
          created_at,
          source,
          photo_url,
          photo_version,
          inspired_by_name,
          ingredients (
            name,
            quantity,
            sort_order
          ),
          cook_events (
            id,
            recipe_id,
            cooked_on,
            score,
            note,
            created_at,
            photo_url,
            photo_version,
            cook_posts (
              id,
              is_posted
            )
          )
        )
      `)
      .eq('user_id', userId)
      .eq('recipes.in_library', true)
      .order('cooked_on', { ascending: false, foreignTable: 'recipes.cook_events' });

    if (error) throw error;

    const byRecipeId = new Map<string, Recipe>();
    for (const rc of recipeCategories || []) {
      const recipe = (rc as any).recipes;
      if (byRecipeId.has(recipe.id)) continue;
      const categoryId = (rc as any).category_id;
      const categoryName = (rc as any).categories?.name ?? "";
      const cookEvents = (recipe.cook_events || []).map(mapCookEventRow);
      byRecipeId.set(recipe.id, {
        title: recipe.title,
        description: recipe.description,
        color: generateGradientFromUUID(categoryId),
        category: categoryName.toLowerCase(),
        ingredients: (recipe.ingredients || [])
          .sort((a: any, b: any) => a.sort_order - b.sort_order)
          .map((ing: any) => ({
            name: ing.name,
            qty: ing.quantity,
          })),
        steps: recipe.steps || [],
        savedId: recipe.id,
        categoryKey: categoryId,
        cookEvents,
        headlineRating: headlineRatingFromEvents(cookEvents),
        photo_url: recipe.photo_url ?? null,
        photo_version: recipe.photo_version ?? 0,
        created_at: recipe.created_at,
        inspired_by_name: recipe.inspired_by_name ?? null,
      });
    }
    return Array.from(byRecipeId.values());
  } catch (error) {
    console.error('Error loading all recipes:', error);
    return [];
  }
}

// Get public recipe by share token (for anonymous viewing)
export async function getPublicRecipeByToken(
  token: string
): Promise<(SavedRecipe & { cookTime?: string; serves?: string }) | null> {
  try {
    const { data: recipe, error } = await supabase
      .from('recipes')
      .select(`
        id,
        title,
        description,
        steps,
        created_at,
        source,
        cook_time,
        serves,
        ingredients (
          name,
          quantity,
          sort_order
        )
      `)
      .eq('share_token', token)
      .eq('is_public', true)
      .maybeSingle();

    if (error) {
      console.error('Error loading public recipe:', error);
      return null;
    }

    if (!recipe) {
      return null;
    }

    return {
      id: recipe.id,
      title: recipe.title,
      description: recipe.description,
      category: '',
      ingredients: (recipe.ingredients || [])
        .sort((a: any, b: any) => a.sort_order - b.sort_order)
        .map((ing: any) => ({
          name: ing.name,
          qty: ing.quantity,
        })),
      steps: recipe.steps || [],
      createdAt: recipe.created_at,
      source: recipe.source,
      cookTime: recipe.cook_time,
      serves: recipe.serves,
    };
  } catch (error) {
    console.error('Error loading public recipe:', error);
    return null;
  }
}

// Share recipe by generating/reusing share token and returning public URL
export async function shareRecipe(recipeId: string): Promise<string | null> {
  const userId = await getCurrentUserId();
  if (!userId) {
    console.error('Cannot share recipe: no user session');
    return null;
  }

  try {
    // Check if recipe already has share_token
    const { data: existing, error: selectError } = await supabase
      .from('recipes')
      .select('share_token')
      .eq('id', recipeId)
      .eq('user_id', userId)
      .maybeSingle();

    if (selectError) {
      console.error('Error fetching recipe for share:', selectError);
      return null;
    }

    if (!existing) {
      // Recipe not found or not owned by this user
      return null;
    }

    let token: string;

    // If share_token exists, reuse it (stable links)
    if (existing.share_token) {
      token = existing.share_token;
    } else {
      // Generate new token and update recipe
      token = crypto.randomUUID();

      const { error: updateError } = await supabase
        .from('recipes')
        .update({
          is_public: true,
          share_token: token,
        })
        .eq('id', recipeId)
        .eq('user_id', userId);

      if (updateError) throw updateError;
    }

    // Build and return full shareable URL
    return `${window.location.origin}/r/${token}`;
  } catch (error) {
    console.error('Error sharing recipe:', error);
    return null;
  }
}

// ==================== RECIPE PHOTOS ====================
// Uploads a hero photo for a saved recipe: compresses client-side (image.ts),
// uploads to the recipe-photos Storage bucket under a stable per-recipe path
// (owner-keyed, so a later "replace" overwrites in place rather than
// accumulating orphaned objects), then writes the resulting public URL to
// the recipe's photo_url column via updateSavedRecipe. Throws on any
// failure — compressImageFile's UnsupportedImageError propagates as-is;
// upload/DB failures are wrapped with a clear message. Does not touch the
// frozen share snapshot or the legacy live-share path (separate, later build).
//
// Because the storage path is stable and the upload uses upsert, a replaced
// photo's public URL string is byte-for-byte identical to the old one — so
// browsers cache-serve the stale image forever unless something in the URL
// changes. photo_version exists purely to bust that cache: it's read fresh
// from the DB (never from component state, which could be stale) immediately
// before the write, so the bump is always relative to committed truth.
export async function uploadRecipePhoto(
  recipeId: string | number,
  file: File,
  cropRect?: CropRect
): Promise<{ url: string; version: number }> {
  const userId = await getCurrentUserId();
  if (!userId) {
    throw new Error('No user session');
  }

  const compressed = await compressImageFile(file, cropRect);

  const path = `${userId}/${recipeId}.jpg`;

  const { error: uploadError } = await supabase.storage
    .from('recipe-photos')
    .upload(path, compressed, { contentType: 'image/jpeg', upsert: true });

  if (uploadError) {
    throw new Error(`Couldn't upload photo: ${uploadError.message}`);
  }

  const { data: publicUrlData } = supabase.storage.from('recipe-photos').getPublicUrl(path);
  const publicUrl = publicUrlData.publicUrl;

  const { data: currentRow, error: versionFetchError } = await supabase
    .from('recipes')
    .select('photo_version')
    .eq('id', recipeId)
    .eq('user_id', userId)
    .single();

  if (versionFetchError) {
    throw new Error(`Couldn't upload photo: ${versionFetchError.message}`);
  }

  const nextVersion = (currentRow?.photo_version ?? 0) + 1;

  const updated = await updateSavedRecipe(recipeId, { photo_url: publicUrl, photo_version: nextVersion });
  if (!updated) {
    // Best-effort cleanup so a failed DB write doesn't leave an orphaned object;
    // secondary failure here is swallowed — the original error below still surfaces.
    try {
      await supabase.storage.from('recipe-photos').remove([path]);
    } catch {
      // ignore
    }
    throw new Error("Photo uploaded but couldn't be saved to the recipe. Please try again.");
  }

  return { url: publicUrl, version: updated.photo_version ?? nextVersion };
}

// Removes a recipe's hero photo: deletes the storage object first, then
// clears photo_url. Deleting first (rather than clearing the DB field first)
// means a failure at either step leaves photo_url untouched — either the
// delete never ran, or it ran but the DB write failed and the recipe still
// points at a now-missing file, which is the same "surface an error, change
// nothing you can still call unchanged" bias uploadRecipePhoto follows.
// Also bumps photo_version (fresh-read, same as uploadRecipePhoto) so a
// stale cached image can't resurface if a photo is later re-added.
export async function removeRecipePhoto(recipeId: string | number): Promise<number> {
  const userId = await getCurrentUserId();
  if (!userId) {
    throw new Error('No user session');
  }

  const path = `${userId}/${recipeId}.jpg`;

  const { error: removeError } = await supabase.storage.from('recipe-photos').remove([path]);
  if (removeError) {
    throw new Error(`Couldn't remove photo: ${removeError.message}`);
  }

  const { data: currentRow, error: versionFetchError } = await supabase
    .from('recipes')
    .select('photo_version')
    .eq('id', recipeId)
    .eq('user_id', userId)
    .single();

  if (versionFetchError) {
    throw new Error(`Couldn't remove photo: ${versionFetchError.message}`);
  }

  const nextVersion = (currentRow?.photo_version ?? 0) + 1;

  const updated = await updateSavedRecipe(recipeId, { photo_url: null, photo_version: nextVersion });
  if (!updated) {
    throw new Error("Photo was removed but couldn't be cleared from the recipe. Please try again.");
  }

  return updated.photo_version ?? nextVersion;
}

// ==================== COOK PHOTOS (live, private — see "post a cook") ====================
// Mirrors uploadRecipePhoto/removeRecipePhoto's compress/upsert/version-bump
// pattern exactly, with two deliberate differences: the destination is the
// PRIVATE cook-photos-private bucket at {userId}/cook-{eventId}.jpg, and the
// stored cook_events.photo_url value is a bare storage PATH, never a public
// URL — this bucket has public=false, so getPublicUrl() would silently
// return a URL that 403s. Display must always go through
// getCookPhotoSignedUrl() (or an authenticated .download()), just-in-time.

// `input` accepts either a raw File (compressed here, same as
// uploadRecipePhoto) or an already-compressed Blob — the latter lets a
// brand-new cook's photo be cropped/compressed once at pick-time (before a
// cook_event id even exists) and uploaded as-is here once the event is saved,
// instead of re-compressing a second time.
export async function uploadCookPhoto(
  eventId: string,
  input: File | Blob,
  cropRect?: CropRect
): Promise<{ path: string; version: number }> {
  const userId = await getCurrentUserId();
  if (!userId) {
    throw new Error('No user session');
  }

  const compressed = input instanceof File ? await compressImageFile(input, cropRect) : input;

  const path = `${userId}/cook-${eventId}.jpg`;

  const { error: uploadError } = await supabase.storage
    .from('cook-photos-private')
    .upload(path, compressed, { contentType: 'image/jpeg', upsert: true });

  if (uploadError) {
    throw new Error(`Couldn't upload photo: ${uploadError.message}`);
  }

  const { data: currentRow, error: versionFetchError } = await supabase
    .from('cook_events')
    .select('photo_version')
    .eq('id', eventId)
    .eq('user_id', userId)
    .single();

  if (versionFetchError) {
    throw new Error(`Couldn't upload photo: ${versionFetchError.message}`);
  }

  const nextVersion = (currentRow?.photo_version ?? 0) + 1;

  const { error: updateError } = await supabase
    .from('cook_events')
    .update({ photo_url: path, photo_version: nextVersion })
    .eq('id', eventId)
    .eq('user_id', userId);

  if (updateError) {
    // Best-effort cleanup so a failed DB write doesn't leave an orphaned object;
    // secondary failure here is swallowed — the original error below still surfaces.
    try {
      await supabase.storage.from('cook-photos-private').remove([path]);
    } catch {
      // ignore
    }
    throw new Error("Photo uploaded but couldn't be saved to the cook. Please try again.");
  }

  return { path, version: nextVersion };
}

// Same delete-storage-first-then-clear-the-field ordering as removeRecipePhoto,
// for the same reason: a failure at either step leaves photo_url untouched
// rather than pointing at a now-missing file.
export async function removeCookPhoto(eventId: string): Promise<number> {
  const userId = await getCurrentUserId();
  if (!userId) {
    throw new Error('No user session');
  }

  const path = `${userId}/cook-${eventId}.jpg`;

  const { error: removeError } = await supabase.storage.from('cook-photos-private').remove([path]);
  if (removeError) {
    throw new Error(`Couldn't remove photo: ${removeError.message}`);
  }

  const { data: currentRow, error: versionFetchError } = await supabase
    .from('cook_events')
    .select('photo_version')
    .eq('id', eventId)
    .eq('user_id', userId)
    .single();

  if (versionFetchError) {
    throw new Error(`Couldn't remove photo: ${versionFetchError.message}`);
  }

  const nextVersion = (currentRow?.photo_version ?? 0) + 1;

  const { error: updateError } = await supabase
    .from('cook_events')
    .update({ photo_url: null, photo_version: nextVersion })
    .eq('id', eventId)
    .eq('user_id', userId);

  if (updateError) {
    throw new Error("Photo was removed but couldn't be cleared from the cook. Please try again.");
  }

  return nextVersion;
}

// Short-lived signed URL for a private cook photo — the ONLY sanctioned way
// to display one (never getPublicUrl(), which 403s against this bucket
// anyway since public=false). 1 hour is generous for a single sheet view;
// never persisted, always fetched just-in-time.
export async function getCookPhotoSignedUrl(path: string): Promise<string | null> {
  try {
    const { data, error } = await supabase.storage
      .from('cook-photos-private')
      .createSignedUrl(path, 60 * 60);
    if (error) throw error;
    return data?.signedUrl ?? null;
  } catch (error) {
    console.error('Error creating signed URL for cook photo:', error);
    return null;
  }
}
