// Data: Cook History (cook_events CRUD) and Post a Cook (the public cooking
// feed's write path — postCook/unpostCook). mapCookEventRow gained `export`
// (previously module-private) so data/recipes.ts can import it back; CookEvent
// moved out to data/types.ts (type-only, needed by both this file and
// data/recipes.ts).

import { supabase } from '../../lib/supabase';
import {
  getCurrentUserId,
  todayLocalDateString,
  normalizeStep,
  type RecipeStep,
} from './shared';
import { type CookEvent, type GroupingSnapshot } from './types';

// ==================== COOK HISTORY ====================

export function mapCookEventRow(row: any): CookEvent {
  // A cook_posts row surviving an unpost (is_posted=false) is NOT "posted" —
  // unpostCook flips a flag rather than deleting the row (post_groupings_v1_5
  // cutover), so presence alone no longer implies posted; is_posted is the
  // only reliable signal.
  const postRaw = row.cook_posts;
  const post = Array.isArray(postRaw) ? postRaw[0] : postRaw;
  const postId = post?.is_posted ? post.id : null;
  return {
    id: row.id,
    recipeId: row.recipe_id,
    cookedOn: row.cooked_on,
    score: row.score,
    note: row.note,
    createdAt: row.created_at,
    photoPath: row.photo_url ?? null,
    photoVersion: row.photo_version ?? 0,
    postId,
  };
}

// Derived, never stored: the score of the most-recent event that has a
// score, ignoring skipped (null-score) events. Ties broken by created_at.
export function headlineRatingFromEvents(events: CookEvent[]): number | null {
  let best: CookEvent | null = null;
  for (const e of events) {
    if (e.score == null) continue;
    if (!best || e.cookedOn > best.cookedOn || (e.cookedOn === best.cookedOn && e.createdAt > best.createdAt)) {
      best = e;
    }
  }
  return best ? best.score : null;
}

export async function loadCookEventsForRecipe(recipeId: string): Promise<CookEvent[]> {
  const userId = await getCurrentUserId();
  if (!userId) {
    return [];
  }

  try {
    const { data, error } = await supabase
      .from('cook_events')
      .select('id, recipe_id, cooked_on, score, note, created_at, photo_url, photo_version, cook_posts(id, is_posted)')
      .eq('user_id', userId)
      .eq('recipe_id', recipeId)
      .order('cooked_on', { ascending: false });

    if (error) throw error;

    return (data || []).map(mapCookEventRow);
  } catch (error) {
    console.error('Error loading cook events:', error);
    return [];
  }
}

export async function addCookEvent(
  recipeId: string,
  event: { cookedOn?: string; score?: number | null; note?: string | null } = {}
): Promise<CookEvent | null> {
  const userId = await getCurrentUserId();
  if (!userId) {
    console.error('Cannot add cook event: no user session');
    throw new Error('No user session');
  }

  try {
    const { data, error } = await supabase
      .from('cook_events')
      .insert({
        user_id: userId,
        recipe_id: recipeId,
        cooked_on: event.cookedOn ?? todayLocalDateString(),
        score: event.score ?? null,
        note: event.note ?? null,
      })
      .select('id, recipe_id, cooked_on, score, note, created_at')
      .single();

    if (error) throw error;

    return mapCookEventRow(data);
  } catch (error) {
    console.error('Error adding cook event:', error);
    throw error;
  }
}

export async function updateCookEvent(
  eventId: string,
  updates: { cookedOn?: string; score?: number | null; note?: string | null }
): Promise<void> {
  const userId = await getCurrentUserId();
  if (!userId) {
    console.error('Cannot update cook event: no user session');
    return;
  }

  const patch: Record<string, unknown> = {};
  if (updates.cookedOn !== undefined) patch.cooked_on = updates.cookedOn;
  if (updates.score !== undefined) patch.score = updates.score;
  if (updates.note !== undefined) patch.note = updates.note;

  try {
    const { error } = await supabase
      .from('cook_events')
      .update(patch)
      .eq('id', eventId)
      .eq('user_id', userId);

    if (error) throw error;
  } catch (error) {
    console.error('Error updating cook event:', error);
  }
}

