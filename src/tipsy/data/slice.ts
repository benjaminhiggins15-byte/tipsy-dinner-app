// Data: Suggested Recipes — Layer 3 (assignment runtime) trigger/dedupe and
// the Layer 4 single-pool-recipe detail fetch. See "Suggested Recipes —
// Layer 3 (assignment runtime)" and "Suggested Recipes — Layer 4 (suggestions
// carousel)" in FEATURE_SPECS.md.

import { supabase } from '../../lib/supabase';
import { localDateString, type RecipeStep } from './shared';

export type SlicePickDetail = {
  id: string;
  title: string;
  cuisine: string;
  effort: string;
  description: string;
  reason: string;
};

export type ComputeSliceResult = {
  slice?: {
    id: string;
    user_id: string;
    slice_date: string;
    recipe_ids: string[];
    selection_reason: string | null;
    status: string;
    created_at: string;
    pick_details?: SlicePickDetail[] | null;
  } | null;
  computed: boolean;
  fallback?: boolean;
  relaxed?: boolean;
  picks_with_reasons?: { id: string; title: string; reason: string }[];
  error?: string;
};

// Layer 3 assignment runtime trigger. Same fail-quiet discipline as
// generateTasteProfile/enrichGroceryItems above: never throws, on any
// failure logs and returns null so the caller (a mount effect) never blocks
// or breaks on this. Unlike ai-chat's anonymous calls, this hits an
// authenticated Edge Function (compute-slice) that derives identity from the
// caller's own session JWT — so the real access token is sent, not the anon key.
export async function computeMySlice(): Promise<ComputeSliceResult | null> {
  try {
    const { data: { session } } = await supabase.auth.getSession();
    const accessToken = session?.access_token;
    if (!accessToken) return null;

    const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
    if (!supabaseUrl) throw new Error('Supabase URL not found');

    const response = await fetch(`${supabaseUrl}/functions/v1/compute-slice`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ local_date: localDateString() }),
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`compute-slice error: ${errorText}`);
    }

    return await response.json();
  } catch (error) {
    console.error('computeMySlice failed:', error);
    return null;
  }
}

// In-flight dedupe for computeMySlice, keyed on userId + local date. A Home
// remount firing the mount effect again while the first call is still
// in-flight (e.g. a quick tab-away-and-back) joins the same promise instead
// of issuing a second network request / second compute-slice invocation. The
// entry is removed the moment the promise settles, so this is NOT a
// same-day cache — a later Home open after the first call has finished goes
// straight back to the server, which still applies its own freshness/
// gate_fingerprint check. That's deliberate: a legitimate rebuild after a
// profile/allergy change must keep working exactly as it does today.
const inFlightSliceComputes = new Map<string, Promise<ComputeSliceResult | null>>();

export function computeMySliceDeduped(userId: string): Promise<ComputeSliceResult | null> {
  const key = `${userId}-${localDateString()}`;
  const existing = inFlightSliceComputes.get(key);
  if (existing) return existing;

  const promise = computeMySlice().finally(() => {
    inFlightSliceComputes.delete(key);
  });
  inFlightSliceComputes.set(key, promise);
  return promise;
}

// Pool-recipe shape returned by get_suggested_recipe (security-definer,
// membership-gated against the caller's own user_recipe_slices — see
// supabase/migrations/20260823000001_get_suggested_recipe.sql). Ingredients
// are already {name, qty} and steps are already normalizeStep-compatible, so
// no reshaping is needed before treating this like a SavedRecipe for saving.
export type SuggestedRecipeDetail = {
  id: string;
  title: string;
  description: string | null;
  cuisine: string | null;
  effort: string | null;
  cook_time: number | null;
  serves: number | null;
  ingredients: { name: string; qty: string }[];
  steps: RecipeStep[];
  is_vegetarian: boolean | null;
  is_vegan: boolean | null;
  is_gluten_free: boolean | null;
  is_dairy_free: boolean | null;
  contains_pork: boolean | null;
  contains_shellfish: boolean | null;
  contains_nuts: boolean | null;
};

// Wraps the get_suggested_recipe security-definer RPC — same
// fail-quiet/null-on-error discipline as searchProfiles/getMyConnections.
export async function getSuggestedRecipeDetail(recipeId: string): Promise<SuggestedRecipeDetail | null> {
  try {
    const { data, error } = await supabase.rpc('get_suggested_recipe', { p_recipe_id: recipeId });
    if (error) throw error;
    return data?.[0] ?? null;
  } catch (error) {
    console.error('Error loading suggested recipe:', error);
    return null;
  }
}
