import { supabase } from '../lib/supabase';
import { type StructuredAllergies } from './allergyMap';
import { isAccountDeletionInFlight } from '../lib/events';
import {
  parseSSEStream,
  type RecipeStep,
  normalizeStep,
  localDateString,
  getCurrentUserId,
  getAccessToken,
  todayLocalDateString,
} from './data/shared';
import { generateGradientFromUUID } from './data/categories';
import { type Recipe, saveRecipe, updateSavedRecipe } from './data/recipes';
import { mapCookEventRow, headlineRatingFromEvents } from './data/cooks';
import {
  type RecipeSendSnapshot,
  type GroupingPartSnapshot,
  type GroupingSnapshot,
} from './data/types';

export type { StructuredAllergies };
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
export type { Recipe };
export { saveRecipe, updateSavedRecipe };
export {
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
export type { RecipeSendSnapshot, GroupingPartSnapshot, GroupingSnapshot };
export {
  type CookEvent,
} from './data/types';
export { headlineRatingFromEvents };
export {
  loadCookEventsForRecipe,
  addCookEvent,
  updateCookEvent,
  deleteCookEvent,
  postCook,
  unpostCook,
} from './data/cooks';
export { migrateRecipesFromLocalStorage } from './data/migrations';
export { backfillStepTitles } from './data/backfill';

// ==================== RECIPE SHARING (frozen-copy snapshot) ====================
// New snapshot-based sharing path for individual recipes, modeled on
// shareGroceryList/getPublicGroceryListByToken above: sharing captures a
// point-in-time copy into recipe_shares rather than pointing at the live
// recipes row, so a later edit or delete of the recipe never affects an
// already-minted link. Deliberately separate from the legacy
// shareRecipe/getPublicRecipeByToken pair above, which is left untouched
// pending a routing decision — see BUILD 2 report.

// localStorage key for the pending-share-token hold: a logged-out visitor who
// taps "Sign up to save"/"Sign in" from the in-app share view writes the
// token here before entering AuthFlow, since it must survive a full OAuth
// redirect round-trip (URL params and in-memory state don't). Last write
// wins — a single key, no queue. Shared constant so the write site (App.tsx)
// and a later chunk's post-auth read site never drift on the literal string.
export const PENDING_SHARE_TOKEN_KEY = "tipsyDinnerPendingShareToken";

export type RecipeShareSnapshot = {
  title: string;
  description: string;
  ingredients: { name: string; qty: string }[];
  steps: { title: string; instruction: string }[];
  cookTime: string | null;
  serves: string | null;
  photoUrl: string | null;
  // Sharer's display name at share time, captured so the public page and a
  // later save-into-library flow can credit "inspired by X" without a
  // trusted lookup. Optional and omitted (not null) when unavailable, so
  // older snapshots minted before this field existed simply lack the key —
  // never backfilled. Never lets a lookup failure fail the share itself.
  sharerName?: string;
  // Explicit "Show my name" choice, frozen at share time. Absent on
  // snapshots minted before this toggle existed (legacy) —
  // finish_shared_recipe_save treats a missing key as true. false means
  // sharerName is deliberately omitted below too, not just unused: no
  // fallback may ever resurrect a name for a sharer who opted out.
  showSharer?: boolean;
};

export async function shareRecipeSnapshot(recipeId: number | string, showSharer: boolean = true): Promise<string | null> {
  const userId = await getCurrentUserId();
  if (!userId) {
    console.error('Cannot share recipe: no user session');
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

    // Fresh token every share — deliberately does not reuse an existing
    // token the way the legacy shareRecipe does. A snapshot is a
    // point-in-time capture, so sharing again later must mint a new one
    // rather than resurface an old frozen copy (matches shareGroceryList).
    // Minted before the photo copy below because the copy's destination
    // path is keyed by this token.
    const token = crypto.randomUUID();

    // Best-effort: read the sharer's own display name to freeze into the
    // snapshot. Owner-scoped read (profiles RLS is owner-only SELECT, and
    // userId here is the caller's own id), so this never needs a trusted
    // RPC. Any failure is swallowed — a share must never fail over this.
    // Skipped entirely when showSharer is false: no point reading a name
    // that's about to be omitted anyway.
    let sharerName: string | undefined;
    if (showSharer) {
      try {
        const { data: sharerProfile } = await supabase
          .from('profiles')
          .select('display_name')
          .eq('id', userId)
          .maybeSingle();
        if (sharerProfile?.display_name) {
          sharerName = sharerProfile.display_name;
        }
      } catch (profileError) {
        console.error('Could not read sharer display name (sharing without it):', profileError);
      }
    }

    // If the recipe has a photo, freeze an independent byte-copy under this
    // share's own token-keyed path — never a reference to the owner's
    // mutable {userId}/{recipeId}.jpg. This is what makes the shared photo
    // immune to the owner later deleting the recipe, removing the photo, or
    // replacing it: uploadRecipePhoto/removeRecipePhoto/deleteSavedRecipe
    // only ever touch the bare {recipeId}.jpg path, never share-{token}.jpg.
    // Nested under the user's own folder (not a top-level "shares/" prefix)
    // because the bucket's INSERT policy is owner-folder-scoped.
    let photoUrl: string | null = null;
    if (recipe.photo_url) {
      const sourcePath = `${userId}/${recipeId}.jpg`;
      const { data: photoBlob, error: downloadError } = await supabase.storage
        .from('recipe-photos')
        .download(sourcePath);

      if (downloadError) throw downloadError;

      const sharePath = `${userId}/share-${token}.jpg`;
      const { error: shareUploadError } = await supabase.storage
        .from('recipe-photos')
        .upload(sharePath, photoBlob, { contentType: 'image/jpeg', upsert: true });

      if (shareUploadError) throw shareUploadError;

      const { data: sharePublicUrlData } = supabase.storage
        .from('recipe-photos')
        .getPublicUrl(sharePath);
      photoUrl = sharePublicUrlData.publicUrl;
    }

    // Normalize once, at capture time, so the frozen blob always holds
    // {title, instruction} objects — never a mix of legacy plain strings and
    // objects, which is what a naive copy of the union-typed steps would freeze.
    const snapshot: RecipeShareSnapshot = {
      title: recipe.title,
      description: recipe.description,
      ingredients: (recipe.ingredients || [])
        .sort((a: any, b: any) => a.sort_order - b.sort_order)
        .map((ing: any) => ({ name: ing.name, qty: ing.quantity })),
      steps: (recipe.steps || []).map((step: RecipeStep) => normalizeStep(step)),
      cookTime: recipe.cook_time ?? null,
      serves: recipe.serves ?? null,
      photoUrl,
      showSharer,
      ...(showSharer && sharerName ? { sharerName } : {}),
    };

    const { error: insertError } = await supabase
      .from('recipe_shares')
      .insert({ user_id: userId, share_token: token, recipe: snapshot });

    if (insertError) throw insertError;

    // Path is provisional — final prefix depends on the routing decision
    // (see BUILD 2 report); update here once that's settled.
    return `${window.location.origin}/r/${token}`;
  } catch (error) {
    console.error('Error sharing recipe snapshot:', error);
    return null;
  }
}

// Reads a frozen snapshot for the public route via the get_recipe_share_by_token
// SECURITY DEFINER RPC (no direct table read — recipe_shares has no open
// anon-read policy). The RPC itself resolves access by exact share_token match
// and strips sharerName when the sharer opted out; this wrapper just unwraps
// the jsonb payload it returns.
export async function getRecipeSnapshotByToken(token: string): Promise<RecipeShareSnapshot | null> {
  try {
    const { data, error } = await supabase.rpc('get_recipe_share_by_token', { p_share_token: token });

    if (error) {
      console.error('Error loading recipe snapshot:', error);
      return null;
    }

    if (!data) {
      return null;
    }

    return data as RecipeShareSnapshot;
  } catch (error) {
    console.error('Error loading recipe snapshot:', error);
    return null;
  }
}

// Best-effort record of a pending share discovery, backing the Home
// "Discovered" shelf. Deliberately never throws — called from the
// Onboarding Loader and Home's mount effect, neither of which may ever be
// blocked or delayed by a stale/unknown localStorage token. The underlying
// RPC is itself silent on an unknown token; this wrapper additionally
// swallows network/auth failures so callers never need a try/catch.
export async function recordSharedRecipeDiscovery(shareToken: string): Promise<void> {
  try {
    const { error } = await supabase.rpc('record_shared_recipe_discovery', { p_share_token: shareToken });
    if (error) console.error('Error recording shared recipe discovery:', error);
  } catch (error) {
    console.error('Error recording shared recipe discovery:', error);
  }
}

export async function dismissSharedRecipeDiscovery(shareToken: string): Promise<boolean> {
  const { error } = await supabase.rpc('dismiss_shared_recipe_discovery', { p_share_token: shareToken });
  if (error) {
    console.error('Error dismissing shared recipe discovery:', error);
    return false;
  }
  return true;
}

// Discovered-shelf tile data: the user's own pending discoveries, joined
// against each share's live snapshot. The discoveries read below stays a
// direct table select (shared_recipe_discoveries keeps its owner-only
// select policy, unaffected); the snapshot batch-read goes through the
// get_my_discovered_shares SECURITY DEFINER RPC instead of a direct
// recipe_shares select, since recipe_shares has no open anon-read policy —
// the RPC scopes the result to the caller's own shared_recipe_discoveries
// server-side via auth.uid(). A discovery whose recipe_shares row is gone
// (deleted share) is dropped silently rather than surfaced as a broken tile
// — there's nothing left to preview or save.
export type DiscoveredRecipe = {
  shareToken: string;
  title: string;
  description: string;
  ingredients: { name: string; qty: string }[];
  steps: RecipeStep[];
  cookTime: string | null;
  serves: string | null;
  photoUrl: string | null;
  sharerName?: string;
  discoveredAt: string;
};

export async function getPendingDiscoveredRecipes(): Promise<DiscoveredRecipe[]> {
  const userId = await getCurrentUserId();
  if (!userId) return [];

  const { data: discoveries, error } = await supabase
    .from('shared_recipe_discoveries')
    .select('share_token, updated_at')
    .eq('user_id', userId)
    .eq('status', 'pending')
    .order('updated_at', { ascending: false });

  if (error) {
    console.error('Error loading discovered recipes:', error);
    return [];
  }
  if (!discoveries || discoveries.length === 0) return [];

  const { data: shares, error: sharesError } = await supabase.rpc('get_my_discovered_shares');

  if (sharesError) {
    console.error('Error loading share snapshots for discovered recipes:', sharesError);
    return [];
  }

  const snapshotByToken = new Map<string, RecipeShareSnapshot>(
    (shares || []).map((s: any) => [s.share_token, s.recipe as RecipeShareSnapshot])
  );

  return discoveries
    .map((d): DiscoveredRecipe | null => {
      const snapshot = snapshotByToken.get(d.share_token);
      if (!snapshot) return null;
      return {
        shareToken: d.share_token,
        title: snapshot.title,
        description: snapshot.description,
        ingredients: snapshot.ingredients,
        steps: snapshot.steps,
        cookTime: snapshot.cookTime,
        serves: snapshot.serves,
        photoUrl: snapshot.photoUrl,
        ...(snapshot.sharerName ? { sharerName: snapshot.sharerName } : {}),
        discoveredAt: d.updated_at,
      };
    })
    .filter((d): d is DiscoveredRecipe => d !== null);
}

export type SaveSharedRecipeResult = {
  recipeId: string;
  photoCopied: boolean;
  photoUrl?: string;
  photoVersion?: number;
};

// Connection-free save of a publicly-shared recipe — mirrors the Suggested
// Recipes save pattern (plain saveRecipe, no recipe_sends/connection), NOT
// saveReceivedRecipe's three-actor two-party flow. Sequence is fixed:
// saveRecipe (unmodified, standard category write) -> finish_shared_recipe_save
// (idempotent discovery upsert + toggle-aware inspired_by stamp) -> soft-fail
// photo copy. Never calls clearRecipeCache — that's the caller's job, same
// convention as saveReceivedRecipe.
export async function saveSharedRecipe(
  shareToken: string,
  snapshot: Pick<DiscoveredRecipe, 'title' | 'description' | 'ingredients' | 'steps'>,
  categoryId: string,
): Promise<SaveSharedRecipeResult> {
  const recipeId = await saveRecipe(
    {
      id: '',
      title: snapshot.title,
      description: snapshot.description,
      category: categoryId,
      ingredients: snapshot.ingredients,
      steps: snapshot.steps,
      createdAt: new Date().toISOString(),
    },
    'manual',
    categoryId,
  );

  const { error: finishError } = await supabase.rpc('finish_shared_recipe_save', {
    p_share_token: shareToken,
    p_recipe_id: recipeId,
  });
  if (finishError) {
    console.error('Error finishing shared recipe save:', finishError);
  }

  let photoCopied = false;
  let photoUrl: string | undefined;
  let photoVersion: number | undefined;

  try {
    const { data, error } = await supabase.functions.invoke('copy-shared-recipe-photo', {
      body: { share_token: shareToken, recipe_id: recipeId },
    });
    if (!error && data?.copied) {
      photoCopied = true;
      photoUrl = data.photo_url;
      photoVersion = data.photo_version;
    }
  } catch (error) {
    console.error('Error copying shared recipe photo:', error);
  }

  return { recipeId, photoCopied, photoUrl, photoVersion };
}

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


// ==================== MENU SECTIONS (shared by Dishes & Menus "Plans") ====================

export type MenuSection = "apps" | "mains" | "sides" | "desserts" | "drinks";

// ==================== GROCERY LIST ====================

export type EnrichmentStatus = 'pending' | 'enriched' | 'raw' | 'failed';

export type GroceryItem = {
  id: string;
  displayName: string;
  quantity: string;
  checked: boolean;
  sourceRecipeId: string | null;
  sortOrder: number;
  normalizedName: string | null;
  amount: number | null;
  unit: string | null;
  aisle: string | null;
  enrichmentStatus: EnrichmentStatus | null;
};

// Grouping/display logic for the grocery list — a pure function of
// GroceryItem[], shared by the live GroceryList screen (App.tsx) and the
// public list.$token.tsx route, which reconstructs GroceryItem-shaped
// objects from a grocery_list_shares snapshot.
export type GroceryRow = {
  key: string;
  quantityText: string;
  ids: string[];
  checked: boolean;
  pending: boolean;
  sortOrder: number;
};
export type GroceryGroup = { label: string; rows: GroceryRow[]; sortOrder: number };
export type GroceryAisleSection = { aisle: string; groups: GroceryGroup[]; sortOrder: number };

export const GROCERY_AISLE_ORDER = ["produce", "dairy", "meat", "pantry", "frozen", "other"] as const;
export const GROCERY_AISLE_LABELS: Record<string, string> = {
  produce: "Produce",
  dairy: "Dairy",
  meat: "Meat",
  pantry: "Pantry",
  frozen: "Frozen",
  other: "Other",
};

function formatGroceryAmount(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100);
}

