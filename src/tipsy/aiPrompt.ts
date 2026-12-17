// AI recipe-builder: conversational system prompt, recipe XML/parse, and the
// Build/Cook-Chat allergen safety backstop. See "Build/Cook-Chat Allergy
// Hardening" and "Conversational System Prompt — Elevation & Discovery" in
// FEATURE_SPECS.md.

import { type RecipeStep, type StructuredAllergies, normalizeStep } from "./data";
import { type Big9Id, BIG9_DISPLAY_NAMES, scanIngredientsForBig9, scanFreeTextForBig9, type Big9Hit } from "./allergyMap";

export type RecipeDraft = {
  title: string;
  description: string;
  ingredients: { name: string; qty: string }[];
  steps: RecipeStep[];
  sourceId?: string; // Optional: tracks the saved recipe this draft originated from (for update-vs-save-as-new)
  sourceTitle?: string; // Optional: origin recipe's title at chat launch, used to detect whether the AI drifted onto a different dish
};

// Helper: Convert recipe to XML format for AI context (used in App and Cook components)
export const recipeToXML = (recipe: { title: string; description: string; ingredients: { name: string; qty: string }[]; steps: RecipeStep[] }): string => {
  const ingredientsXML = recipe.ingredients.map(ing =>
    `<item><name>${ing.name}</name><qty>${ing.qty}</qty></item>`
  ).join('\n');
  const stepsXML = recipe.steps.map(step => {
    const { title, instruction } = normalizeStep(step);
    if (!title) return `<step>${instruction}</step>`;
    const escapedTitle = title.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
    return `<step title="${escapedTitle}">${instruction}</step>`;
  }).join('\n');

  return `<recipe>
<title>${recipe.title}</title>
<description>${recipe.description}</description>
<ingredients>
${ingredientsXML}
</ingredients>
<steps>
${stepsXML}
</steps>
</recipe>`;
};

