// Data: Grocery List Sharing (frozen-copy snapshot). Snapshot sharing for the
// grocery list, modeled on shareRecipe/getPublicRecipeByToken but deliberately
// NOT a live pointer: sharing captures a point-in-time copy of the current
// enriched list into grocery_list_shares. The live grocery_items table is
// only ever read here, never written — later edits/clears to the owner's
// live list must not affect an already-minted snapshot. Depends one-way on
// loadGroceryItems/GroceryItem/EnrichmentStatus from data/grocery.ts; never
// imported back from grocery.ts.

import { supabase } from '../../lib/supabase';
import { getCurrentUserId } from './shared';
import { loadGroceryItems, type GroceryItem, type EnrichmentStatus } from './grocery';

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