// How long a freshly-added, still-pending item is held out of the list (shown
// only via the generic "Updating…" indicator) before it gives up waiting on
// enrichment and falls back to a normal raw Phase-1 row. Matches the existing
// polling cap so the two give up at the same time.
export const GROCERY_ENRICHMENT_HOLD_MS = 18000;

// Groups items by aisle, then by normalized/display name within each aisle.
// Within a name group, rows combine additively only when both come from
// enriched items sharing the same unit (including unitless numeric counts).
// Anything not yet enriched (pending/raw/failed) falls back to Phase 1's dumb
// exact-string quantity match, and always displays its raw text — never
// invented, never lost. Callers are expected to hold freshly-added still-
// pending items out of this function entirely (see GroceryList's held-item
// logic) — any "pending" item that does reach here is one whose hold has
// timed out, and is treated identically to a raw/failed item.
export function groupGroceryItems(items: GroceryItem[]): GroceryAisleSection[] {
  const bucketed = new Map<string, GroceryItem[]>();
  for (const item of items) {
    const bucketKey = item.aisle ?? "other";
    if (!bucketed.has(bucketKey)) bucketed.set(bucketKey, []);
    bucketed.get(bucketKey)!.push(item);
  }

  function buildGroups(bucketItems: GroceryItem[]): GroceryGroup[] {
    const byName = new Map<string, GroceryGroup>();
    const groups: GroceryGroup[] = [];

    for (const item of bucketItems) {
      const isEnriched = item.enrichmentStatus === "enriched" && !!item.normalizedName;
      const label = (isEnriched ? item.normalizedName! : item.displayName).trim();
      const nameKey = label.toLowerCase();

      let group = byName.get(nameKey);
      if (!group) {
        group = { label, rows: [], sortOrder: item.sortOrder };
        byName.set(nameKey, group);
        groups.push(group);
      }
      group.sortOrder = Math.min(group.sortOrder, item.sortOrder);

      const canSum = isEnriched && item.amount != null;
      const rowKey = canSum ? `num:${item.unit ?? ""}` : isEnriched ? "enriched-no-qty" : `raw:${item.quantity}`;

      let row = group.rows.find((r) => r.key === rowKey) as (GroceryRow & { _amountSum: number | null; _unit: string | null }) | undefined;
      if (!row) {
        row = {
          key: rowKey,
          quantityText: "",
          ids: [],
          checked: true,
          pending: false,
          sortOrder: item.sortOrder,
          _amountSum: canSum ? 0 : null,
          _unit: canSum ? (item.unit ?? null) : null,
        };
        group.rows.push(row);
      }
      if (canSum && row._amountSum != null) row._amountSum += item.amount!;
      if (!canSum && !isEnriched) row.quantityText = item.quantity;
      row.ids.push(item.id);
      row.checked = row.checked && item.checked;
      row.pending = row.pending || item.enrichmentStatus === "pending";
      row.sortOrder = Math.min(row.sortOrder, item.sortOrder);
    }

    for (const group of groups) {
      for (const row of group.rows as (GroceryRow & { _amountSum: number | null; _unit: string | null })[]) {
        if (row._amountSum != null) {
          row.quantityText = row._unit ? `${formatGroceryAmount(row._amountSum)} ${row._unit}` : formatGroceryAmount(row._amountSum);
        }
      }
      group.rows.sort((a, b) => a.sortOrder - b.sortOrder);
    }
    groups.sort((a, b) => a.sortOrder - b.sortOrder);
    return groups;
  }

  const sections: GroceryAisleSection[] = [];
  for (const aisle of GROCERY_AISLE_ORDER) {
    const bucketItems = bucketed.get(aisle);
    if (bucketItems && bucketItems.length > 0) {
      sections.push({
        aisle,
        groups: buildGroups(bucketItems),
        sortOrder: Math.min(...bucketItems.map((i) => i.sortOrder)),
      });
    }
  }

  return sections;
}

