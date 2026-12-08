// Data: Recipe Sharing (frozen-copy snapshot) — the snapshot-based public
// share-link path (create/read/discover/save) for individual recipes. The
// legacy live-share pair (shareRecipe/getPublicRecipeByToken) is NOT here —
// it stayed in data/recipes.ts (chunk 3). saveSharedRecipe depends one-way
// on saveRecipe from data/recipes.ts; this file is never imported back from
// recipes.ts.

import { supabase } from '../../lib/supabase';
import { getCurrentUserId, normalizeStep, type RecipeStep } from './shared';
import { saveRecipe } from './recipes';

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