// Deletes one cook event. Before the DB delete, sweeps this event's own
// potential storage objects — its live cook photo (cook-photos-private,
// {userId}/cook-{eventId}.jpg) and, if this cook was ever posted, that
// post's frozen photo (recipe-photos, {userId}/post-{postId}.jpg) — same
// reasoning as deleteSavedRecipe's sweep above (cook_posts.cook_event_id is
// ON DELETE CASCADE, but storage never cascades). ABORTS before the DB
// delete if any removal fails, same bias as deleteSavedRecipe's sweep — see
// its comment for why this is NOT the soft-fail pattern used elsewhere.
// Returns true only if a cook_events row was actually removed — same
// boolean contract as deleteSavedRecipe, fixing this function's place on
// the Standing Cleanup "six unchecked deletes" list.
export async function deleteCookEvent(eventId: string): Promise<boolean> {
  const userId = await getCurrentUserId();
  if (!userId) {
    console.error('Cannot delete cook event: no user session');
    return false;
  }

  try {
    const { data: eventRow, error: eventFetchError } = await supabase
      .from('cook_events')
      .select('id, photo_url')
      .eq('id', eventId)
      .eq('user_id', userId)
      .maybeSingle();

    if (eventFetchError) throw eventFetchError;

    if (!eventRow) {
      console.error('Delete cook event matched 0 rows (id/user_id mismatch or already deleted):', eventId);
      return false;
    }

    const { data: postRow, error: postFetchError } = await supabase
      .from('cook_posts')
      .select('id, photo_url')
      .eq('cook_event_id', eventId)
      .eq('user_id', userId)
      .maybeSingle();

    if (postFetchError) throw postFetchError;

    if (eventRow.photo_url) {
      const { error: removeCookPhotoError } = await supabase.storage
        .from('cook-photos-private')
        .remove([`${userId}/cook-${eventId}.jpg`]);
      if (removeCookPhotoError) {
        throw new Error(`Couldn't remove cook photo: ${removeCookPhotoError.message}`);
      }
    }

    if (postRow?.photo_url) {
      const { error: removePostPhotoError } = await supabase.storage
        .from('recipe-photos')
        .remove([`${userId}/post-${postRow.id}.jpg`]);
      if (removePostPhotoError) {
        throw new Error(`Couldn't remove post photo: ${removePostPhotoError.message}`);
      }
    }

    const { data, error } = await supabase
      .from('cook_events')
      .delete()
      .eq('id', eventId)
      .eq('user_id', userId)
      .select('id');

    if (error) throw error;

    if (!data || data.length === 0) {
      console.error('Delete cook event matched 0 rows on the delete itself (concurrent delete?):', eventId);
      return false;
    }

    return true;
  } catch (error) {
    console.error('Error deleting cook event:', error);
    return false;
  }
}