export async function loadGroceryItems(): Promise<GroceryItem[]> {
  const userId = await getCurrentUserId();
  if (!userId) {
    return [];
  }

  try {
    const { data, error } = await supabase
      .from('grocery_items')
      .select('id, display_name, quantity, checked, source_recipe_id, sort_order, normalized_name, amount, unit, aisle, enrichment_status')
      .eq('user_id', userId)
      .order('sort_order', { ascending: true });

    if (error) throw error;

    return (data || []).map(mapGroceryItemRow);
  } catch (error) {
    console.error('Error loading grocery items:', error);
    return [];
  }
}

function mapGroceryItemRow(item: any): GroceryItem {
  return {
    id: item.id,
    displayName: item.display_name,
    quantity: item.quantity,
    checked: item.checked,
    sourceRecipeId: item.source_recipe_id,
    sortOrder: item.sort_order,
    normalizedName: item.normalized_name,
    amount: item.amount,
    unit: item.unit,
    aisle: item.aisle,
    enrichmentStatus: item.enrichment_status,
  };
}

export async function addGroceryItems(
  items: { display_name: string; quantity: string; source_recipe_id?: string | null }[]
): Promise<GroceryItem[]> {
  const userId = await getCurrentUserId();
  if (!userId) {
    console.error('Cannot add grocery items: no user session');
    throw new Error('No user session');
  }
  if (items.length === 0) return [];

  try {
    const { data: existing, error: countError } = await supabase
      .from('grocery_items')
      .select('sort_order')
      .eq('user_id', userId)
      .order('sort_order', { ascending: false })
      .limit(1);

    if (countError) throw countError;

    const startOrder = existing && existing.length > 0 ? existing[0].sort_order + 1 : 0;

    const itemsToInsert = items.map((item, index) => ({
      user_id: userId,
      display_name: item.display_name,
      quantity: item.quantity,
      source_recipe_id: item.source_recipe_id ?? null,
      sort_order: startOrder + index,
      enrichment_status: 'pending',
    }));

    const { data, error } = await supabase
      .from('grocery_items')
      .insert(itemsToInsert)
      .select('id, display_name, quantity, checked, source_recipe_id, sort_order, normalized_name, amount, unit, aisle, enrichment_status');

    if (error) throw error;

    return (data || []).map(mapGroceryItemRow);
  } catch (error) {
    console.error('Error adding grocery items:', error);
    throw error;
  }
}

export async function addManualGroceryItem(name: string, quantity: string = ''): Promise<GroceryItem[]> {
  return addGroceryItems([{ display_name: name, quantity, source_recipe_id: null }]);
}

export async function toggleGroceryItemChecked(id: string, checked: boolean): Promise<void> {
  const userId = await getCurrentUserId();
  if (!userId) {
    console.error('Cannot update grocery item: no user session');
    return;
  }

  try {
    const { error } = await supabase
      .from('grocery_items')
      .update({ checked })
      .eq('id', id)
      .eq('user_id', userId);

    if (error) throw error;
  } catch (error) {
    console.error('Error toggling grocery item:', error);
  }
}

export async function clearGroceryItems(mode: 'all' | 'checked'): Promise<void> {
  const userId = await getCurrentUserId();
  if (!userId) {
    console.error('Cannot clear grocery items: no user session');
    return;
  }

  try {
    let query = supabase
      .from('grocery_items')
      .delete()
      .eq('user_id', userId);

    if (mode === 'checked') {
      query = query.eq('checked', true);
    }

    const { error } = await query;
    if (error) throw error;
  } catch (error) {
    console.error('Error clearing grocery items:', error);
  }
}

// ==================== GROCERY ENRICHMENT (isolated AI utility) ====================
//
// This is a self-contained, non-conversational AI call. It has its own prompt
// string, defined below, and is completely separate from the conversational
// voice/formatting system prompt used by Build (triplicated across fireAICall,
// sendMessage, and handleChipClick in App.tsx). This function must never import
// from, reference, or be adapted from those call sites.

const GROCERY_AISLES = ['produce', 'dairy', 'meat', 'pantry', 'frozen', 'other'] as const;
type GroceryAisle = typeof GROCERY_AISLES[number];

type GroceryEnrichmentResult = {
  id: string;
  normalizedName: string;
  amount: number | null;
  unit: string | null;
  aisle: GroceryAisle;
};

const GROCERY_ENRICHMENT_SYSTEM_PROMPT = `You are a data-normalization utility for a grocery list. You are not a conversational assistant and must never write prose, greetings, or explanations.

You will receive a JSON array of grocery items. Each item has "id", "display_name", and "quantity" (a free-text string, may be empty).

For each item, produce a normalized version:
- normalized_name: a clean shopping name with preparation/descriptor words stripped (e.g. "finely diced yellow onion" -> "yellow onion") and common synonyms resolved to the most common grocery-store name (e.g. "green onions" -> "scallion"). Keep it short and singular where natural.
- amount: a plain number extracted from the quantity string (e.g. "2 cups" -> 2). If no clean number can be extracted (e.g. "a pinch", "to taste", empty string), use null. Never invent a number.
- unit: the unit of measure as plain lowercase text (e.g. "cup", "medium", "clove", "oz"). Use null if there is no unit, or if amount is null.
- aisle: exactly one of "produce", "dairy", "meat", "pantry", "frozen", "other". If genuinely ambiguous, use "other".

Respond with ONLY a raw JSON array. No prose, no markdown code fences, no explanation, no leading or trailing text of any kind.
Each output element must be an object with exactly these keys: "id", "normalized_name", "amount", "unit", "aisle".
The "id" of each output element must exactly match the "id" of its corresponding input item. Return exactly one output element per input item.`;