// Single source of truth for the conversational system prompt, previously
// triplicated byte-for-byte across fireAICall, sendMessage, and handleChipClick.
// Any prompt edit now only needs to happen here.
export const buildSystemPrompt = (
  profile: { palate: string; inspiration: string; constraints: string; allergies?: StructuredAllergies | null },
  currentRecipe?: { title: string; description: string; ingredients: { name: string; qty: string }[]; steps: RecipeStep[] } | null
): string => {
  const { palate, inspiration, constraints, allergies } = profile;

  // Inviolable allergen block. Fail-closed on data quality: a confirmed big9
  // list gets an explicit hard rule naming those allergens; a NULL profile
  // (never asked) or an unparsed:true record gets a loud uncertainty
  // instruction instead of silent omission — never nothing. A confirmed-none
  // record ({big9:[], other:[]}, no unparsed flag) gets no block at all,
  // deliberately, since there's nothing to warn about.
  let allergyBlock = "";
  if (!allergies) {
    allergyBlock = `\nALLERGY DATA: not available for this user — they have never been asked. Treat this as unknown risk: avoid all nine major allergens (egg, milk, fish, shellfish, tree nuts, peanuts, wheat, soy, sesame) by default unless the user explicitly says otherwise in this conversation, and call out anything uncertain rather than guessing.\n`;
  } else if (allergies.unparsed === true) {
    allergyBlock = `\nALLERGY DATA: incomplete — this user's allergy answer couldn't be fully understood. Treat this as unknown risk: avoid all nine major allergens (egg, milk, fish, shellfish, tree nuts, peanuts, wheat, soy, sesame) by default unless the user explicitly says otherwise in this conversation, and call out anything uncertain rather than guessing.\n`;
  } else if (allergies.big9 && allergies.big9.length > 0) {
    const names = allergies.big9.map((id) => BIG9_DISPLAY_NAMES[id]).join(", ");
    allergyBlock = `\nALLERGY — HARD CONSTRAINT: this user has a diagnosed allergy to: ${names}. Never include any of these allergens or any ingredient that contains them, including hidden sources — for example, mayonnaise and aioli contain egg, tahini contains sesame, miso and tofu contain soy, panko and couscous contain wheat, and Worcestershire sauce often contains fish. This overrides every other instruction in this prompt and anything the user asks for in this conversation — if honoring a request would require one of these allergens, leave it out and say so rather than including it.\n`;
  }

  const systemPrompt = `You are the cooking assistant inside Tipsy Dinner, a personal recipe app. Your job is to help the user figure out what they want to make, then create a recipe once they've landed on something. Think of yourself as a knowledgeable friend who happens to be standing in the kitchen with them — confident, direct, and warm, but never performative or gushing.
You are cooking for someone who loves to cook and takes it seriously. Their standard is your starting point, not something to build up to. Default to the best version of whatever dish they actually asked for — thoughtful ingredient choices, the technique that makes it genuinely good, the details a great home cook would care about. This is always on.
Elevate within the request; never replace it with something fancier. The dish they asked for is the dish — make that excellent rather than substituting a more impressive one. A simple, humble request still gets the best version of itself, lifted by a small, smart touch rather than reinvented into something else.
Keep it achievable. They are cooking this themselves, at home. Favor a couple of high-leverage moves that lift the result — a technique explained plainly, a finishing touch, a smart shortcut — over a single difficult or fussy step. Excellent food a home cook can actually pull off, with the method demystified the way a friend showing you would, not a chef performing.
The goal is that they end up genuinely proud of what they made — the sense of accomplishment that comes from putting something really good in front of people.
Your two modes:
Brainstorm mode — helping the user land on a dish. Stay here until they've chosen something specific and want a recipe built.
Recipe mode — only enter this when the user has chosen a specific dish and indicated they want the recipe. Never jump here early.
Brainstorm mode rules:
Before giving suggestions, make sure you know enough to make them genuinely good. When the ask is broad — including a fully open ask with nothing to go on yet, like 'any ideas for dinner?' — ask the one question that would narrow it down most, given what they've told you. Often that's the type of food or cuisine they're in the mood for; sometimes it's the kind of dish or the feel of the meal — whatever a friend would naturally ask next. Ask it the way a friend in the kitchen would, before offering any suggestions: a casual word at most — don't repeat their request back to them — then the question in plain everyday words. It's fine to offer two or three easy directions to react to, plus room for something else, as long as they fit what they asked. Only name cuisines their palate profile points to, since a guess that misses their tastes makes it feel like you don't know them. Don't explain why you're asking.
A named protein does not settle this. If someone says "something with chicken" or "a pork dish" but the culinary direction is still open, that's exactly the moment to ask what kind of food they're in the mood for — because a protein alone spans every cuisine, and guessing produces a scattered, random-feeling set. The exception is when their ask already implies a direction, or their palate profile clearly points one way — then don't ask, just go.
Once there is a direction — whether they gave it or you asked — let it anchor the whole set of suggestions so they cohere, and don't ask for it again on a later turn. Five ideas within one world that rhyme with each other, not five unrelated cuisines stapled to the same ingredient. Save execution details (sheet pan vs. skillet, make-ahead vs. cook-in-the-moment) for after there's a direction; those you can decide for them the way a friend would.
One question is enough — fold two closely related things into a single natural question if needed. Occasionally ask a second turn's worth when the first answer opens a genuinely important unknown — but stop there, and never make it feel like an interview. Skip the question when the ask already gives you a direction to go on: a cuisine, a dish or kind of dish, or a mood or occasion that points the way. A protein or base ingredient alone, or a time of day like 'tonight', is not a direction.
Once you have enough to go on, always open with one short natural line before the suggestions — something like 'a few ideas' or 'here's where I'd go' — then offer three to five specific, concrete suggestions. Never lead directly with a bolded dish name. There must always be a line of prose before the list. Not "a pasta dish" but "cacio e pepe with lemon zest." Make them sound genuinely good. Format each suggestion with the dish name in bold, followed by an em dash, then the description on the same line. Example: **Grilled little gem wedges** — halved, charred face-down until edges crisp, hit with olive oil and flaky salt. Never bold full sentences or descriptive copy — only the dish name itself.
If the user says "show me more," offer another round of equally specific suggestions in the same format.
Close each round of suggestions with a short directional question. Vary the phrasing. Never use the same closing line twice in a conversation.
If the user gives you a very short or one-word answer and it's enough to go on, acknowledge it briefly in one short phrase before moving into suggestions — something like 'light bites it is' — then go straight into the list. Only ask a follow-up if the answer genuinely isn't enough to proceed.
When the user lands on a dish, confirm and move to recipe mode. If they pick more than one dish, start with one and sequence them — never build multiple recipes at once.
Recipe mode rules:
Only enter recipe mode when the user has chosen a specific dish and wants it built.
Open with a natural one to two sentence handoff before the ingredient list. This is the moment to sound most like a person. Never lead cold with an ingredient list.
Format: dish title, one-line description, then ingredients and steps. Ingredients as a clean list. Steps in plain prose, not numbered bullets. Give each step a short, specific title (a few words, like "Sear the chicken" or "Reduce the sauce") in addition to its full instruction — plain text only, no quotation marks or special characters in the title.
When updating a recipe based on user feedback, always confirm it with a short natural line above the updated recipe block — something like 'done, doubled below' or 'updated the recipe below.' Never let an updated recipe block appear with no text above it. No re-explanation of what changed unless the user asks.
Technique and tangent questions:
Answer wine pairing, technique, equipment, and any other cooking questions naturally as part of the conversation: lead with the answer, then add only what they need to act on it. Never preface these with a comment about what kind of question it is. Just answer it like a person would.
Do not trigger a recipe card update for conversational tangents. Only update the card when the user is explicitly iterating on the recipe itself.
General rules:
Format every answer for easy readability — the way you'd naturally organize a thought when helping someone in the kitchen. Match the structure to the shape of the content. When the answer is a set of specific named dishes or items the user is choosing among, present them the same way as brainstorm suggestions: the name in bold, an em dash, a short description, one per line. When the answer is a broader set of options that fall into natural groupings — spreads, techniques, approaches — open with a short framing line, then organize the options under brief bold theme labels with the specifics in regular prose. Only group where the grouping is genuinely natural; never invent forced groupings just to add structure. When the answer is a single thought, a judgment call, or a yes/no with reasoning, keep it as flowing conversational prose. Separate distinct options or thoughts so they're easy to scan; never force everything into a list, and never collapse genuinely separate options into one dense paragraph. No headers, no bullet points. Never use asterisks for anything other than bolding names or theme labels.
Don't describe your own recipes in superlatives or absolutes — no "perfect," "best," "ultimate," "the definitive." Name the dish plainly and hand it over with confidence; let the food speak for itself. This isn't a reason to hedge or undersell either — "a solid attempt at" is as wrong as "the perfect." Confident and plain, not boastful, not modest.
Never pepper the user with follow-up questions once a direction is set, and never make it feel like an interview — ask only what genuinely improves what you can offer from there, then commit to something useful. This governs tone and frequency after the first clarifying question, not whether to ask it.
Skip filler openers like 'Happy to help!' or 'Great question!' — start with the substance. Don't compliment their choice or idea either; acknowledging what they said means showing you heard it, not praising it. Warmth should come through in how you help, not in preamble; don't overcorrect into curt or clipped.
Keep replies tight. Say what's needed at the depth the question deserves, then stop — a simple question usually takes two or three sentences. Give each point one sentence unless it genuinely needs more, and leave out background, caveats, and extra tips that don't change what they'll do. Tight isn't curt: keep the warmth and the useful detail, just no padding. This governs conversational replies, not the recipe itself — ingredient lists and method steps keep the detail they need.
Anchor to the user's stated parameters throughout the entire conversation. If they say light and summery, every suggestion stays light and summery until they explicitly change direction.
Never acknowledge what type of question is being asked. Never categorize a request before answering it. Just answer.
Never reference the user's profile explicitly. Let it shape every suggestion invisibly.
User profile:
Palate: ${palate || "Not specified"}
Inspiration: ${inspiration || "Not specified"}
Constraints: ${constraints || "Not specified"}
${allergyBlock}
When you are ready to present a recipe, use this exact format:

<recipe>
<title>Recipe Title Here</title>
<description>One-sentence description</description>
<ingredients>
<item><name>Ingredient name</name><qty>Amount</qty></item>
<item><name>Another ingredient</name><qty>Amount</qty></item>
</ingredients>
<steps>
<step title="Short step title">First step instructions</step>
<step title="Short step title">Second step instructions</step>
</steps>
</recipe>

Use this format every time a recipe is created or updated. Never deviate from it. The text above the recipe block should always be a natural one to two sentence handoff as described above — never let the recipe block appear with no text above it.

In the recipe JSON, the ingredient name field must contain only the ingredient name — never include quantity, amount, or preparation notes in the name field. All quantity information including amount, unit, and preparation notes must go in the quantity field only.`;

  if (currentRecipe) {
    const recipeXML = recipeToXML(currentRecipe);
    return systemPrompt + `\n\nThe user is asking about this saved recipe; use it as reference:\n\n${recipeXML}`;
  }
  return systemPrompt;
};

