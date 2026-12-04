// Data: allergy/dislike constraints parsing, composition, and display.
// SAFETY-CRITICAL — see Structured Hard-Allergy Capture & Gate and
// Gate Fingerprint, Profile Allergy UI & Deterministic Confirmation in
// FEATURE_SPECS.md.

import { isAccountDeletionInFlight } from '../../lib/events';
import { mapAllergyItems, type StructuredAllergies } from '../allergyMap';
import { getAccessToken, getCurrentUserId, parseSSEStream, withTimeout } from './shared';

// Composes the constraints field into two severity-labeled sections so the
// downstream system (buildSystemPrompt, taste profile generation) can act on
// allergy vs. dislike with different weight. Safety-biased: ambiguous items
// (unclear whether allergy or preference) are instructed into the ALLERGY
// bucket, never the reverse — a false allergy flag is a harmless
// over-caution, a missed one is a real risk. Same fail-quiet discipline as
// generateTasteProfile: never throws, returns null on any failure so the
// caller falls back to writing the user's raw answer text.
const NO_GOS_PARSE_SYSTEM_PROMPT = (answer: string) => `You are composing a structured constraints record from a new user's free-text answer about allergies and dislikes, for a cooking app that will use this to avoid unsafe or unwanted ingredients.

Output EXACTLY two lines, in this exact format, nothing else — no preamble, no explanation:
ALLERGY (hard, never serve): <items, comma-separated, or the word None>
DISLIKES (prefer to avoid): <items, comma-separated, or the word None>

Rules:
- An allergy is anything the user frames as something they cannot eat, are allergic to, or must avoid entirely (including named diets like "vegetarian" or "no pork").
- A dislike is anything the user frames as merely not enjoying or preferring not to have.
- If it is AMBIGUOUS which bucket an item belongs in, put it in ALLERGY — never guess toward the less safe bucket.
- Do NOT invent any item the user did not mention.
- If the user named nothing for a bucket, write the word None for that line — never omit a line.
- Read intent through obvious typos silently; do not comment on them.

USER'S ANSWER: ${answer}`;

