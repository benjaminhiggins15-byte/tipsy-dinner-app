// Data: Account-to-Account Sharing — Sends (send-to-friend, receive/save).
// ProfileSearchResult/searchProfiles/getMyConnections and the recipe_sends
// send/receive/dismiss/retry functions. RecipeSendSnapshot is defined in
// data/types.ts (moved there in chunk 3) — imported, not redefined here.
// saveReceivedRecipe depends one-way on saveRecipe from data/recipes.ts;
// this file is never imported back from recipes.ts.

import { supabase } from '../../lib/supabase';
import { getCurrentUserId, normalizeStep, type RecipeStep } from './shared';
import { saveRecipe } from './recipes';
import { type RecipeSendSnapshot } from './types';

export type ProfileSearchResult = {
  id: string;
  display_name: string;
  handle: string;
};

// Wraps the search_profiles security-definer RPC — the only read path onto
// other users' profiles (profiles SELECT stays owner-only). Returns null on
// error so callers can distinguish "no matches" ([]) from "request failed".
export async function searchProfiles(query: string): Promise<ProfileSearchResult[] | null> {
  try {
    const { data, error } = await supabase.rpc('search_profiles', { query });
    if (error) throw error;
    return data ?? [];
  } catch (error) {
    console.error('Error searching profiles:', error);
    return null;
  }
}

// Wraps the get_my_connections security-definer RPC — same profiles-RLS
// rationale as searchProfiles above.
export async function getMyConnections(): Promise<ProfileSearchResult[] | null> {
  try {
    const { data, error } = await supabase.rpc('get_my_connections');
    if (error) throw error;
    return data ?? [];
  } catch (error) {
    console.error('Error loading connections:', error);
    return null;
  }
}

// Builds the snapshot and hands it, plus a fanned-out photo copy, to the
// send_recipe_to_friend security-definer function (see
// supabase/migrations/20260804000001_send_recipe_to_friend.sql), which does
// the actual recipe_sends/notifications writes atomically. This function
// owns only snapshot construction and the photo byte-copy — every guard
// (ownership, self-send, recipient validity) lives in the RPC.
export async function sendRecipeToFriends(
  recipeId: number | string,
  recipientIds: string[],
  note: string
): Promise<{ recipient_id: string; send_id: string }[] | null> {
  const userId = await getCurrentUserId();
  if (!userId) {
    console.error('Cannot send recipe: no user session');
    return null;
  }

  try {
    const { data: recipe, error } = await supabase
      .from('recipes')
      .select(`
        title,
        description,
        steps,
        cook_time,
        serves,
        photo_url,
        photo_version,
        ingredients (
          name,
          quantity,
          sort_order
        )
      `)
      .eq('id', recipeId)
      .eq('user_id', userId)
      .maybeSingle();

    if (error) throw error;
    if (!recipe) return null;

    // Minted once per call, before the photo copy, exactly as
    // shareRecipeSnapshot does — reused for every recipient in
    // p_recipient_ids, since one call can fan out to N recipients but the
    // photo only needs one byte-copy.
    const token = crypto.randomUUID();

    // Mirrors shareRecipeSnapshot's photo mechanic, but under a
    // send-{token} path — never share-{token}, which is reserved for the
    // public share flow — so the recipients' copy is immune to the owner
    // later editing/deleting the live photo or recipe.
    let photoUrl: string | null = null;
    if (recipe.photo_url) {
      const sourcePath = `${userId}/${recipeId}.jpg`;
      const { data: photoBlob, error: downloadError } = await supabase.storage
        .from('recipe-photos')
        .download(sourcePath);

      if (downloadError) throw downloadError;

      const sendPath = `${userId}/send-${token}.jpg`;
      const { error: sendUploadError } = await supabase.storage
        .from('recipe-photos')
        .upload(sendPath, photoBlob, { contentType: 'image/jpeg', upsert: true });

      if (sendUploadError) throw sendUploadError;

      const { data: sendPublicUrlData } = supabase.storage
        .from('recipe-photos')
        .getPublicUrl(sendPath);
      photoUrl = sendPublicUrlData.publicUrl;
    }

    const snapshot: RecipeSendSnapshot = {
      title: recipe.title,
      description: recipe.description,
      ingredients: (recipe.ingredients || [])
        .sort((a: any, b: any) => a.sort_order - b.sort_order)
        .map((ing: any) => ({ name: ing.name, quantity: ing.quantity, sort_order: ing.sort_order })),
      steps: (recipe.steps || []).map((step: RecipeStep) => normalizeStep(step)),
      cook_time: recipe.cook_time ?? null,
      serves: recipe.serves ?? null,
    };

    const { data: sendResults, error: rpcError } = await supabase.rpc('send_recipe_to_friend', {
      p_recipe_id: recipeId,
      p_snapshot: snapshot,
      p_note: note,
      p_photo_url: photoUrl,
      p_recipient_ids: recipientIds,
    });

    if (rpcError) throw rpcError;

    return sendResults;
  } catch (error) {
    console.error('Error sending recipe to friends:', error);
    return null;
  }
}

