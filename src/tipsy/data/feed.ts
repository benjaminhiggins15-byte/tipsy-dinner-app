// Data: Cooking Feed (read path: get_cook_feed/get_cook_post security-definer
// RPC wrappers) and Save From Cooking Feed (saveFeedRecipe/saveGroupingFromPost/
// getSavedGroupingIdForPost). GroupingSnapshot comes from data/types.ts
// (type-only). saveFeedRecipe depends one-way on updateSavedRecipe from
// data/recipes.ts; this file is never imported back from recipes.ts.

import { supabase } from '../../lib/supabase';
import { getCurrentUserId } from './shared';
import { updateSavedRecipe } from './recipes';
import { type GroupingSnapshot } from './types';

// ==================== COOKING FEED (read path) ====================
// Card shape returned by get_cook_feed (security-definer, authenticated-only
// — see supabase/migrations/20261025000003_get_cook_feed_and_get_cook_post.sql
// / 20261025000004_cook_posts_add_photo_source.sql). As of
// 20261025000005_cook_posts_photo_url_bare_path.sql, the DB column
// cook_posts.photo_url holds a BARE storage path ({user_id}/post-{id}.jpg,
// recipe-photos bucket) — matching cook_events.photo_url's existing
// convention — not a full public URL. getCookFeed/getCookPost below resolve
// it to a public URL via getPublicUrl() before returning, so this exported
// type (and every caller, e.g. CookFeed.tsx) still sees a ready-to-render URL
// exactly as before; nothing downstream of these two functions changes.
// grouping_title covers every kind: for kind='recipe' it's server-side
// coalesced from grouping_snapshot's own top-level title, falling back to
// parts[0].recipe.title only for snapshots written before the 2a title-parity
// fix (see post_groupings_v1_5_cutover.md section 2a). grouping_description
// is recipe-kind only — server-side extracted from parts[0].recipe.description
// — and null for dish/menu (founder decision, parity restore: the v1 feed
// card's description line was dropped by mistake in an earlier cutover draft).
export type CookFeedPost = {
  post_id: string;
  created_at: string;
  cooked_on: string;
  score: number | null;
  note: string | null;
  photo_url: string | null;
  photo_source: 'cook' | 'recipe' | null;
  grouping_kind: 'recipe' | 'dish' | 'menu';
  grouping_title: string;
  grouping_description: string | null;
  // dish/menu only (null for kind='recipe') — see feed_parts_preview.sql for
  // the exact preview rules (dish: first 3 parts incl. freeform; menu: first
  // 2 dish-or-recipe labels, freeform excluded) and remaining-count math.
  parts_preview: string[] | null;
  parts_remaining: number | null;
  poster_id: string;
  poster_display_name: string;
  poster_handle: string;
};

// Cursor is the (created_at, post_id) pair of the last row already held by
// the caller — keyset pagination, not OFFSET, matching get_cook_feed's own
// param shape. Passing both together (or neither) is required; see the
// migration's comment on why created_at alone isn't a safe cursor.
export type CookFeedCursor = {
  createdAt: string;
  postId: string;
};

export const COOK_FEED_PAGE_SIZE = 20;

// Full single-post shape returned by get_cook_post, for tap-through from a
// feed card into a read-only recipe view.
export type CookPostDetail = {
  post_id: string;
  created_at: string;
  cooked_on: string;
  score: number | null;
  note: string | null;
  photo_url: string | null;
  photo_source: 'cook' | 'recipe' | null;
  grouping_snapshot: GroupingSnapshot;
  poster_id: string;
  poster_display_name: string;
  poster_handle: string;
};

// Wraps the get_cook_feed security-definer RPC — same fail-quiet/null-on-error
// discipline as getSuggestedRecipeDetail/searchProfiles. Returns an empty
// array (not null) on failure so callers can treat "no more posts" and
// "fetch failed" distinctly if they choose, by also surfacing the thrown
// error via console.error; a null-returning sibling would collapse "empty
// page" and "error" into the same falsy shape for list-rendering callers.
export async function getCookFeed(cursor?: CookFeedCursor): Promise<CookFeedPost[]> {
  try {
    const { data, error } = await supabase.rpc('get_cook_feed', {
      p_limit: COOK_FEED_PAGE_SIZE,
      p_before_created_at: cursor?.createdAt ?? null,
      p_before_id: cursor?.postId ?? null,
    });
    if (error) throw error;
    // photo_url comes back as a bare storage path (see the comment above
    // CookFeedPost) — resolve it here so callers keep receiving a
    // ready-to-render URL.
    return (data ?? []).map((row: CookFeedPost) => ({
      ...row,
      photo_url: row.photo_url
        ? supabase.storage.from('recipe-photos').getPublicUrl(row.photo_url).data.publicUrl
        : null,
    }));
  } catch (error) {
    console.error('Error loading cook feed:', error);
    throw error;
  }
}