function parseGroceryEnrichmentResponse(
  rawText: string,
  validIds: Set<string>
): Map<string, GroceryEnrichmentResult> {
  const results = new Map<string, GroceryEnrichmentResult>();

  let parsed: unknown;
  try {
    // The model is instructed to return raw JSON only; strip markdown fences
    // defensively in case it doesn't comply.
    const cleaned = rawText.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '');
    parsed = JSON.parse(cleaned);
  } catch (error) {
    console.warn('Grocery enrichment: could not parse AI response as JSON', error);
    return results;
  }

  if (!Array.isArray(parsed)) {
    console.warn('Grocery enrichment: AI response was not a JSON array');
    return results;
  }

  for (const entry of parsed) {
    if (!entry || typeof entry !== 'object') continue;
    const e = entry as Record<string, unknown>;

    const id = e.id;
    if (typeof id !== 'string' || !validIds.has(id)) continue;

    const normalizedName = typeof e.normalized_name === 'string' ? e.normalized_name.trim() : '';
    if (!normalizedName) continue; // nothing usable for this item

    const amount = typeof e.amount === 'number' && Number.isFinite(e.amount) ? e.amount : null;
    const unit = typeof e.unit === 'string' && e.unit.trim() ? e.unit.trim() : null;
    const aisle = typeof e.aisle === 'string' && (GROCERY_AISLES as readonly string[]).includes(e.aisle)
      ? (e.aisle as GroceryAisle)
      : 'other';

    results.set(id, { id, normalizedName, amount, unit: amount === null ? null : unit, aisle });
  }

  return results;
}

async function markGroceryEnrichmentStatus(ids: string[], userId: string, status: EnrichmentStatus): Promise<void> {
  if (ids.length === 0) return;
  try {
    const { error } = await supabase
      .from('grocery_items')
      .update({ enrichment_status: status })
      .in('id', ids)
      .eq('user_id', userId);
    if (error) throw error;
  } catch (error) {
    console.error(`Error marking grocery items as '${status}':`, error);
  }
}

async function writeGroceryEnrichmentResult(id: string, userId: string, result: GroceryEnrichmentResult): Promise<void> {
  try {
    const { error } = await supabase
      .from('grocery_items')
      .update({
        normalized_name: result.normalizedName,
        amount: result.amount,
        unit: result.unit,
        aisle: result.aisle,
        enrichment_status: 'enriched',
      })
      .eq('id', id)
      .eq('user_id', userId);
    if (error) throw error;
  } catch (error) {
    console.error('Error writing grocery enrichment result for item', id, error);
  }
}

// Isolated AI enrichment pass. Never overwrites display_name/quantity (the raw
// fallback) and never throws in a way that could break the caller — worst case,
// items are left/marked as raw or failed and the list keeps working exactly as
// it does without enrichment.
export async function enrichGroceryItems(
  items: { id: string; display_name: string; quantity: string }[]
): Promise<void> {
  if (items.length === 0) return;
  if (isAccountDeletionInFlight()) return;

  const userId = await getCurrentUserId();
  if (!userId) {
    console.error('Cannot enrich grocery items: no user session');
    return;
  }

  const validIds = new Set(items.map((i) => i.id));
  let results: Map<string, GroceryEnrichmentResult>;

  try {
    const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
    if (!supabaseUrl) throw new Error('Supabase config missing');
    const accessToken = await getAccessToken();
    if (!accessToken) throw new Error('No active session');

    const inputPayload = items.map((i) => ({
      id: i.id,
      display_name: i.display_name,
      quantity: i.quantity,
    }));

    const response = await fetch(`${supabaseUrl}/functions/v1/ai-chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({
        systemPrompt: GROCERY_ENRICHMENT_SYSTEM_PROMPT,
        messages: [{ role: 'user', content: JSON.stringify(inputPayload) }],
        call_type: 'grocery-enrich',
        user_id: userId,
      }),
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Edge function error: ${errorText}`);
    }

    let fullText = '';
    for await (const chunk of parseSSEStream(response)) {
      if (chunk.type === 'content_block_delta' && chunk.delta?.type === 'text_delta') {
        fullText += chunk.delta.text;
      }
    }

    if (!fullText.trim()) throw new Error('Empty response from grocery enrichment call');

    results = parseGroceryEnrichmentResponse(fullText, validIds);
  } catch (error) {
    console.error('Grocery enrichment call failed:', error);
    await markGroceryEnrichmentStatus(items.map((i) => i.id), userId, 'failed');
    return;
  }

  // Per item: write enriched fields on success, or mark 'raw' when the AI ran
  // but returned nothing usable for that specific item.
  await Promise.all(
    items.map(async (item) => {
      const result = results.get(item.id);
      if (result) {
        await writeGroceryEnrichmentResult(item.id, userId, result);
      } else {
        await markGroceryEnrichmentStatus([item.id], userId, 'raw');
      }
    })
  );
}

// ==================== GROCERY LIST SHARING (frozen-copy snapshot) ====================
// Snapshot sharing for the grocery list, modeled on shareRecipe/getPublicRecipeByToken
// but deliberately NOT a live pointer: sharing captures a point-in-time copy of the
// current enriched list into grocery_list_shares. The live grocery_items table is only
// ever read here, never written — later edits/clears to the owner's live list must not
// affect an already-minted snapshot.

// Polling cap mirrors the GroceryList screen's own hold-until-ready timeout (~18s), so
// a share tap never waits meaningfully longer than the list screen already would before
// giving up and falling back to whatever's there.
const GROCERY_SHARE_ENRICHMENT_POLL_INTERVAL_MS = 1500;
const GROCERY_SHARE_ENRICHMENT_POLL_MAX_ATTEMPTS = 12;

type GroceryListSnapshotItem = {
  display_name: string;
  quantity: string;
  normalized_name: string | null;
  amount: number | null;
  unit: string | null;
  aisle: string | null;
  enrichment_status: EnrichmentStatus | null;
  checked: boolean;
  sort_order: number;
};

export async function shareGroceryList(): Promise<string | null> {
  const userId = await getCurrentUserId();
  if (!userId) {
    console.error('Cannot share grocery list: no user session');
    return null;
  }

  try {
    let items = await loadGroceryItems();

    // Wait for any still-enriching items so the snapshot is clean, up to the
    // existing hold cap. If it never resolves, capture whatever's there —
    // a share must never block forever on enrichment.
    let attempts = 0;
    while (
      items.some((it) => it.enrichmentStatus === 'pending') &&
      attempts < GROCERY_SHARE_ENRICHMENT_POLL_MAX_ATTEMPTS
    ) {
      await new Promise((resolve) => setTimeout(resolve, GROCERY_SHARE_ENRICHMENT_POLL_INTERVAL_MS));
      items = await loadGroceryItems();
      attempts += 1;
    }

    const snapshotItems: GroceryListSnapshotItem[] = items.map((item) => ({
      display_name: item.displayName,
      quantity: item.quantity,
      normalized_name: item.normalizedName,
      amount: item.amount,
      unit: item.unit,
      aisle: item.aisle,
      enrichment_status: item.enrichmentStatus,
      checked: item.checked,
      sort_order: item.sortOrder,
    }));

    // Each share mints a brand-new token/row — unlike shareRecipe's token
    // reuse. A list snapshot is a point-in-time capture; sharing again later
    // must capture the then-current list, not resurface an old frozen copy.
    const token = crypto.randomUUID();

    const { error } = await supabase
      .from('grocery_list_shares')
      .insert({ user_id: userId, share_token: token, items: snapshotItems });

    if (error) throw error;

    return `${window.location.origin}/list/${token}`;
  } catch (error) {
    console.error('Error sharing grocery list:', error);
    return null;
  }
}

