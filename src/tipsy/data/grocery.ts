// Data: Grocery List (grocery_items CRUD, display grouping) and Grocery
// Enrichment (isolated, non-conversational AI utility that normalizes raw
// grocery text into {normalized_name, amount, unit, aisle}). Kept together
// because enrichment writes directly onto the same grocery_items rows this
// file loads/mutates. data/grocery-sharing.ts depends one-way on
// loadGroceryItems/GroceryItem/EnrichmentStatus from here; this file never
// imports from grocery-sharing.ts.

import { supabase } from '../../lib/supabase';
import { isAccountDeletionInFlight } from '../../lib/events';
import { parseSSEStream, getCurrentUserId, getAccessToken } from './shared';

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