// Wraps the get_cook_post security-definer RPC.
export async function getCookPost(postId: string): Promise<CookPostDetail | null> {
  try {
    const { data, error } = await supabase.rpc('get_cook_post', { p_post_id: postId });
    if (error) throw error;
    const row = data?.[0] ?? null;
    if (!row) return null;
    // Same bare-path resolution as getCookFeed above.
    return {
      ...row,
      photo_url: row.photo_url
        ? supabase.storage.from('recipe-photos').getPublicUrl(row.photo_url).data.publicUrl
        : null,
    };
  } catch (error) {
    console.error('Error loading cook post:', error);
    return null;
  }
}

// ==================== SAVE FROM COOKING FEED ====================
export type SaveFeedRecipeResult = {
  recipeId: string;
  // The groupings row id this save produced/reused — exposed so callers can
  // feed it into the same getSavedGroupingIdForPost-backed cache DishMenuPostDetailScreen
  // uses, since save_grouping_from_post creates a groupings row for a
  // recipe-kind post too (this function just resolves recipeId out of it).
  groupingId: string;
  photoCopied: boolean;
  photoUrl?: string;
  photoVersion?: number;
};

// Connection-free save of a posted cook's recipe into the viewer's own
// library, with "inspired by [poster]" credit — mirrors saveSharedRecipe's
// shape (no recipe_sends/connection). The recipe insert, ingredient insert,
// category assignment, and inspired-by stamping all now happen server-side,
// atomically, inside save_grouping_from_post (security definer) — this
// function's own job shrinks to calling that RPC, then resolving the new
// recipe id (the RPC returns only the grouping id — see
// post_groupings_v1_5_cutover.md section 5) and copying the photo onto it.
// The RPC is idempotent (re-saving the same post returns the same grouping
// id rather than duplicating), matching saveFeedRecipe's own prior no-dedup
// behavior at the recipe layer.
//
// photoUrl is the ALREADY-RESOLVED public URL from CookPostDetail (as
// returned by getCookPost above) — not re-derived here. recipe-photos is a
// public bucket (see CLAUDE.md's "Public bucket ≠ SDK access permitted"
// note): a plain fetch() against that URL is the same read access anyone
// already has by holding the link (identical to what the feed's own <img>
// tag already does), so no service-role Edge Function is needed for this
// cross-user copy — only the destination write (into the saver's own
// {userId}/{recipeId}.jpg) needs the normal authenticated SDK call, same
// permission uploadRecipePhoto already uses for a same-user upload.
// Deliberately skips compressImageFile's decode/recompress step (unlike
// uploadRecipePhoto) — the source is already a finished JPEG; re-encoding it
// would only cost time and quality for no benefit, same reasoning as
// copy-received-recipe-photo's raw bucket-to-bucket copy.
//
// Photo copy is the ONLY allowed soft-fail here: the RPC call and the
// recipe-id lookup both throw on failure (nothing durable to leave half-done
// before the RPC commits), but a photo-copy failure leaves a complete,
// saved, merely photoless recipe — same convention as the prior version.
export async function saveFeedRecipe(
  postId: string,
  photoUrl: string | null,
  categoryId: string,
): Promise<SaveFeedRecipeResult> {
  const userId = await getCurrentUserId();
  if (!userId) {
    throw new Error('No user session');
  }

  const { data: groupingId, error: rpcError } = await supabase.rpc('save_grouping_from_post', {
    p_post_id: postId,
    p_category_id: categoryId,
  });
  if (rpcError) throw rpcError;

  // save_grouping_from_post returns only the grouping id, not the recipe
  // id(s) it inserted — look them up via grouping_parts. Recipe-kind (n=1)
  // scope only: exactly one row, ordered by position.
  const { data: parts, error: partsError } = await supabase
    .from('grouping_parts')
    .select('recipe_id')
    .eq('grouping_id', groupingId)
    .not('recipe_id', 'is', null)
    .order('position')
    .limit(1);
  if (partsError) throw partsError;

  const recipeId = parts?.[0]?.recipe_id;
  if (!recipeId) {
    throw new Error('save_grouping_from_post produced no recipe to copy a photo onto');
  }

  let photoCopied = false;
  let photoUrlOut: string | undefined;
  let photoVersionOut: number | undefined;

  if (photoUrl) {
    try {
      const response = await fetch(photoUrl);
      if (!response.ok) throw new Error(`Couldn't fetch post photo (status ${response.status})`);
      const blob = await response.blob();

      const destPath = `${userId}/${recipeId}.jpg`;
      const { error: uploadError } = await supabase.storage
        .from('recipe-photos')
        .upload(destPath, blob, { contentType: 'image/jpeg', upsert: true });
      if (uploadError) {
        // Uploads sometimes land server-side even when the client sees an
        // error (e.g. a 504) — check once before giving up, so a real file
        // isn't silently orphaned and the recipe isn't needlessly photoless.
        const destFile = `${recipeId}.jpg`;
        const { data: listing } = await supabase.storage.from('recipe-photos').list(userId, { search: destFile });
        const landedAnyway = listing?.some((f) => f.name === destFile) ?? false;
        if (!landedAnyway) throw uploadError;
      }

      const { data: publicUrlData } = supabase.storage.from('recipe-photos').getPublicUrl(destPath);

      const { data: currentRow, error: versionFetchError } = await supabase
        .from('recipes')
        .select('photo_version')
        .eq('id', recipeId)
        .eq('user_id', userId)
        .single();
      if (versionFetchError) throw versionFetchError;

      const nextVersion = (currentRow?.photo_version ?? 0) + 1;
      const updated = await updateSavedRecipe(recipeId, { photo_url: publicUrlData.publicUrl, photo_version: nextVersion });
      if (updated) {
        photoCopied = true;
        photoUrlOut = publicUrlData.publicUrl;
        photoVersionOut = updated.photo_version ?? nextVersion;
      }
    } catch (error) {
      console.error('Feed-recipe photo copy failed (recipe saved; photo pending):', error);
    }
  }

  return { recipeId, groupingId: groupingId as string, photoCopied, photoUrl: photoUrlOut, photoVersion: photoVersionOut };
}