// Reads a frozen snapshot for the public list.$token.tsx route via the
// get_grocery_list_share_by_token SECURITY DEFINER RPC (no direct table
// read — grocery_list_shares has no open anon-read policy). The RPC resolves
// access by exact share_token match. Reconstructs GroceryItem-shaped objects
// (synthetic index-based ids — the snapshot is read-only, so real ids from
// the live grocery_items table were never stored) so the result can be
// passed straight into groupGroceryItems, unmodified.
export async function getPublicGroceryListByToken(token: string): Promise<GroceryItem[] | null> {
  try {
    const { data, error } = await supabase.rpc('get_grocery_list_share_by_token', { p_share_token: token });

    if (error) {
      console.error('Error loading public grocery list:', error);
      return null;
    }

    if (!data) {
      return null;
    }

    const snapshotItems = (data || []) as GroceryListSnapshotItem[];

    return snapshotItems.map((item, idx) => ({
      id: String(idx),
      displayName: item.display_name,
      quantity: item.quantity,
      checked: item.checked,
      sourceRecipeId: null,
      sortOrder: item.sort_order,
      normalizedName: item.normalized_name,
      amount: item.amount,
      unit: item.unit,
      aisle: item.aisle,
      enrichmentStatus: item.enrichment_status,
    }));
  } catch (error) {
    console.error('Error loading public grocery list:', error);
    return null;
  }
}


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

// ==================== DISHES & MENUS ("Plans" — groupings CRUD, reads, cook logging) ====================
// Dishes/menus have NO category (the save-category picker applies to recipes
// only — founder decision). "Post publicly" defaults OFF for a logged cook.

export type GroupingKind = 'dish' | 'menu';

// Caller-facing shape for one part when creating/replacing a grouping's
// contents. Exactly one of recipeId/freeformText/childGroupingId should be
// set per grouping_parts_exactly_one_target — not re-validated here (the DB
// trigger is the real guard, same "DB-level guarantee, not app-enforced"
// posture as handle uniqueness elsewhere in this file).
export type GroupingPartInput = {
  section: string | null;
  recipeId?: string | null;
  freeformText?: string | null;
  childGroupingId?: string | null;
};

// Founder-decided minimum-contents rules: a dish needs a name + at least one
// recipe (a component); a menu needs a name + at least one dish or recipe (a
// freeform-only menu doesn't qualify). Checked client-side so the save sheet
// can reject before ever hitting the DB trigger layer.
function validateGroupingContents(kind: GroupingKind, title: string, parts: GroupingPartInput[]): string | null {
  if (!title || !title.trim()) {
    return `A ${kind} needs a name`;
  }
  if (kind === 'dish') {
    if (!parts.some((p) => !!p.recipeId)) {
      return 'A dish needs at least one recipe';
    }
  } else {
    if (!parts.some((p) => !!p.recipeId || !!p.childGroupingId)) {
      return 'A menu needs at least one dish or recipe';
    }
  }
  return null;
}

// Creates a dish/menu grouping plus its parts, position derived from array
// order. Throws on validation failure or any DB error (no silent success) —
// callers (save sheet) are expected to catch and surface the message.
export async function createGrouping(
  kind: GroupingKind,
  title: string,
  parts: GroupingPartInput[],
): Promise<string> {
  const userId = await getCurrentUserId();
  if (!userId) {
    throw new Error('No user session');
  }

  const validationError = validateGroupingContents(kind, title, parts);
  if (validationError) {
    throw new Error(validationError);
  }

  const { data: grouping, error: groupingError } = await supabase
    .from('groupings')
    .insert({ user_id: userId, kind, title: title.trim() })
    .select('id')
    .single();
  if (groupingError) throw groupingError;

  const groupingId = grouping.id as string;

  if (parts.length > 0) {
    const rows = parts.map((part, index) => ({
      grouping_id: groupingId,
      section: part.section,
      recipe_id: part.recipeId ?? null,
      freeform_text: part.freeformText ?? null,
      child_grouping_id: part.childGroupingId ?? null,
      position: index,
    }));
    const { error: partsInsertError } = await supabase.from('grouping_parts').insert(rows);
    if (partsInsertError) {
      // Best-effort rollback — a failed parts insert must not leave an empty
      // orphan grouping behind. Supabase has no cross-statement transaction
      // control from the client, same caveat updateSavedRecipe documents.
      await supabase.from('groupings').delete().eq('id', groupingId).eq('user_id', userId);
      throw partsInsertError;
    }
  }

  return groupingId;
}

// Full parts replace (delete-then-reinsert), preserving order by array index
// as position — simpler than a diff/patch and matches this grouping's small
// expected part counts. Throws on validation failure, missing/not-owned
// grouping, or any DB error.
export async function updateGrouping(
  groupingId: string,
  title: string,
  parts: GroupingPartInput[],
): Promise<void> {
  const userId = await getCurrentUserId();
  if (!userId) {
    throw new Error('No user session');
  }

  const { data: existing, error: fetchError } = await supabase
    .from('groupings')
    .select('kind')
    .eq('id', groupingId)
    .eq('user_id', userId)
    .maybeSingle();
  if (fetchError) throw fetchError;
  if (!existing) throw new Error('Grouping not found');

  const validationError = validateGroupingContents(existing.kind as GroupingKind, title, parts);
  if (validationError) throw new Error(validationError);

  const { error: titleError } = await supabase
    .from('groupings')
    .update({ title: title.trim(), updated_at: new Date().toISOString() })
    .eq('id', groupingId)
    .eq('user_id', userId);
  if (titleError) throw titleError;

  const { error: deleteError } = await supabase
    .from('grouping_parts')
    .delete()
    .eq('grouping_id', groupingId)
    .eq('user_id', userId);
  if (deleteError) throw deleteError;

  if (parts.length > 0) {
    const rows = parts.map((part, index) => ({
      grouping_id: groupingId,
      section: part.section,
      recipe_id: part.recipeId ?? null,
      freeform_text: part.freeformText ?? null,
      child_grouping_id: part.childGroupingId ?? null,
      position: index,
    }));
    const { error: partsInsertError } = await supabase.from('grouping_parts').insert(rows);
    if (partsInsertError) throw partsInsertError;
  }
}

// Deletes a dish/menu grouping. grouping_parts cascades automatically
// (groupings ON DELETE CASCADE); any menu part that embedded this dish via
// child_grouping_id cascades away too (ON DELETE CASCADE on that column) —
// see getMenusUsingDish below for the pre-delete warning read. Any posted/
// unposted cook_posts row pointing at this grouping SURVIVES with
// grouping_id set to null (ON DELETE SET NULL) — deleting a private grouping
// must not silently delete a public post about it. Returns boolean, same
// unchecked-zero-rows convention as deleteSavedRecipe/deleteCookEvent —
// callers MUST check it.
export async function deleteGrouping(groupingId: string): Promise<boolean> {
  const userId = await getCurrentUserId();
  if (!userId) {
    console.error('Cannot delete grouping: no user session');
    return false;
  }

  try {
    const { data, error } = await supabase
      .from('groupings')
      .delete()
      .eq('id', groupingId)
      .eq('user_id', userId)
      .select('id');
    if (error) throw error;

    if (!data || data.length === 0) {
      console.error('Delete grouping matched 0 rows (id/user_id mismatch or already deleted):', groupingId);
      return false;
    }

    return true;
  } catch (error) {
    console.error('Error deleting grouping:', error);
    return false;
  }
}

export type MenuUsage = { id: string; title: string | null };