export type SaveReceivedRecipeResult = {
  recipeId: string;
  photoCopied: boolean; // false for both "no photo owed" and "copy failed" — check via findReceivedRecipesWithPhotoOwed if you need to distinguish
  photoUrl?: string; // only set when photoCopied is true — lets the caller paint the photo without a refetch
  photoVersion?: number;
};

// Thrown only for Step 1/2 failures (real failures). recipeId is set once
// Step 1 has succeeded, so a retry can pass it as `existingRecipeId` and skip
// straight to Step 2 instead of inserting a duplicate recipe.
export class ReceivedRecipeSaveError extends Error {
  recipeId?: string;
  constructor(message: string, recipeId?: string) {
    super(message);
    this.name = 'ReceivedRecipeSaveError';
    this.recipeId = recipeId;
  }
}

// Runs the three-actor sequence for a received recipe: reconstitute+save,
// finish (attribution/connection/status), then the best-effort photo copy.
// Never calls clearRecipeCache — that's the caller's job, same as every
// other save/update/delete function in this file.
export async function saveReceivedRecipe(
  sendId: string,
  snapshot: RecipeSendSnapshot,
  existingRecipeId?: string,
  categoryId?: string,
): Promise<SaveReceivedRecipeResult> {
  // Step 1 — RECONSTITUTE + saveRecipe. Skipped on retry (existingRecipeId
  // means a prior call already created the recipe; only Step 2 failed).
  let recipeId = existingRecipeId;
  if (!recipeId) {
    try {
      recipeId = await saveRecipe(
        {
          id: Date.now(), // unused by saveRecipe — matches the dummy-id convention at other call sites
          title: snapshot.title,
          description: snapshot.description,
          category: '',
          ingredients: snapshot.ingredients.map((ing) => ({ name: ing.name, qty: ing.quantity })),
          steps: snapshot.steps, // already normalized {title, instruction} from send time — no normalizeStep()
          createdAt: new Date().toISOString(),
        },
        'manual',
        categoryId,
      );
    } catch (error) {
      // Nothing durable was created; send stays 'pending'; safe to retry from scratch.
      throw new ReceivedRecipeSaveError(error instanceof Error ? error.message : 'failed to save recipe');
    }
  }

  // Step 2 — FINISH. Atomically stamps inspired_by, forms the connection,
  // sets saved_recipe_id, flips status to 'saved'.
  const { error: finishError } = await supabase.rpc('finish_received_recipe_save', {
    p_send_id: sendId,
    p_recipe_id: recipeId,
  });

  if (finishError) {
    // Worst partial state: a real, photoless, unattributed recipe now exists
    // and the send still shows 'pending'. recipeId travels with the error so
    // a retry can resume exactly here.
    throw new ReceivedRecipeSaveError(finishError.message, recipeId);
  }

  // Step 3 — PHOTO. Designed soft failure: never throws, never rolls back.
  // A no-photo send and a failed copy both leave a complete, saved recipe —
  // just with photo_url left null, retryable later via retryReceivedRecipePhoto.
  let photoCopied = false;
  let photoUrl: string | undefined;
  let photoVersion: number | undefined;
  try {
    const { data, error: photoError } = await supabase.functions.invoke('copy-received-recipe-photo', {
      body: { send_id: sendId, recipe_id: recipeId },
    });
    if (photoError) {
      console.error('Received-recipe photo copy failed (recipe saved; photo pending):', photoError);
    } else {
      photoCopied = data?.copied === true;
      if (photoCopied) {
        photoUrl = data?.photo_url;
        photoVersion = data?.photo_version;
      }
    }
  } catch (error) {
    console.error('Received-recipe photo copy failed (recipe saved; photo pending):', error);
  }

  return { recipeId, photoCopied, photoUrl, photoVersion };
}