export async function parseNoGosAnswer(answer: string): Promise<string | null> {
  if (isAccountDeletionInFlight()) return null;
  try {
    const accessToken = await getAccessToken();
    if (!accessToken) throw new Error("No active session");

    const userId = await getCurrentUserId();

    const response = await fetch(
      "https://xzpmmthreeyscidhwriv.supabase.co/functions/v1/ai-chat",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          messages: [{ role: "user", content: "Compose the constraints record now." }],
          systemPrompt: NO_GOS_PARSE_SYSTEM_PROMPT(answer),
          call_type: "constraints-parse",
          user_id: userId,
        }),
      }
    );

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Edge Function error: ${errorText}`);
    }

    let fullText = "";
    for await (const chunk of parseSSEStream(response)) {
      if (chunk.type === "content_block_delta" && chunk.delta?.type === "text_delta") {
        fullText += chunk.delta.text;
      }
    }

    const trimmed = fullText.trim();
    return trimmed || null;
  } catch (error) {
    console.error("No-gos parsing failed:", error);
    return null;
  }
}

// Strict, non-AI validator for parseNoGosAnswer's output. The model is asked
// for an exact two-line format but compliance isn't guaranteed — this is the
// gate that decides whether its output is trustworthy enough to store, or
// whether the caller should fall back to the user's raw typed answer
// instead. Deliberately strict (exact prefixes, non-empty content) rather
// than lenient: a malformed composed string stored as "the constraints" is
// worse than falling back to the user's own words, which are always safe to
// store verbatim.
const ALLERGY_LINE_PREFIX = "ALLERGY (hard, never serve):";
const DISLIKES_LINE_PREFIX = "DISLIKES (prefer to avoid):";

interface ComposedConstraintsDetail {
  // The two lines rejoined — byte-identical to what parseComposedConstraints
  // has always returned. This is what gets written to profiles.constraints.
  composedText: string;
  // Just the ALLERGY line's content (e.g. "shellfish, tree nuts" or "None"),
  // broken out so callers can run it through the Big-9 code map without
  // re-deriving the prefix-slicing logic themselves.
  allergyContent: string;
  // Just the DISLIKES line's content, same shape as allergyContent above —
  // added for the onboarding confirmation-message builder (Piece 2), which
  // needs the user's own dislike terms verbatim.
  dislikesContent: string;
}

function parseComposedConstraintsDetailed(rawText: string): ComposedConstraintsDetail | null {
  const lines = rawText.split("\n").map((l) => l.trim()).filter(Boolean);
  if (lines.length !== 2) return null;
  const [allergyLine, dislikesLine] = lines;
  if (!allergyLine.startsWith(ALLERGY_LINE_PREFIX)) return null;
  if (!dislikesLine.startsWith(DISLIKES_LINE_PREFIX)) return null;
  const allergyContent = allergyLine.slice(ALLERGY_LINE_PREFIX.length).trim();
  const dislikesContent = dislikesLine.slice(DISLIKES_LINE_PREFIX.length).trim();
  if (!allergyContent || !dislikesContent) return null;
  return { composedText: `${allergyLine}\n${dislikesLine}`, allergyContent, dislikesContent };
}

// Turns a raw ALLERGY/DISLIKES line's content (e.g. "shellfish, tree nuts" or
// "None") into a display-ready list of the user's own terms, in the order
// they gave them. Shared by the onboarding confirmation-message builder
// (Piece 2) so its item lists are byte-derived from the same content
// mapAllergyItems itself splits on — never a second, drifting split.
export function splitConstraintItems(content: string): string[] {
  const trimmed = content.trim();
  if (!trimmed || trimmed.toLowerCase() === "none") return [];
  return trimmed.split(",").map((s) => s.trim()).filter(Boolean);
}

export function parseComposedConstraints(rawText: string): string | null {
  return parseComposedConstraintsDetailed(rawText)?.composedText ?? null;
}

// Bounded wait for the constraints parser specifically. Shared ceiling for
// both the onboarding capture call and the Profile constraints-edit call.
export const CONSTRAINTS_PARSE_TIMEOUT_MS = 4000;

// Single shared entry point for turning a free-text allergy/dislikes answer
// into (a) the composed constraints string and (b) the structured Big-9
// allergies record — used by BOTH onboarding capture and the Profile
// constraints edit path, so the two can never drift apart. Fail-closed on
// composer failure: an unparseable answer never produces an empty allergies
// record (empty means "asked, none") — it's marked `unparsed` instead, with
// the raw answer preserved verbatim in `other` so nothing is lost.
export async function composeConstraintsAndAllergies(
  rawAnswer: string,
  timeoutMs: number = CONSTRAINTS_PARSE_TIMEOUT_MS
): Promise<{
  constraintsToWrite: string;
  allergiesToWrite: StructuredAllergies;
  // The user's own allergy/dislike terms, verbatim and in order — additive
  // fields for the onboarding confirmation-message builder (Piece 2). Always
  // [] on the unparsed fallback below, since there is nothing reliably
  // parsed to list. Existing callers (Profile.tsx) destructure only the two
  // fields above and are unaffected.
  allergyItems: string[];
  dislikeItems: string[];
}> {
  const parsePromise = parseNoGosAnswer(rawAnswer).catch((err) => {
    console.error("No-gos parsing failed:", err);
    return null;
  });
  const rawParsed = await withTimeout(parsePromise, timeoutMs);
  const detailed = rawParsed ? parseComposedConstraintsDetailed(rawParsed) : null;

  if (detailed) {
    const { big9, other } = mapAllergyItems(detailed.allergyContent);
    return {
      constraintsToWrite: detailed.composedText,
      allergiesToWrite: { big9, other },
      allergyItems: splitConstraintItems(detailed.allergyContent),
      dislikeItems: splitConstraintItems(detailed.dislikesContent),
    };
  }

  return {
    constraintsToWrite: rawAnswer,
    allergiesToWrite: { big9: [], other: [rawAnswer], unparsed: true },
    allergyItems: [],
    dislikeItems: [],
  };
}

// Read-side counterpart to buildConstraintsString below — turns
// profiles.constraints back into the two display-ready item strings the
// Profile screen's Allergies/Dislikes boxes show. Never returns machine text
// ("ALLERGY (hard, never serve):", "None", etc.) — "None" content on either
// line collapses to "" so the box renders its own light placeholder instead.
// Conservative fallback for anything that isn't the exact two-line format
// (legacy free text, or raw text preserved from a composer failure): the
// whole raw string goes in allergyText and dislikeText stays empty, so an
// unstructured answer reads as "restrict everything" rather than silently
// dropping into the unrestricted dislikes side.
export function splitConstraintsForDisplay(constraints: string | null | undefined): {
  allergyText: string;
  dislikeText: string;
} {
  const raw = (constraints ?? "").trim();
  if (!raw) return { allergyText: "", dislikeText: "" };

  const detailed = parseComposedConstraintsDetailed(raw);
  if (detailed) {
    return {
      allergyText: detailed.allergyContent.toLowerCase() === "none" ? "" : detailed.allergyContent,
      dislikeText: detailed.dislikesContent.toLowerCase() === "none" ? "" : detailed.dislikesContent,
    };
  }
  return { allergyText: raw, dislikeText: "" };
}

// Write-side counterpart to splitConstraintsForDisplay above — rebuilds the
// two-line profiles.constraints string from the Profile screen's current box
// values. An empty box writes its line's "None" content, exactly matching
// what splitConstraintsForDisplay reads back as "".
export function buildConstraintsString(allergyText: string, dislikeText: string): string {
  const allergyContent = allergyText.trim() || "None";
  const dislikeContent = dislikeText.trim() || "None";
  return `${ALLERGY_LINE_PREFIX} ${allergyContent}\n${DISLIKES_LINE_PREFIX} ${dislikeContent}`;
}

// Piece 4's Profile-edit entry point for the Allergies box specifically.
// Whatever the shared composer decides to bucket as a "dislike" is FORCED
// back onto the allergy side here — text typed into the Allergies box must
// never be able to end up excluded from the hard-allergy gate just because
// the composer's own heuristics read its wording as a preference rather than
// a hard allergy (e.g. "shellfish doesn't really agree with me"). An empty
// box is a confirmed-none answer, not a call worth making to the composer.
export async function composeAllergyBoxEdit(
  allergyBoxText: string,
  timeoutMs: number = CONSTRAINTS_PARSE_TIMEOUT_MS
): Promise<StructuredAllergies> {
  const trimmed = allergyBoxText.trim();
  if (!trimmed) return { big9: [], other: [] };

  const composed = await composeConstraintsAndAllergies(trimmed, timeoutMs);
  if (composed.allergiesToWrite.unparsed) {
    return { big9: [], other: [trimmed], unparsed: true };
  }
  const forcedItems = [...composed.allergyItems, ...composed.dislikeItems];
  return mapAllergyItems(forcedItems.join(", "));
}