// For the dish-delete warning screen: which of the caller's own menus
// currently embed this dish via a child_grouping_id part. Deliberately two
// flat queries rather than a nested embed — grouping_parts has TWO FKs
// pointing at groupings (grouping_id and child_grouping_id), which PostgREST
// treats as ambiguous unless the embed is hinted by column name; flat
// queries sidestep needing to get that hint syntax exactly right.
export async function getMenusUsingDish(dishId: string): Promise<MenuUsage[]> {
  const userId = await getCurrentUserId();
  if (!userId) return [];

  try {
    const { data: parts, error: partsError } = await supabase
      .from('grouping_parts')
      .select('grouping_id')
      .eq('child_grouping_id', dishId)
      .eq('user_id', userId);
    if (partsError) throw partsError;

    const menuIds = Array.from(new Set((parts ?? []).map((p) => p.grouping_id)));
    if (menuIds.length === 0) return [];

    const { data: menus, error: menusError } = await supabase
      .from('groupings')
      .select('id, title')
      .in('id', menuIds)
      .eq('user_id', userId);
    if (menusError) throw menusError;

    return menus ?? [];
  } catch (error) {
    console.error('Error checking dish usage in menus:', error);
    return [];
  }
}

// ---------- Plan reads (listMyPlans / getPlan) ----------

export type PlanSummary = {
  id: string;
  kind: GroupingKind;
  title: string | null;
  partCount: number;
  lastCookedOn: string | null;
  inspiredByName: string | null;
};

// Lists the caller's own dishes/menus (never kind='recipe' — those are an
// internal implementation detail of the single-recipe cook-feed path, not a
// user-facing "Plan"). inspiredByName is resolved from the credit this
// grouping's OWN component recipes carry (inspired_by_name, stamped by
// save_grouping_from_post at save-from-feed time) rather than reading the
// original poster's cook_posts/profiles row directly — the caller has no RLS
// access to either (cook_posts is owner-only SELECT; profiles is owner-only
// SELECT), so the recipe-level credit already stamped onto the caller's own
// rows is the only readable source of truth for it.
export async function listMyPlans(): Promise<PlanSummary[]> {
  const userId = await getCurrentUserId();
  if (!userId) return [];

  try {
    const { data: groupings, error: groupingsError } = await supabase
      .from('groupings')
      .select('id, kind, title, source_post_id, updated_at')
      .eq('user_id', userId)
      .in('kind', ['dish', 'menu'])
      .order('updated_at', { ascending: false });
    if (groupingsError) throw groupingsError;
    if (!groupings || groupings.length === 0) return [];

    const groupingIds = groupings.map((g) => g.id);

    const { data: parts, error: partsError } = await supabase
      .from('grouping_parts')
      .select('grouping_id, recipe_id, child_grouping_id')
      .in('grouping_id', groupingIds);
    if (partsError) throw partsError;

    const partCountByGrouping = new Map<string, number>();
    const directRecipeIdsByGrouping = new Map<string, string[]>();
    const childDishIdsByGrouping = new Map<string, string[]>();
    for (const part of parts ?? []) {
      partCountByGrouping.set(part.grouping_id, (partCountByGrouping.get(part.grouping_id) ?? 0) + 1);
      if (part.recipe_id) {
        const list = directRecipeIdsByGrouping.get(part.grouping_id) ?? [];
        list.push(part.recipe_id);
        directRecipeIdsByGrouping.set(part.grouping_id, list);
      }
      if (part.child_grouping_id) {
        const list = childDishIdsByGrouping.get(part.grouping_id) ?? [];
        list.push(part.child_grouping_id);
        childDishIdsByGrouping.set(part.grouping_id, list);
      }
    }

    // One level down: recipe ids embedded inside a referenced child dish —
    // needed only to resolve credit for a saved MENU whose credit lives on a
    // nested dish's recipe, not a top-level part.
    const allChildDishIds = Array.from(new Set(Array.from(childDishIdsByGrouping.values()).flat()));
    const nestedRecipeIdsByChildDish = new Map<string, string[]>();
    if (allChildDishIds.length > 0) {
      const { data: childParts, error: childPartsError } = await supabase
        .from('grouping_parts')
        .select('grouping_id, recipe_id')
        .in('grouping_id', allChildDishIds)
        .not('recipe_id', 'is', null);
      if (childPartsError) throw childPartsError;
      for (const part of childParts ?? []) {
        const list = nestedRecipeIdsByChildDish.get(part.grouping_id) ?? [];
        list.push(part.recipe_id);
        nestedRecipeIdsByChildDish.set(part.grouping_id, list);
      }
    }

    // Credit lookup only matters for groupings actually saved from a feed
    // post (source_post_id set) — gather every candidate recipe id (direct
    // parts + one level into any embedded dish) across those only.
    const creditCandidateIds = new Set<string>();
    for (const g of groupings) {
      if (!g.source_post_id) continue;
      for (const id of directRecipeIdsByGrouping.get(g.id) ?? []) creditCandidateIds.add(id);
      for (const dishId of childDishIdsByGrouping.get(g.id) ?? []) {
        for (const id of nestedRecipeIdsByChildDish.get(dishId) ?? []) creditCandidateIds.add(id);
      }
    }

    const inspiredByNameByRecipe = new Map<string, string>();
    if (creditCandidateIds.size > 0) {
      const { data: recipes, error: recipesError } = await supabase
        .from('recipes')
        .select('id, inspired_by_name')
        .in('id', Array.from(creditCandidateIds))
        .eq('user_id', userId)
        .not('inspired_by_name', 'is', null);
      if (recipesError) throw recipesError;
      for (const r of recipes ?? []) {
        inspiredByNameByRecipe.set(r.id, r.inspired_by_name as string);
      }
    }

    const { data: cookPosts, error: cookPostsError } = await supabase
      .from('cook_posts')
      .select('grouping_id, cooked_on')
      .in('grouping_id', groupingIds)
      .eq('user_id', userId)
      .order('cooked_on', { ascending: false });
    if (cookPostsError) throw cookPostsError;

    const lastCookedByGrouping = new Map<string, string>();
    for (const post of cookPosts ?? []) {
      if (!post.grouping_id) continue;
      if (!lastCookedByGrouping.has(post.grouping_id)) {
        lastCookedByGrouping.set(post.grouping_id, post.cooked_on);
      }
    }

    return groupings.map((g) => {
      let inspiredByName: string | null = null;
      if (g.source_post_id) {
        for (const id of directRecipeIdsByGrouping.get(g.id) ?? []) {
          const name = inspiredByNameByRecipe.get(id);
          if (name) { inspiredByName = name; break; }
        }
        if (!inspiredByName) {
          outer: for (const dishId of childDishIdsByGrouping.get(g.id) ?? []) {
            for (const id of nestedRecipeIdsByChildDish.get(dishId) ?? []) {
              const name = inspiredByNameByRecipe.get(id);
              if (name) { inspiredByName = name; break outer; }
            }
          }
        }
      }

      return {
        id: g.id,
        kind: g.kind,
        title: g.title,
        partCount: partCountByGrouping.get(g.id) ?? 0,
        lastCookedOn: lastCookedByGrouping.get(g.id) ?? null,
        inspiredByName,
      };
    });
  } catch (error) {
    console.error('Error listing plans:', error);
    throw error;
  }
}

export type PlanPart = {
  id: string;
  section: string | null;
  position: number;
  // inLibrary/inspiredByName added for step 5b's plan detail screen: a
  // recipe that arrived with a saved dish/menu (save_grouping_from_post)
  // starts in_library=false and is invisible to the library until promoted
  // via add_recipe_to_library — plan detail needs both flags to decide
  // whether tapping this row opens the normal recipe screen or a read-only
  // preview with an "add to my recipes" action.
  recipe: { id: string; title: string; inLibrary: boolean; inspiredByName: string | null } | null;
  freeformText: string | null;
  childDish: { id: string; title: string | null; parts: PlanPart[] } | null;
};

export type PlanCook = {
  postId: string;
  cookedOn: string;
  score: number | null;
  isPosted: boolean;
};

export type PlanDetail = {
  id: string;
  kind: GroupingKind;
  title: string | null;
  parts: PlanPart[];
  cooks: PlanCook[];
  // Resolved the same way as listMyPlans' own inspiredByName (recipe-level
  // credit stamped by save_grouping_from_post), but computed here directly
  // from the already-fetched parts tree rather than a second set of queries.
  inspiredByName: string | null;
};