// Dish/menu equivalent of saveFeedRecipe above — step 4c (SAVE TO sheet).
// Thinner than saveFeedRecipe: a dish/menu save can create several recipes
// (including one level of nested-dish recipes, per
// 20261104000001_menu_contains_dish.sql's save_grouping_from_post branch),
// so there's no single "the" new recipe to copy a post photo onto — this
// function returns only the new grouping id, matching the RPC's own return
// shape. No photo-copy step: unlike saveFeedRecipe (which preserves an
// existing recipe-kind behavior), there's no prior dish/menu save feature
// establishing a parity bar, and the RPC itself never sets photo_url on the
// recipes it creates.
// categoryId is omitted entirely for a dish/menu one-tap save (step 4e) --
// save_grouping_from_post ignores p_category_id for kind in ('dish','menu')
// and defaults it to null; a recipe-kind save (step 5's future "Add to my
// recipes") still passes one.
export async function saveGroupingFromPost(postId: string, categoryId?: string): Promise<string> {
  const { data: groupingId, error } = await supabase.rpc('save_grouping_from_post', {
    p_post_id: postId,
    p_category_id: categoryId ?? null,
  });
  if (error) throw error;
  return groupingId as string;
}

// Own-rows lookup against groupings.source_post_id (see save_grouping_from_post's
// idempotent re-save short-circuit — this is the client-side mirror of that
// same check, used to pre-show a SAVED state instead of waiting for a tap).
// Fail-quiet (null on error), same convention as getCookPost.
export async function getSavedGroupingIdForPost(postId: string): Promise<string | null> {
  const userId = await getCurrentUserId();
  if (!userId) return null;
  try {
    const { data, error } = await supabase
      .from('groupings')
      .select('id')
      .eq('user_id', userId)
      .eq('source_post_id', postId)
      .maybeSingle();
    if (error) throw error;
    return data?.id ?? null;
  } catch (error) {
    console.error('Error checking for an existing saved grouping:', error);
    return null;
  }
}