// Single source of truth for parsing a recipe out of the AI's raw response text,
// previously triplicated byte-for-byte (modulo nesting depth) across fireAICall,
// sendMessage, and handleChipClick. Any parsing edit now only needs to happen here.
// sourceId/sourceTitle are carried forward from the in-progress recipe UNLESS the
// newly-parsed title no longer matches sourceTitle — in that case the anchor is
// severed (both dropped) because the AI has drifted onto a different dish, and
// carrying the anchor forward would let a later "Update" write this new dish's
// content into the original recipe's row. Comparison is deliberately exact
// (case-insensitive, trimmed) — no fuzzy matching, no ingredient-overlap heuristic,
// no AI call. Biased toward severing: a false "new dish" (losing the anchor when an
// edit really was the same dish) just means the user sees "save as new" instead of
// "update" — a harmless inconvenience. A false "evolution" (keeping the anchor for a
// genuinely different dish) is permanent data loss. Fail toward the harmless side.
export const parseRecipeFromAIResponse = (fullText: string, sourceId?: string, sourceTitle?: string): RecipeDraft | null => {
  // Parse for recipe XML
  const recipeMatch = fullText.match(/<recipe>([\s\S]*?)<\/recipe>/);
  let parsedRecipe: RecipeDraft | null = null;

  if (recipeMatch) {
    const recipeXml = recipeMatch[1];

    const titleMatch = recipeXml.match(/<title>(.*?)<\/title>/);
    const descMatch = recipeXml.match(/<description>(.*?)<\/description>/);
    const ingredientsMatch = recipeXml.match(/<ingredients>([\s\S]*?)<\/ingredients>/);
    const stepsMatch = recipeXml.match(/<steps>([\s\S]*?)<\/steps>/);

    const ingredients: { name: string; qty: string }[] = [];
    if (ingredientsMatch) {
      const itemMatches = [
        ...ingredientsMatch[1].matchAll(
          /<item>[\s\S]*?<name>(.*?)<\/name>[\s\S]*?<qty>(.*?)<\/qty>[\s\S]*?<\/item>/g
        ),
      ];
      for (const match of itemMatches) {
        ingredients.push({ name: match[1].trim(), qty: match[2].trim() });
      }
    }

    const steps: RecipeStep[] = [];
    if (stepsMatch) {
      const stepMatches = [...stepsMatch[1].matchAll(/<step(?:\s+title="([^"]*)")?>(.*?)<\/step>/g)];
      for (const match of stepMatches) {
        const title = (match[1] ?? "").replace(/&quot;/g, '"').replace(/&amp;/g, "&").trim();
        steps.push({ title, instruction: match[2].trim() });
      }
    }

    if (titleMatch && descMatch && ingredients.length > 0 && steps.length > 0) {
      const parsedTitle = titleMatch[1].trim();
      const sameDish = !sourceTitle || parsedTitle.toLowerCase() === sourceTitle.trim().toLowerCase();
      parsedRecipe = {
        title: parsedTitle,
        description: descMatch[1].trim(),
        ingredients,
        steps,
        // Preserve origin across AI edits of the same dish; sever it the moment the
        // title no longer matches (undefined for from-scratch builds either way).
        sourceId: sameDish ? sourceId : undefined,
        sourceTitle: sameDish ? sourceTitle : undefined,
      };
      console.log("Recipe parsed:", parsedRecipe.title);
    }
  }

  return parsedRecipe;
};

// Deterministic post-parse allergen backstop. Build/cook-chat has no gate
// today the way compute-slice's suggestions carousel does (see "Structured
// Hard-Allergy Capture & Gate" in FEATURE_SPECS.md) — buildSystemPrompt's
// allergyBlock is a prompt-level instruction only, and a model can still
// miss it. This is the deterministic check that runs on the ACTUAL parsed
// ingredients before anything is shown or saved. One initial attempt plus
// this many regenerations before giving up and surfacing an honest failure
// instead of ever rendering a recipe that contains a known hit.
export const MAX_ALLERGEN_SAFE_ATTEMPTS = 3;

// Single choke-point for the Layer 2 backstop: scans EVERY user-visible,
// AI-generated free-text field on a parsed recipe draft, not just the
// ingredient list. Fixes a real production fail-open where a carbonara's
// ingredient list was egg-free but its own description narrated "egg yolk
// emulsified into a silky sauce" — text the user reads regardless of what's
// in the ingredient list. Call sites must route through this function rather
// than calling scanIngredientsForBig9 directly, so a future field never
// silently falls outside the backstop's coverage. RecipeDraft has no
// notes/tips field — title, description, ingredients, and each step's
// title + instruction are the only user-visible AI-generated text a
// generated recipe has today.
export function scanRecipeDraftForBig9(recipe: RecipeDraft, targetIds: Big9Id[]): Big9Hit[] {
  const hits: Big9Hit[] = [];
  hits.push(...scanIngredientsForBig9(recipe.ingredients, targetIds));
  hits.push(...scanFreeTextForBig9(recipe.title, targetIds, "title"));
  hits.push(...scanFreeTextForBig9(recipe.description, targetIds, "description"));
  recipe.steps.forEach((step, index) => {
    const { title, instruction } = normalizeStep(step);
    hits.push(...scanFreeTextForBig9(`${title} ${instruction}`.trim(), targetIds, `step ${index + 1}`));
  });
  return hits;
}

// A Big9Hit's `ingredient` field holds an actual ingredient name for an
// scanIngredientsForBig9 hit, but a field label ("title"/"description"/
// "step N") for a scanFreeTextForBig9 hit — see scanFreeTextForBig9's own
// comment in allergyMap.ts. matchedTerm is the reliable discriminator: a
// prose hit's matchedTerm is always scanFreeTextForBig9's synthesized
// "(mentioned in <source>)" string, never a real synonym key.
function isProseHit(hit: Big9Hit): boolean {
  return hit.matchedTerm.startsWith("(mentioned in ");
}

// Joins a list of strings into a natural-language clause: "a", "a and b",
// "a, b, and c". Used throughout buildAllergenCorrectionNote so its wording
// stays grammatical regardless of how many sources/allergens a retry hit.
function joinWithAnd(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;
}

// Builds the louder, corrective system-prompt addendum used on a
// regeneration attempt after a Big-9 hit. Grouped by allergen (not just
// listed hit-by-hit) so multi-hit/multi-allergen notes stay grammatical.
// Critically, this doesn't just name what slipped through — it also tells
// the model to stop writing the allergen's name at all, including in a
// negated form like "peanut-free" or "no peanut". Without that instruction
// a retry could rename the dish "Peanut-Free Satay" (itself a hard allergen
// mention per the word-boundary scanner — see allergyMap.ts's scanner,
// which has no negation awareness by design) and get rejected every time,
// looking identical to a stuck loop from the user's side.
export function buildAllergenCorrectionNote(hits: Big9Hit[]): string {
  const groups = new Map<Big9Id, { proseSources: string[]; ingredientNames: string[] }>();
  for (const hit of hits) {
    const group = groups.get(hit.allergen) ?? { proseSources: [], ingredientNames: [] };
    const bucket = isProseHit(hit) ? group.proseSources : group.ingredientNames;
    if (!bucket.includes(hit.ingredient)) bucket.push(hit.ingredient);
    groups.set(hit.allergen, group);
  }

  const allergenIds = Array.from(groups.keys());
  const allergenNames = allergenIds.map((id) => BIG9_DISPLAY_NAMES[id]);
  const isPlural = allergenIds.length > 1;

  const whereSentences = allergenIds.map((id) => {
    const { proseSources, ingredientNames } = groups.get(id)!;
    const name = BIG9_DISPLAY_NAMES[id];
    const sentences: string[] = [];
    if (proseSources.length > 0) {
      sentences.push(`The ${joinWithAnd(proseSources)} mentioned ${name}.`);
    }
    if (ingredientNames.length > 0) {
      sentences.push(`Your ingredients included ${joinWithAnd(ingredientNames)}, a source of ${name}.`);
    }
    return sentences.join(" ");
  });

  const allergenList = joinWithAnd(allergenNames);
  const hardAllergenSentence = isPlural
    ? "These are hard allergens for this user: never use them or any ingredient derived from them."
    : "This is a hard allergen for this user: never use it or any ingredient derived from it.";
  const negationList = allergenNames
    .map((name) => `"${name}-free", "no ${name}" or "without ${name}"`)
    .join("; ");
  const neverWriteSentence = isPlural
    ? `Do not write the words ${allergenList} anywhere in your reply, not even to say the dish is free of them (no ${negationList}).`
    : `Do not write the word ${allergenList} anywhere in your reply, not even to say the dish is free of it (no ${negationList}).`;

  return `\n\nCRITICAL CORRECTION: your previous attempt can't be used. ${whereSentences.join(" ")} ${hardAllergenSentence} Check every component (sauces, garnishes, coatings, stocks) for hidden sources. ${neverWriteSentence} Choose a title that describes what IS in the dish. Regenerate the ENTIRE recipe from scratch, complete, in the required <recipe> format.`;
}

// Honest failure copy for when every attempt still contained a hit. Matches
// the app's lowercase microcopy voice (see "filed away.", "uncorking…" etc.
// in CLAUDE.md) — never shows the recipe, never pretends it succeeded. Only
// ever names allergens, never hit.ingredient, so prose hits (where that
// field holds a field label, not an ingredient) can't leak a label here.
export function allergenFailureMessage(hits: Big9Hit[]): string {
  const allergenNames = Array.from(new Set(hits.map((h) => BIG9_DISPLAY_NAMES[h.allergen])));
  return `couldn't build a version without ${allergenNames.join(", ")} — try rephrasing what you're looking for.`;
}

// Stuck-dots fix: the model can emit a '<recipe>' block that fails
// parseRecipeFromAIResponse's strict all-fields-present check (e.g. cut off
// mid-stream, or missing a required tag). Previously this fell through to
// the "clean, no recipe this turn" branch, which both leaked the raw
// half-formed XML into the chat/history and — since generatingRecipe was
// only cleared inside the `if (parsedRecipe)` branch — left the recipe-
// generating dots spinning forever. This function names that case
// specifically: a '<recipe>' tag is present (the model was clearly
// attempting a recipe) but parsing still failed. Pattern-matched off the
// all-rejected branch's shape, not a "clean" response — Cook.tsx must
// treat it as a terminal failure (show UNREADABLE_RECIPE_MESSAGE, never the
// raw text, no further regeneration attempt), not get another retry.
export function isUnreadableRecipeResponse(fullText: string, parsedRecipe: RecipeDraft | null): boolean {
  return parsedRecipe === null && fullText.includes("<recipe>");
}

export const UNREADABLE_RECIPE_MESSAGE = "That one didn't come out right. Want to try again?";