// One level of dish expansion only — menu -> dish -> recipe/freeform is the
// schema's structural ceiling (grouping_parts_before_write forbids a dish's
// own parts from holding a further child_grouping_id), so the recursion here
// can never actually go past depth 2.
async function getGroupingPartsExpanded(groupingId: string, userId: string): Promise<PlanPart[]> {
  const { data: rows, error } = await supabase
    .from('grouping_parts')
    .select('id, section, position, recipe_id, freeform_text, child_grouping_id, recipes(id, title, in_library, inspired_by_name)')
    .eq('grouping_id', groupingId)
    .order('position');
  if (error) throw error;

  const parts: PlanPart[] = [];
  for (const row of rows ?? []) {
    let childDish: PlanPart['childDish'] = null;
    if (row.child_grouping_id) {
      const { data: dish, error: dishError } = await supabase
        .from('groupings')
        .select('id, title')
        .eq('id', row.child_grouping_id)
        .eq('user_id', userId)
        .maybeSingle();
      if (dishError) throw dishError;
      if (dish) {
        const dishParts = await getGroupingPartsExpanded(dish.id, userId);
        childDish = { id: dish.id, title: dish.title, parts: dishParts };
      }
    }
    const recipeRow = row.recipes as unknown as { id: string; title: string; in_library: boolean; inspired_by_name: string | null } | null;
    parts.push({
      id: row.id,
      section: row.section,
      position: row.position,
      recipe: recipeRow
        ? { id: recipeRow.id, title: recipeRow.title, inLibrary: recipeRow.in_library, inspiredByName: recipeRow.inspired_by_name }
        : null,
      freeformText: row.freeform_text,
      childDish,
    });
  }
  return parts;
}

// Full detail for a plan's own screen: parts by section (dish parts expanded
// one level so a menu row can render its embedded dish's own components
// inline), plus this grouping's past cooks (date/score/posted), newest
// first.
export async function getPlan(groupingId: string): Promise<PlanDetail | null> {
  const userId = await getCurrentUserId();
  if (!userId) return null;

  try {
    const { data: grouping, error: groupingError } = await supabase
      .from('groupings')
      .select('id, kind, title, source_post_id')
      .eq('id', groupingId)
      .eq('user_id', userId)
      .maybeSingle();
    if (groupingError) throw groupingError;
    if (!grouping) return null;

    const parts = await getGroupingPartsExpanded(groupingId, userId);

    const { data: cookRows, error: cookError } = await supabase
      .from('cook_posts')
      .select('id, cooked_on, score, is_posted')
      .eq('grouping_id', groupingId)
      .eq('user_id', userId)
      .order('cooked_on', { ascending: false });
    if (cookError) throw cookError;

    const cooks: PlanCook[] = (cookRows ?? []).map((row) => ({
      postId: row.id,
      cookedOn: row.cooked_on,
      score: row.score,
      isPosted: row.is_posted,
    }));

    // Same credit source as listMyPlans (recipe-level inspired_by_name, only
    // meaningful when this grouping itself was saved from a feed post) — but
    // read directly off the parts tree already fetched above instead of a
    // second round of queries: check this plan's own direct recipe parts
    // first, then one level into any embedded dish's parts.
    let inspiredByName: string | null = null;
    if (grouping.source_post_id) {
      for (const part of parts) {
        if (part.recipe?.inspiredByName) { inspiredByName = part.recipe.inspiredByName; break; }
      }
      if (!inspiredByName) {
        outer: for (const part of parts) {
          for (const nested of part.childDish?.parts ?? []) {
            if (nested.recipe?.inspiredByName) { inspiredByName = nested.recipe.inspiredByName; break outer; }
          }
        }
      }
    }

    return { id: grouping.id, kind: grouping.kind as GroupingKind, title: grouping.title, parts, cooks, inspiredByName };
  } catch (error) {
    console.error('Error loading plan:', error);
    throw error;
  }
}

// ---------- Plan Detail actions (step 5b) ----------

// Promotes a dish/menu-sourced recipe (in_library=false) into the caller's
// library: flips recipes.in_library to true and files it into the chosen
// category, via the add_recipe_to_library(uuid, uuid) RPC (migration
// 20261111000001_saved_recipes_in_library.sql) rather than two separate
// client writes, since recipe_categories_insert_own alone can't verify the
// category belongs to the caller — the RPC closes that gap server-side.
export async function addRecipeToLibrary(recipeId: string, categoryId: string): Promise<void> {
  const { error } = await supabase.rpc('add_recipe_to_library', {
    p_recipe_id: recipeId,
    p_category_id: categoryId,
  });
  if (error) throw error;
}

export type RecipePreview = {
  title: string;
  description: string;
  ingredients: { name: string; qty: string }[];
  steps: RecipeStep[];
  cookTime: string | null;
  serves: string | null;
};

// Read-only fetch for a dish/menu-sourced recipe that hasn't been promoted
// into the library yet (in_library=false) — Plan Detail shows this via
// ExpandedRecipeOverlay instead of routing into the normal recipe screen,
// which only knows how to open in-library recipes.
export async function getRecipePreview(recipeId: string): Promise<RecipePreview | null> {
  const userId = await getCurrentUserId();
  if (!userId) return null;

  try {
    const { data: recipe, error } = await supabase
      .from('recipes')
      .select('title, description, steps, cook_time, serves, ingredients (name, quantity, sort_order)')
      .eq('id', recipeId)
      .eq('user_id', userId)
      .maybeSingle();
    if (error) throw error;
    if (!recipe) return null;

    return {
      title: recipe.title,
      description: recipe.description,
      ingredients: (recipe.ingredients || [])
        .sort((a: any, b: any) => a.sort_order - b.sort_order)
        .map((ing: any) => ({ name: ing.name, qty: ing.quantity })),
      steps: recipe.steps || [],
      cookTime: recipe.cook_time ?? null,
      serves: recipe.serves ?? null,
    };
  } catch (error) {
    console.error('Error loading recipe preview:', error);
    return null;
  }
}

// Resolves an in-library recipe row tapped from Plan Detail into the shape
// the normal recipe screen needs to navigate there — same query shape as
// getSavedRecipesAll (above), filtered to one recipe instead of the whole
// library.
export async function getRecipeForLibraryNav(
  recipeId: string
): Promise<{ recipe: Recipe; categoryKey: string; categoryLabel: string } | null> {
  const userId = await getCurrentUserId();
  if (!userId) return null;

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
      .eq('recipes.id', recipeId)
      .eq('recipes.in_library', true)
      .eq('user_id', userId)
      .order('cooked_on', { ascending: false, foreignTable: 'recipes.cook_events' })
      .limit(1);
    if (error) throw error;

    const rc = (recipeCategories ?? [])[0] as any;
    if (!rc) return null;

    const recipe = rc.recipes;
    const categoryId = rc.category_id as string;
    const categoryLabel = rc.categories?.name ?? "";
    const cookEvents = (recipe.cook_events || []).map(mapCookEventRow);

    return {
      recipe: {
        title: recipe.title,
        description: recipe.description,
        color: generateGradientFromUUID(categoryId),
        category: categoryLabel.toLowerCase(),
        ingredients: (recipe.ingredients || [])
          .sort((a: any, b: any) => a.sort_order - b.sort_order)
          .map((ing: any) => ({ name: ing.name, qty: ing.quantity })),
        steps: recipe.steps || [],
        savedId: recipe.id,
        categoryKey: categoryId,
        cookEvents,
        headlineRating: headlineRatingFromEvents(cookEvents),
        photo_url: recipe.photo_url ?? null,
        photo_version: recipe.photo_version ?? 0,
        created_at: recipe.created_at,
        inspired_by_name: recipe.inspired_by_name ?? null,
      },
      categoryKey: categoryId,
      categoryLabel,
    };
  } catch (error) {
    console.error('Error loading recipe for library nav:', error);
    return null;
  }
}

// ---------- Logging a cook of a dish/menu ----------

