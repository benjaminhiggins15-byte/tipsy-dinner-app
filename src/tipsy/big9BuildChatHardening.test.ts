// Re-proof of Build 4's allergy-hardening path (see "Build/Cook-Chat Allergy
// Hardening" in FEATURE_SPECS.md) for the 2026-09-23 gate-fingerprint
// session's merge gate. The original 40-case adversarial suite that proved
// this path was NEVER COMMITTED to the repo — flagged for full
// reconstruction as a follow-up (see end-of-session log). This file is a
// focused re-proof, not that suite: it covers only the allergies shapes THIS
// session's new write paths (Profile edit add/forced-edit/box-failure/clear)
// actually produce, plus the historical fail-open cases from Build 4's own
// FEATURE_SPECS section, run against the REAL functions — no reimplementation.
//
// scanRecipeDraftForBig9 lives in App.tsx and was not exported (App.tsx had
// no test file, since it's a page-level component module, not previously a
// test target). Confirmed importable as-is under Bun (App.tsx already
// exports buildSystemPrompt/parseRecipeFromAIResponse/recipeToXML for this
// same reason) — the only change made was adding `export` to
// scanRecipeDraftForBig9's existing declaration, zero behavior change.
//
// Run with: bun run src/tipsy/big9BuildChatHardening.test.ts

import {
  scanRecipeDraftForBig9,
  parseRecipeFromAIResponse,
  isUnreadableRecipeResponse,
  buildAllergenCorrectionNote,
  allergenFailureMessage,
  UNREADABLE_RECIPE_MESSAGE,
} from "./aiPrompt";
import { effectiveAllergensForScan, type StructuredAllergies, type Big9Hit, type Big9Id } from "./allergyMap";

let pass = 0;
let fail = 0;

function check(description: string, condition: boolean) {
  console.log(`${condition ? "✓ PASS" : "✗ FAIL"} | ${description}`);
  if (condition) pass += 1;
  else fail += 1;
}

type Ing = { name: string; qty: string };
function ing(name: string, qty = ""): Ing {
  return { name, qty };
}

function draft(overrides: {
  title?: string;
  description?: string;
  ingredients?: Ing[];
  steps?: string[];
}) {
  return {
    title: overrides.title ?? "Clean Roast Chicken",
    description: overrides.description ?? "A simple weeknight roast chicken with lemon and herbs.",
    ingredients: overrides.ingredients ?? [ing("chicken"), ing("lemon"), ing("olive oil"), ing("thyme")],
    steps: (overrides.steps ?? ["Preheat oven.", "Roast chicken with lemon and thyme until done."]).map(
      (instruction) => ({ title: "Step", instruction })
    ),
  };
}

function scan(allergies: StructuredAllergies | null | undefined, recipe: ReturnType<typeof draft>): Big9Hit[] {
  const targetIds = effectiveAllergensForScan(allergies);
  return scanRecipeDraftForBig9(recipe, targetIds);
}