// Quiet decline: the recipient's explicit "no thanks" for a pending send.
// Pure client-side status update — no server-side function — because RLS
// grants the recipient a status-only UPDATE on their own recipe_sends row,
// enforced by the enforce_recipe_sends_status_only_update trigger. Never
// notifies the sender; viewing a send commits nothing, dismiss is the only
// explicit action that does.
export async function dismissReceivedRecipe(sendId: string): Promise<boolean> {
  const { error } = await supabase
    .from('recipe_sends')
    .update({ status: 'dismissed' })
    .eq('id', sendId);
  if (error) {
    console.error('Error dismissing received recipe:', error);
    return false;
  }
  return true;
}

export type PendingReceivedRecipe = {
  sendId: string;
  title: string;
  description: string;
  ingredients: { name: string; quantity: string; sort_order: number }[];
  steps: { title: string; instruction: string }[];
  note: string | null;
  photoUrl: string | null;
  senderId: string;
  senderName: string;
  createdAt: string;
};

// Read-only feed for the Home tab and the received-recipe view. recipe_sends.recipe
// is the frozen snapshot jsonb (see RecipeSendSnapshot); title/description/
// ingredients/steps all come from there, never from a live recipes row. Sender
// names are resolved via the scoped get_sender_names RPC (profiles stays
// owner-only SELECT otherwise).
export async function getPendingReceivedRecipes(): Promise<PendingReceivedRecipe[]> {
  const userId = await getCurrentUserId();
  if (!userId) return [];

  try {
    const { data, error } = await supabase
      .from('recipe_sends')
      .select('id, recipe, photo_url, note, sender_id, created_at')
      .eq('recipient_id', userId)
      .eq('status', 'pending')
      .order('created_at', { ascending: false });

    if (error) throw error;
    const rows = data || [];
    if (rows.length === 0) return [];

    const senderIds = Array.from(new Set(rows.map((r: any) => r.sender_id)));
    const { data: senders, error: senderError } = await supabase.rpc('get_sender_names', { ids: senderIds });
    if (senderError) throw senderError;

    const nameById = new Map<string, string>((senders || []).map((s: any) => [s.id, s.display_name]));

    return rows.map((r: any) => ({
      sendId: r.id,
      title: r.recipe?.title ?? '',
      description: r.recipe?.description ?? '',
      ingredients: r.recipe?.ingredients ?? [],
      steps: r.recipe?.steps ?? [],
      note: r.note ?? null,
      photoUrl: r.photo_url ?? null,
      senderId: r.sender_id,
      senderName: nameById.get(r.sender_id) ?? 'someone',
      createdAt: r.created_at,
    }));
  } catch (error) {
    console.error('Error loading pending received recipes:', error);
    return [];
  }
}

// Retry path for Step 3 only. Never re-runs saveRecipe or finish_received_recipe_save —
// finish rejects a non-pending send, and the Edge Function's copy+patch is idempotent,
// so calling just this step again is always safe.
export async function retryReceivedRecipePhoto(sendId: string, recipeId: string): Promise<boolean> {
  try {
    const { data, error } = await supabase.functions.invoke('copy-received-recipe-photo', {
      body: { send_id: sendId, recipe_id: recipeId },
    });
    if (error) {
      console.error('Error retrying received-recipe photo copy:', error);
      return false;
    }
    return data?.copied === true;
  } catch (error) {
    console.error('Error retrying received-recipe photo copy:', error);
    return false;
  }
}

// Finds saved recipes whose send legitimately had a photo but never got it
// copied (Step 3 soft-failed). A no-photo send owes nothing.
export type ReceivedRecipePhotoOwed = { sendId: string; recipeId: string };

export async function findReceivedRecipesWithPhotoOwed(): Promise<ReceivedRecipePhotoOwed[]> {
  const userId = await getCurrentUserId();
  if (!userId) return [];

  try {
    const { data, error } = await supabase
      .from('recipe_sends')
      .select('id, saved_recipe_id, recipes(photo_url)')
      .eq('recipient_id', userId)
      .eq('status', 'saved')
      .not('saved_recipe_id', 'is', null)
      .not('photo_url', 'is', null);

    if (error) throw error;

    return (data || [])
      .filter((row: any) => row.recipes && row.recipes.photo_url === null)
      .map((row: any) => ({ sendId: row.id, recipeId: row.saved_recipe_id }));
  } catch (error) {
    console.error('Error finding received recipes with photo owed:', error);
    return [];
  }
}