// Builds one grouping_parts row's worth of RecipeSendSnapshot, same
// reconstitution shape postCook already builds inline for the recipe-kind
// case — factored out here so the nested dish-in-menu case (below) can reuse
// it instead of duplicating the ingredient-sort/step-normalize logic.
async function buildRecipeSendSnapshot(recipeId: string, userId: string): Promise<RecipeSendSnapshot> {
  const { data: recipe, error } = await supabase
    .from('recipes')
    .select('title, description, steps, cook_time, serves, ingredients(name, quantity, sort_order)')
    .eq('id', recipeId)
    .eq('user_id', userId)
    .single();
  if (error) throw error;

  return {
    title: recipe.title,
    description: recipe.description,
    ingredients: ((recipe.ingredients as any[]) || [])
      .sort((a, b) => a.sort_order - b.sort_order)
      .map((ing) => ({ name: ing.name, quantity: ing.quantity, sort_order: ing.sort_order })),
    steps: ((recipe.steps as RecipeStep[]) || []).map((step) => normalizeStep(step)),
    cook_time: recipe.cook_time ?? null,
    serves: recipe.serves ?? null,
  };
}

// Reads a grouping's CURRENT live parts and freezes them into
// GroupingPartSnapshot[], one level of dish expansion for a menu part that
// embeds a dish (grouping_parts_before_write forbids going deeper) — the
// exact shape documented in 20261104000001_menu_contains_dish.sql's
// save_grouping_from_post header comment.
async function buildGroupingPartSnapshots(groupingId: string, userId: string): Promise<GroupingPartSnapshot[]> {
  const { data: rows, error } = await supabase
    .from('grouping_parts')
    .select('section, position, recipe_id, freeform_text, child_grouping_id')
    .eq('grouping_id', groupingId)
    .order('position');
  if (error) throw error;

  const parts: GroupingPartSnapshot[] = [];
  for (const row of rows ?? []) {
    if (row.recipe_id) {
      parts.push({
        section: row.section,
        position: row.position,
        freeform_text: null,
        dish: null,
        recipe: await buildRecipeSendSnapshot(row.recipe_id, userId),
      });
    } else if (row.child_grouping_id) {
      const { data: dish, error: dishError } = await supabase
        .from('groupings')
        .select('id, title')
        .eq('id', row.child_grouping_id)
        .eq('user_id', userId)
        .single();
      if (dishError) throw dishError;
      const dishParts = await buildGroupingPartSnapshots(dish.id, userId);
      parts.push({
        section: row.section,
        position: row.position,
        recipe: null,
        freeform_text: null,
        dish: { kind: 'dish', title: dish.title ?? '', parts: dishParts },
      });
    } else {
      parts.push({
        section: row.section,
        position: row.position,
        recipe: null,
        freeform_text: row.freeform_text,
        dish: null,
      });
    }
  }
  return parts;
}

async function buildGroupingSnapshot(groupingId: string, userId: string): Promise<GroupingSnapshot> {
  const { data: grouping, error: groupingError } = await supabase
    .from('groupings')
    .select('id, kind, title')
    .eq('id', groupingId)
    .eq('user_id', userId)
    .single();
  if (groupingError) throw groupingError;

  const parts = await buildGroupingPartSnapshots(groupingId, userId);

  return {
    kind: grouping.kind as 'dish' | 'menu',
    title: grouping.title ?? '',
    parts,
  };
}

export type LogGroupingCookInput = {
  cookedOn: string;
  score: number | null;
  note: string | null;
  isPosted: boolean;
  photoFile?: Blob | null;
};

export type LogGroupingCookResult = {
  postId: string;
  // True iff a photo was supplied but didn't end up attached to what the
  // user will actually see (the public copy when isPosted, else the private
  // upload) — lets the caller show a non-blocking notice without changing
  // the soft-fail behavior itself.
  photoFailed: boolean;
};

// Dish/menu analog of postCook — but unlike the recipe-kind path (which logs
// a cook_events row first, then posts it separately later), a dish/menu has
// no cook_events row to anchor to, so this does both in one call: freezes
// the grouping's CURRENT parts into a GroupingSnapshot, optionally uploads a
// cook photo to cook-photos-private, and (if is_posted) copies that same
// blob into the public recipe-photos path — then inserts cook_posts. Photo
// steps are the ONLY allowed soft-fail (same discipline as postCook): a
// storage failure leaves the cook logged, just photoless. Unposting/
// re-posting an already-logged dish/menu cook reuses unpostCook/postCook's
// sibling as-is — unpostCook is already generic over any cook_posts row
// (keyed on id/user_id, touches only columns the column-lock trigger permits
// regardless of kind) and is NOT forked here.
export async function logGroupingCook(
  groupingId: string,
  input: LogGroupingCookInput,
): Promise<LogGroupingCookResult | null> {
  const userId = await getCurrentUserId();
  if (!userId) {
    console.error('Cannot log cook: no user session');
    return null;
  }

  const postId = crypto.randomUUID();
  const privatePath = `${userId}/post-${postId}.jpg`;
  const publicPath = `${userId}/post-${postId}.jpg`;

  let privatePhotoUploaded = false;
  let publicPhotoCopied = false;

  try {
    const snapshot = await buildGroupingSnapshot(groupingId, userId);

    if (input.photoFile) {
      try {
        const { error: uploadError } = await supabase.storage
          .from('cook-photos-private')
          .upload(privatePath, input.photoFile, { contentType: 'image/jpeg', upsert: true });
        if (uploadError) throw uploadError;
        privatePhotoUploaded = true;

        if (input.isPosted) {
          // Uploaded from the same in-memory blob rather than a
          // download-then-upload copy of the private object — we already
          // hold the bytes from the upload above, so there's no source
          // object to round-trip through; both uploads are upsert:true
          // against the same blob, so the result is identical either way.
          const { error: copyUploadError } = await supabase.storage
            .from('recipe-photos')
            .upload(publicPath, input.photoFile, { contentType: 'image/jpeg', upsert: true });
          if (copyUploadError) {
            const destFile = `post-${postId}.jpg`;
            const { data: listing } = await supabase.storage.from('recipe-photos').list(userId, { search: destFile });
            const landedAnyway = listing?.some((f) => f.name === destFile) ?? false;
            if (!landedAnyway) throw copyUploadError;
          }
          publicPhotoCopied = true;
        }
      } catch (photoError) {
        console.error('Grouping-cook photo upload failed (cook will be saved photoless):', photoError);
      }
    }

    const { error: insertError } = await supabase.from('cook_posts').insert({
      id: postId,
      user_id: userId,
      grouping_id: groupingId,
      cook_event_id: null,
      grouping_snapshot: snapshot,
      private_photo_path: privatePhotoUploaded ? privatePath : null,
      photo_url: publicPhotoCopied ? publicPath : null,
      photo_source: privatePhotoUploaded ? 'cook' : null,
      is_posted: input.isPosted,
      posted_at: input.isPosted ? new Date().toISOString() : null,
      score: input.score,
      note: input.note,
      cooked_on: input.cookedOn,
    });
    if (insertError) throw insertError;

    // Item 6 (Dishes & Menus v1.5 step 5b): bump the grouping's updated_at so
    // listMyPlans' "most recently updated first" sort surfaces a just-cooked
    // plan — best-effort only, the cook itself is already logged above.
    const { error: touchError } = await supabase
      .from('groupings')
      .update({ updated_at: new Date().toISOString() })
      .eq('id', groupingId)
      .eq('user_id', userId);
    if (touchError) {
      console.error('Logged cook but failed to bump groupings.updated_at (list ordering may lag):', touchError);
    }

    const photoFailed = !!input.photoFile && (input.isPosted ? !publicPhotoCopied : !privatePhotoUploaded);
    return { postId, photoFailed };
  } catch (error) {
    console.error('Error logging grouping cook (nothing was saved):', error);
    if (publicPhotoCopied) {
      try { await supabase.storage.from('recipe-photos').remove([publicPath]); } catch { /* best-effort cleanup only */ }
    }
    if (privatePhotoUploaded) {
      try { await supabase.storage.from('cook-photos-private').remove([privatePath]); } catch { /* best-effort cleanup only */ }
    }
    return null;
  }
}

