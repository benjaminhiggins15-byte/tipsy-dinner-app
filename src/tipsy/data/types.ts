// Data: type-only declarations shared across data/ modules (and still used by
// code remaining in data.ts), split out because types carry no runtime
// behavior and can safely live apart from the code that happens to define
// them. CookEvent was defined inline inside data.ts's old COOK HISTORY
// section; RecipeSendSnapshot/GroupingPartSnapshot/GroupingSnapshot were
// defined inline inside data.ts's old RECIPE SHARING section. Both groups are
// needed by data/recipes.ts and/or data/cooks.ts as well as by code still in
// data.ts, so they live here instead of in either.

export type CookEvent = {
  id: string;
  recipeId: string;
  cookedOn: string; // YYYY-MM-DD, local date
  score: number | null; // 1.0-10.0, one decimal place; null if scoring was skipped
  note: string | null;
  createdAt: string;
  // Live, optional, mutable cook photo. A bare storage path in the PRIVATE
  // cook-photos-private bucket ({userId}/cook-{id}.jpg) — deliberately NEVER
  // a public URL (unlike Recipe.photo_url). Resolve via getCookPhotoSignedUrl
  // just-in-time; never supabase.storage...getPublicUrl() on this bucket.
  photoPath: string | null;
  photoVersion: number;
  // Id of this cook's LIVE (is_posted=true) cook_posts row, or null if never
  // posted or currently unposted. One cook_posts row per cook_event (DB
  // UNIQUE constraint on cook_event_id, not partial on is_posted), so a
  // never-removed row can sit here with is_posted=false after an unpost —
  // mapCookEventRow checks is_posted, not just row presence.
  postId: string | null;
};

// Reconstitution shape, not display shape — feeds send_recipe_to_friend's
// p_snapshot, which a recipient's own client later rebuilds into a full
// recipe row from. Ingredients keep the DB column names
// {name, quantity, sort_order} rather than RecipeShareSnapshot's
// display-oriented {name, qty}. No photo key here: the photo travels as
// its own RPC param (p_photo_url), never nested inside this jsonb.
export type RecipeSendSnapshot = {
  title: string;
  description: string;
  ingredients: { name: string; quantity: string; sort_order: number }[];
  steps: { title: string; instruction: string }[];
  cook_time: string | null;
  serves: string | null;
};

// Frozen shape of cook_posts.grouping_snapshot (post_groupings_v1_5.sql) — one
// part per recipe/freeform/dish item in the grouping. `recipe`, `freeform_text`,
// and `dish` are mutually exclusive, mirroring grouping_parts' own
// exactly-one-target constraint (20261104000001_menu_contains_dish.sql).
// `dish` is menu-parts-only, one level deep (its own `parts` never contain a
// further `dish` key — enforced at write time by grouping_parts_before_write,
// so no recursive case is needed when reading it back). Optional (not
// `| null`-required) so existing recipe-kind snapshot literals that predate
// this field (e.g. postCook's) don't need to be touched.
export type GroupingPartSnapshot = {
  section: string | null;
  position: number;
  recipe: RecipeSendSnapshot | null;
  freeform_text: string | null;
  dish?: { kind: 'dish'; title: string; parts: GroupingPartSnapshot[] } | null;
};

// `title` MUST be set at write time even for kind='recipe' — groupings.title
// itself is null for that kind in the DB (falls back to the one part's
// recipe title), but the frozen snapshot's own top-level title is never
// allowed to rely on that DB-side fallback. See
// post_groupings_v1_5_cutover.md section 2a.
export type GroupingSnapshot = {
  kind: 'recipe' | 'dish' | 'menu';
  title: string;
  parts: GroupingPartSnapshot[];
};