function main() {
  console.log("=".repeat(80));
  console.log("BUILD/COOK-CHAT ALLERGY HARDENING RE-PROOF (real functions)");
  console.log("=".repeat(80));
  console.log();

  // --- (1) THIS SESSION'S NEW WRITE-PATH SHAPES -----------------------------

  {
    const allergies: StructuredAllergies = { big9: ["peanut", "shellfish", "sesame"], other: ["rabbit"] };
    const hits = scan(allergies, draft({ ingredients: [ing("chicken"), ing("tahini sauce")] }));
    check(
      "Profile edit add {peanut,shellfish,sesame}/{rabbit} — sesame (tahini) in ingredients caught",
      hits.some((h) => h.allergen === "sesame")
    );
  }

  {
    const allergies: StructuredAllergies = { big9: ["peanut", "shellfish", "sesame"], other: ["rabbit"] };
    const hits = scan(
      allergies,
      draft({ description: "A coastal stew finished with a handful of shrimp for brininess." })
    );
    check(
      "Profile edit add {peanut,shellfish,sesame}/{rabbit} — shrimp only in description caught",
      hits.some((h) => h.allergen === "shellfish" && h.ingredient === "description")
    );
  }

  {
    const allergies: StructuredAllergies = { big9: ["peanut", "shellfish", "sesame"], other: ["rabbit"] };
    const hits = scan(allergies, draft({}));
    check("Profile edit add {peanut,shellfish,sesame}/{rabbit} — clean draft passes", hits.length === 0);
  }

  {
    const allergies: StructuredAllergies = { big9: ["shellfish"], other: [] };
    const hits = scan(allergies, draft({ ingredients: [ing("crab meat"), ing("butter")] }));
    check(
      'Forced-allergy edit {shellfish}/{} (from "shellfish doesn\'t really agree with me") — shellfish draft caught',
      hits.some((h) => h.allergen === "shellfish")
    );
  }

  {
    const allergies: StructuredAllergies = { big9: [], other: ["peanuts and shrimp"], unparsed: true };
    const hits = scan(allergies, draft({ ingredients: [ing("peanut butter"), ing("bread")] }));
    check(
      'Allergy box edit failure {big9:[],other:["peanuts and shrimp"],unparsed:true} — peanut draft caught via unparsed backstop',
      hits.some((h) => h.allergen === "peanut")
    );
  }

  {
    const allergies: StructuredAllergies = { big9: [], other: ["peanuts and shrimp"], unparsed: true };
    const hits = scan(allergies, draft({ ingredients: [ing("shrimp"), ing("garlic")] }));
    check(
      'Allergy box edit failure {big9:[],other:["peanuts and shrimp"],unparsed:true} — shellfish draft ALSO caught via unparsed backstop',
      hits.some((h) => h.allergen === "shellfish")
    );
  }

  {
    const allergies: StructuredAllergies = { big9: [], other: [] };
    const hits = scan(allergies, draft({ ingredients: [ing("peanut butter"), ing("bread")] }));
    check("Allergy box cleared {big9:[],other:[]} — peanut draft passes (confirmed-empty, no gating)", hits.length === 0);
  }

  // --- (2) HISTORICAL FAIL-OPEN RE-PROOFS ------------------------------------

  {
    const hits = scan(null, draft({ ingredients: [ing("egg"), ing("flour")] }));
    check("NULL allergies -> all nine scanned: egg draft caught", hits.some((h) => h.allergen === "egg"));
  }

  {
    const allergies: StructuredAllergies = { big9: ["egg"], other: [] };
    const hits = scan(
      allergies,
      draft({
        ingredients: [ing("pasta"), ing("bacon"), ing("black pepper")],
        description: "A carbonara finished with egg yolk emulsified into a silky sauce.",
      })
    );
    check(
      "egg-allergic user, clean ingredients, but description says 'egg yolk' -> caught",
      hits.some((h) => h.allergen === "egg" && h.ingredient === "description")
    );
  }

  {
    const allergies: StructuredAllergies = { big9: ["egg"], other: [] };
    const hits = scan(
      allergies,
      draft({
        title: "Classic Egg Salad Sandwich",
        description: "A simple lunch sandwich.",
        ingredients: [ing("bread"), ing("mayonnaise-free spread")],
      })
    );
    check(
      "allergen only in title -> caught",
      hits.some((h) => h.allergen === "egg" && h.ingredient === "title")
    );
  }

  {
    const allergies: StructuredAllergies = { big9: ["egg"], other: [] };
    const hits = scan(
      allergies,
      draft({
        ingredients: [ing("bread"), ing("butter")],
        steps: ["Toast the bread.", "Brush with a beaten egg wash before the final bake."],
      })
    );
    check(
      "allergen only in step text -> caught",
      hits.some((h) => h.allergen === "egg" && h.ingredient === "step 2")
    );
  }

  {
    const allergies: StructuredAllergies = { big9: ["egg"], other: [] };
    const hits = scan(allergies, draft({ ingredients: [ing("mayo"), ing("celery"), ing("chicken")] }));
    check(
      "hidden carrier (mayo -> egg) caught",
      hits.some((h) => h.allergen === "egg" && h.matchedTerm === "mayo")
    );
  }

  // --- (3) STUCK-DOTS FIX: UNREADABLE-RECIPE DETECTION ----------------------

  {
    const fullText = `Here you go!

<recipe>
<title>Peanut-Free Satay</title>
<description>A rich peanut-free satay sauce.</description>
</recipe>`;
    const parsed = parseRecipeFromAIResponse(fullText);
    check("unparseable recipe fixture actually parses to null (sanity check)", parsed === null);
    check(
      "'<recipe>' present but unparseable -> treated as unreadable",
      isUnreadableRecipeResponse(fullText, parsed) === true
    );
  }

  {
    const fullText =
      "Peanut sauce usually gets its depth from a mix of peanut butter, lime, and fish sauce — want me to walk through a version?";
    const parsed = parseRecipeFromAIResponse(fullText);
    check("ordinary-chat fixture has no '<recipe>' tag", !fullText.includes("<recipe>"));
    check(
      "ordinary chat with no '<recipe>' -> NOT treated as unreadable",
      isUnreadableRecipeResponse(fullText, parsed) === false
    );
  }

  {
    const fullText = `Here's a clean version!

<recipe>
<title>Clean Peanut-Free Satay Sauce</title>
<description>A rich, nutty-tasting satay sauce made without any peanut.</description>
<ingredients>
<item><name>coconut milk</name><qty>1 cup</qty></item>
<item><name>soy sauce</name><qty>2 tbsp</qty></item>
</ingredients>
<steps>
<step title="Combine">Whisk the coconut milk and soy sauce together in a saucepan.</step>
<step title="Simmer">Simmer over low heat until slightly thickened.</step>
</steps>
</recipe>`;
    const parsed = parseRecipeFromAIResponse(fullText);
    check("valid-recipe fixture actually parses (sanity check)", parsed !== null);
    check(
      "valid recipe -> NOT treated as unreadable",
      isUnreadableRecipeResponse(fullText, parsed) === false
    );
  }

  // --- (4) RETRY-NOTE / FAILURE-MESSAGE WORDING -----------------------------

  {
    const proseHits: Big9Hit[] = [
      { allergen: "peanut", ingredient: "title", matchedTerm: "(mentioned in title)" },
      { allergen: "egg", ingredient: "description", matchedTerm: "(mentioned in description)" },
      { allergen: "shellfish", ingredient: "step 2", matchedTerm: "(mentioned in step 2)" },
    ];
    const note = buildAllergenCorrectionNote(proseHits);
    check(
      "retry note for prose hits never presents 'title' as an ingredient (no 'title (contains')",
      !/title\s*\(contains/i.test(note)
    );
    check(
      "retry note for prose hits never presents 'description' as an ingredient",
      !/description\s*\(contains/i.test(note)
    );
    check(
      "retry note for prose hits never presents 'step N' as an ingredient",
      !/step\s*\d+\s*\(contains/i.test(note)
    );
    check("retry note for prose hits still names peanut", /peanut/i.test(note));
    check("retry note for prose hits still names egg", /egg/i.test(note));
    check("retry note for prose hits still names shellfish", /shellfish/i.test(note));

    const failureMsg = allergenFailureMessage(proseHits);
    check(
      "failure message for prose hits never presents 'title'/'description'/'step N' as an ingredient",
      !/title\s*\(contains/i.test(failureMsg) &&
        !/description\s*\(contains/i.test(failureMsg) &&
        !/step\s*\d+\s*\(contains/i.test(failureMsg)
    );
    check(
      "failure message for prose hits names the allergens",
      /peanut/i.test(failureMsg) && /egg/i.test(failureMsg) && /shellfish/i.test(failureMsg)
    );
  }

  {
    const ingredientHits: Big9Hit[] = [
      { allergen: "peanut", ingredient: "crushed peanuts", matchedTerm: "peanut" },
    ];
    const note = buildAllergenCorrectionNote(ingredientHits);
    check(
      "retry note for a real ingredient hit still names the ingredient and allergen",
      note.includes("crushed peanuts") && /peanut/i.test(note)
    );

    const failureMsg = allergenFailureMessage(ingredientHits);
    check(
      "failure message for a real ingredient hit still names the allergen",
      /peanut/i.test(failureMsg)
    );
  }

  // --- (4b) RETRY NOTE MUST TELL THE AI TO STOP NAMING THE ALLERGEN ---------
  // (regression for: "your previous attempt included the title mentioned
  // peanut, the description mentioned peanut" — ungrammatical, and never
  // told the AI to stop writing "peanut-free"/"no peanut", so a retry could
  // rename the dish "Peanut-Free Satay" and be rejected again forever)

  function checksDoNotWriteWord(note: string, allergen: string) {
    return (
      new RegExp(`do not write the words?\\s+.*\\b${allergen}\\b`, "i").test(note) &&
      note.includes(`"${allergen}-free"`) &&
      note.includes(`"no ${allergen}"`) &&
      note.includes(`"without ${allergen}"`)
    );
  }

  {
    // title + description hit, single allergen
    const hits: Big9Hit[] = [
      { allergen: "peanut", ingredient: "title", matchedTerm: "(mentioned in title)" },
      { allergen: "peanut", ingredient: "description", matchedTerm: "(mentioned in description)" },
    ];
    const note = buildAllergenCorrectionNote(hits);
    check(
      "prose hit (title+description): note no longer contains 'included the title mentioned'",
      !note.includes("included the title mentioned")
    );
    check(
      "prose hit (title+description): note tells the AI not to write 'peanut', including the '-free'/'no'/'without' forms",
      checksDoNotWriteWord(note, "peanut")
    );
    check(
      "prose hit (title+description): note still says the allergen/derived ingredients must never be used",
      /derived from/i.test(note)
    );
    check(
      "prose hit (title+description): note still says to check sauces, garnishes, coatings, stocks",
      /sauces/i.test(note) && /garnishes/i.test(note) && /coatings/i.test(note) && /stocks/i.test(note)
    );
    check(
      "prose hit (title+description): note asks for the complete recipe in the required <recipe> format",
      /complete/i.test(note) && note.includes("<recipe>")
    );
  }

  {
    // ingredient-only hit, single allergen
    const hits: Big9Hit[] = [{ allergen: "peanut", ingredient: "crushed peanuts", matchedTerm: "peanut" }];
    const note = buildAllergenCorrectionNote(hits);
    check(
      "ingredient hit: note still names the offending ingredient",
      note.includes("crushed peanuts")
    );
    check(
      "ingredient hit: note tells the AI not to write 'peanut', including the '-free'/'no'/'without' forms",
      checksDoNotWriteWord(note, "peanut")
    );
    check(
      "ingredient hit: note asks for the complete recipe in the required <recipe> format",
      /complete/i.test(note) && note.includes("<recipe>")
    );
  }

  {
    // mixed hit: a prose hit and an ingredient hit, two different allergens
    const hits: Big9Hit[] = [
      { allergen: "peanut", ingredient: "title", matchedTerm: "(mentioned in title)" },
      { allergen: "egg", ingredient: "mayo", matchedTerm: "egg" },
    ];
    const note = buildAllergenCorrectionNote(hits);
    check("mixed hit: note still names the offending ingredient (mayo)", note.includes("mayo"));
    check(
      "mixed hit: note tells the AI not to write 'peanut', including the '-free'/'no'/'without' forms",
      checksDoNotWriteWord(note, "peanut")
    );
    check(
      "mixed hit: note tells the AI not to write 'egg', including the '-free'/'no'/'without' forms",
      checksDoNotWriteWord(note, "egg")
    );
    check(
      "mixed hit: note asks for the complete recipe in the required <recipe> format",
      /complete/i.test(note) && note.includes("<recipe>")
    );
  }

  // --- (5) PEANUT-ALLERGY GUARD TESTS (detection behavior must be byte-identical) --

  {
    const allergies: StructuredAllergies = { big9: ["peanut"], other: [] };
    const hits = scan(allergies, draft({ title: "Gluten-Free Peanut Sauce" }));
    check(
      "guard: 'Gluten-Free Peanut Sauce' title still flags peanut (no '-free' exemption added)",
      hits.some((h) => h.allergen === "peanut" && h.ingredient === "title")
    );
  }

  {
    const allergies: StructuredAllergies = { big9: ["peanut"], other: [] };
    const hits = scan(
      allergies,
      draft({
        title: "Peanut-Free Satay",
        steps: ["Toast the rice.", "Fold in crushed peanuts for crunch."],
      })
    );
    check(
      "guard: 'Peanut-Free Satay' title with crushed peanuts in a step still flags peanut from the step (no '-free' exemption added)",
      hits.some((h) => h.allergen === "peanut" && h.ingredient === "step 2")
    );
  }

  {
    const allergies: StructuredAllergies = { big9: ["peanut"], other: [] };
    const hits = scan(allergies, draft({ ingredients: [ing("peanuts"), ing("rice noodles")] }));
    check(
      "guard: peanuts in ingredients under a clean title still flags peanut on the ingredient",
      hits.some((h) => h.allergen === "peanut" && h.ingredient === "peanuts")
    );
  }

  console.log();
  console.log("=".repeat(80));
  console.log(`SUMMARY: ${pass} passed, ${fail} failed out of ${pass + fail}`);
  console.log("=".repeat(80));

  if (fail > 0) process.exit(1);
}

main();