// ==================== POST A COOK (public cooking feed) ====================
// Posts a cook_event under its recipe-kind grouping (post_groupings_v1_5.sql
// — cutover step 1, recipe-kind/n=1 scope only; dish/menu composition has no
// UI yet). Sequencing is fixed and matters: find-or-create the grouping,
// mint/reuse the post id FIRST (the DB CHECK constraint pins
// cook_posts.photo_url to {user_id}/post-{id}.jpg), THEN copy the display
// photo (if any) into place, THEN write the row.
//
// Re-posting: unpostCook (below) flips is_posted to false rather than
// deleting the row, and cook_posts_cook_event_id_uidx is a plain (non-
// partial) UNIQUE on cook_event_id — so a row surviving from an earlier
// post/unpost cycle must be UPDATEd, never re-INSERTed, or this would throw
// a unique-violation on every re-post. Checked for up front via a lookup on
// cook_event_id; existingPost's id (not a fresh randomUUID) becomes the
// photo destination so the still-CHECK-constrained path stays correct.
// grouping_snapshot/cook_event_id/cooked_on/user_id are locked by
// cook_posts_column_lock on UPDATE — a re-post only flips the posting-
// lifecycle columns (is_posted/posted_at/photo_url/photo_source/score/note),
// never rebuilds the snapshot.
//
// Failure handling is deliberately NOT the abort-and-leave-nothing-touched
// pattern used by deleteCookEvent/deleteSavedRecipe's storage sweeps above.
// The cook event itself is saved by the caller BEFORE this function is ever
// called, and must survive regardless of what happens here: a fetch or write
// failure returns null without touching the cook event. Photo copy is the
// ONLY allowed soft-fail (matching saveFeedRecipe's convention below): its
// own try/catch means a download/upload failure never aborts the post — the
// post is still written, just photoless. If an upload errors, the destination
// is checked once for a file that landed anyway (uploads sometimes succeed
// server-side despite a client-visible error) before giving up, so a real
// file isn't orphaned. The only cleanup this function does is removing a
// photo it JUST copied, if the write that was supposed to reference it then
// failed — never anything for a photo-copy failure to roll back, since
// nothing durable existed yet at that point.
export async function postCook(cookEventId: string): Promise<{ postId: string; photoFailed: boolean } | null> {
  const userId = await getCurrentUserId();
  if (!userId) {
    console.error('Cannot post cook: no user session');
    return null;
  }

  let photoWasCopied = false;
  let destPath: string | null = null;

  try {
    const { data: eventRow, error: eventError } = await supabase
      .from('cook_events')
      .select('id, recipe_id, cooked_on, score, note, photo_url')
      .eq('id', cookEventId)
      .eq('user_id', userId)
      .maybeSingle();
    if (eventError) throw eventError;
    if (!eventRow) throw new Error('Cook event not found');

    const { data: recipe, error: recipeError } = await supabase
      .from('recipes')
      .select(`
        title,
        description,
        steps,
        cook_time,
        serves,
        photo_url,
        ingredients (
          name,
          quantity,
          sort_order
        )
      `)
      .eq('id', eventRow.recipe_id)
      .eq('user_id', userId)
      .maybeSingle();
    if (recipeError) throw recipeError;
    if (!recipe) throw new Error('Recipe not found');

    // cook_posts_cook_event_id_uidx is UNIQUE (not partial on is_posted) —
    // a prior post/unpost cycle leaves a row behind that a re-post must
    // reuse via UPDATE.
    const { data: existingPost, error: existingPostError } = await supabase
      .from('cook_posts')
      .select('id')
      .eq('cook_event_id', cookEventId)
      .eq('user_id', userId)
      .maybeSingle();
    if (existingPostError) throw existingPostError;

    const postId = existingPost?.id ?? crypto.randomUUID();
    destPath = `${userId}/post-${postId}.jpg`;

    // Find-or-create the user's recipe-kind grouping for this recipe. A
    // rare duplicate (concurrent posts racing this find) is accepted as
    // harmless per post_groupings_v1_5_cutover.md — not worth a transaction.
    let groupingId: string;
    const { data: existingParts, error: findPartsError } = await supabase
      .from('grouping_parts')
      .select('grouping_id, groupings!grouping_parts_grouping_id_fkey!inner(kind)')
      .eq('user_id', userId)
      .eq('recipe_id', eventRow.recipe_id)
      .eq('groupings.kind', 'recipe')
      .limit(1);
    if (findPartsError) throw findPartsError;

    if (existingParts && existingParts.length > 0) {
      groupingId = (existingParts[0] as any).grouping_id;
    } else {
      const { data: newGrouping, error: groupingInsertError } = await supabase
        .from('groupings')
        .insert({ user_id: userId, kind: 'recipe' })
        .select('id')
        .single();
      if (groupingInsertError) throw groupingInsertError;
      groupingId = newGrouping.id;

      // section stays null for recipe-kind parts (grouping_parts_before_write
      // enforces this); user_id is trigger-stamped from the parent grouping.
      const { error: partInsertError } = await supabase
        .from('grouping_parts')
        .insert({ grouping_id: groupingId, recipe_id: eventRow.recipe_id, section: null, position: 0 });
      if (partInsertError) throw partInsertError;
    }

    // Same reconstitution shape as send_recipe_to_friend's p_snapshot, now
    // nested one level under the grouping's single part.
    const snapshot: GroupingSnapshot = {
      kind: 'recipe',
      title: recipe.title,
      parts: [{
        section: null,
        position: 0,
        freeform_text: null,
        recipe: {
          title: recipe.title,
          description: recipe.description,
          ingredients: (recipe.ingredients || [])
            .sort((a: any, b: any) => a.sort_order - b.sort_order)
            .map((ing: any) => ({ name: ing.name, quantity: ing.quantity, sort_order: ing.sort_order })),
          steps: (recipe.steps || []).map((step: RecipeStep) => normalizeStep(step)),
          cook_time: recipe.cook_time ?? null,
          serves: recipe.serves ?? null,
        },
      }],
    };

    // Display photo priority: this cook's own photo, else the recipe's live
    // photo, else none. Always copied INTO recipe-photos (public) — this is
    // the one moment privacy is deliberately traded for publicness, matching
    // the user's explicit "post publicly" action.
    let sourceBucket: string | null = null;
    let sourcePath: string | null = null;
    if (eventRow.photo_url) {
      sourceBucket = 'cook-photos-private';
      sourcePath = `${userId}/cook-${cookEventId}.jpg`;
    } else if (recipe.photo_url) {
      sourceBucket = 'recipe-photos';
      sourcePath = `${userId}/${eventRow.recipe_id}.jpg`;
    }

    // Bare storage path only ({user_id}/post-{id}.jpg) — matches
    // cook_posts_photo_url_shape_chk's exact-match form as of
    // 20261025000005_cook_posts_photo_url_bare_path.sql. No public URL is
    // resolved or stored here; getCookFeed/getCookPost resolve it via
    // getPublicUrl() at read time instead, closing the open-host hole the old
    // suffix-only CHECK allowed (see that migration's header comment).
    let photoPath: string | null = null;
    // Mirrors sourceBucket 1:1 — 'cook' | 'recipe' | null (no photo). Keyed
    // off sourceBucket rather than re-deriving from eventRow/recipe so it
    // can never disagree with which bucket the copy actually came from.
    let photoSource: 'cook' | 'recipe' | null = null;
    // Photo copy is the ONLY allowed soft-fail (see header comment) — isolated
    // in its own try/catch so a download/upload failure never aborts the post
    // itself; the post is still written below, just photoless.
    if (sourceBucket && sourcePath) {
      try {
        const { data: photoBlob, error: downloadError } = await supabase.storage
          .from(sourceBucket)
          .download(sourcePath);
        if (downloadError) throw downloadError;

        const { error: uploadError } = await supabase.storage
          .from('recipe-photos')
          .upload(destPath, photoBlob, { contentType: 'image/jpeg', upsert: true });
        if (uploadError) {
          // Uploads sometimes land server-side even when the client sees an
          // error (e.g. a 504) — check once before giving up, so a real file
          // isn't silently orphaned and the post isn't needlessly photoless.
          const destFile = `post-${postId}.jpg`;
          const { data: listing } = await supabase.storage.from('recipe-photos').list(userId, { search: destFile });
          const landedAnyway = listing?.some((f) => f.name === destFile) ?? false;
          if (!landedAnyway) throw uploadError;
        }

        photoWasCopied = true;
        photoPath = destPath;
        photoSource = sourceBucket === 'cook-photos-private' ? 'cook' : 'recipe';
      } catch (photoError) {
        console.error('Cook-post photo copy failed (post will be saved photoless):', photoError);
      }
    }

    if (existingPost?.id) {
      const { error: updateError } = await supabase
        .from('cook_posts')
        .update({
          is_posted: true,
          posted_at: new Date().toISOString(),
          photo_url: photoPath,
          photo_source: photoSource,
          score: eventRow.score,
          note: eventRow.note,
        })
        .eq('id', existingPost.id)
        .eq('user_id', userId);
      if (updateError) throw updateError;
    } else {
      const { error: insertError } = await supabase.from('cook_posts').insert({
        id: postId,
        user_id: userId,
        grouping_id: groupingId,
        cook_event_id: cookEventId,
        grouping_snapshot: snapshot,
        photo_url: photoPath,
        photo_source: photoSource,
        is_posted: true,
        posted_at: new Date().toISOString(),
        score: eventRow.score,
        note: eventRow.note,
        cooked_on: eventRow.cooked_on,
      });
      if (insertError) throw insertError;
    }

    const photoFailed = !!(sourceBucket && sourcePath) && !photoWasCopied;
    return { postId, photoFailed };
  } catch (error) {
    console.error('Error posting cook (the cook event itself remains saved):', error);
    if (photoWasCopied && destPath) {
      try {
        await supabase.storage.from('recipe-photos').remove([destPath]);
      } catch {
        // Best-effort cleanup only — a dangling object here is a lesser
        // problem than masking the posting failure from the caller.
      }
    }
    return null;
  }
}

// Unposts (does NOT delete) a cook_posts row: removes the public photo
// FIRST, aborting (leaving is_posted untouched) if that removal fails — same
// bias as deleteCookEvent/deleteSavedRecipe's sweeps, for the same reason
// (an orphaned PUBLIC photo here is exactly the leak this feature's privacy
// design exists to avoid). Only then flips is_posted to false and clears
// photo_url/photo_source/posted_at — grouping_snapshot/cook_event_id/
// cooked_on/user_id are locked by cook_posts_column_lock regardless. The row
// itself survives (post_groupings_v1_5.sql's unique index on cook_event_id
// is not partial on is_posted) so postCook can find and re-post it later.
// Returns true only if a cook_posts row was actually updated.
export async function unpostCook(postId: string): Promise<boolean> {
  const userId = await getCurrentUserId();
  if (!userId) {
    console.error('Cannot remove post: no user session');
    return false;
  }

  try {
    const { data: postRow, error: fetchError } = await supabase
      .from('cook_posts')
      .select('id, photo_url')
      .eq('id', postId)
      .eq('user_id', userId)
      .maybeSingle();
    if (fetchError) throw fetchError;

    if (!postRow) {
      console.error('Remove post matched 0 rows (id/user_id mismatch or already removed):', postId);
      return false;
    }

    if (postRow.photo_url) {
      const { error: removeError } = await supabase.storage
        .from('recipe-photos')
        .remove([`${userId}/post-${postId}.jpg`]);
      if (removeError) {
        throw new Error(`Couldn't remove post photo: ${removeError.message}`);
      }
    }

    const { data, error } = await supabase
      .from('cook_posts')
      .update({ is_posted: false, photo_url: null, photo_source: null, posted_at: null })
      .eq('id', postId)
      .eq('user_id', userId)
      .select('id');
    if (error) throw error;

    if (!data || data.length === 0) {
      console.error('Remove post matched 0 rows on the update itself (concurrent delete?):', postId);
      return false;
    }

    return true;
  } catch (error) {
    console.error('Error removing post:', error);
    return false;
  }
}
