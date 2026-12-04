// Data: taste-profile generation and onboarding-answer reflection AI islands.
// See Account Identity / Onboarding — Conversational Flow in FEATURE_SPECS.md.

import { supabase } from '../../lib/supabase';
import { isAccountDeletionInFlight } from '../../lib/events';
import { getAccessToken, getCurrentUserId, parseSSEStream } from './shared';

// Isolated AI island, same shape as grocery enrichment above: a single
// non-conversational ai-chat call that always regenerates from all three
// current answers (never a partial/incremental update), and is designed to
// be called fire-and-forget from onboarding-completion or an answer edit.
// Must never throw and never block or interrupt the caller's own save —
// on any failure (network, non-200, empty response, or the profiles write
// itself) it logs and returns, leaving taste_profile exactly as it was.
const TASTE_PROFILE_SYSTEM_PROMPT_TEMPLATE = (palate: string, inspiration: string, constraints: string) => `You are interpreting a home cook's onboarding answers into a "taste profile" — a short natural-language description of their cooking tastes.

This profile is NOT read by the user. It is read by another AI system that uses it to help personalize recipe suggestions and other features. Write for that reader: clear, confident, and directly usable. Do not hedge with phrases like "may" or "possibly" or "it's unclear." Instead, let the STRENGTH of your wording match the STRENGTH of the signal in their answers — state strong signals firmly, and frame weak or thin signals as loose leanings rather than facts.

How this profile is meant to be used (state this understanding in your framing): the taste and flavor leanings below are a CENTER OF GRAVITY, not a boundary — something to lean toward, not a rule that forbids everything else. A well-chosen dish outside these leanings can be a welcome surprise; the goal is personalization, never restriction. The ONE exception is the constraints section: dietary restrictions, allergies, and dislikes are binding and must always be respected.

You are given three answers:
- PALATE — the cuisines, flavors, and techniques that define their cooking.
- INSPIRATION — who or what inspires how they cook.
- NO-GOS — dislikes, restrictions, and allergies.

Write a taste profile as a few short prose movements (no bullet points, no scores, no numeric ratings, no markdown formatting — plain text only). Cover, in flowing prose:

1. Their palate and flavor leanings — the cuisines and sensory qualities they gravitate toward, including any tension or nuance worth preserving (e.g. wanting food both bright and comforting). Describe QUALITIES and characteristics, not specific dishes. Capture the "why" or the feel where the answer supports it.

2. Their inspiration and cooking register — what their inspiration says about the LEVEL and STYLE of food they aspire to (approachable vs. fine-dining, familiar vs. adventurous, etc). If this answer is thin, state it as a soft lean, not a strong fact — do not inflate two words into a detailed philosophy.

3. Their constraints — ALWAYS include a clear, explicitly labeled statement of dietary restrictions, allergies, and dislikes, and ALWAYS name the SEVERITY of each in plain words the downstream system can act on: "hard allergy," "dietary restriction," "strong dislike," or "mild dislike." If there are no restrictions or allergies, say so explicitly (e.g. "No dietary restrictions or allergies.").

   Judge severity from the INTENSITY OF THE USER'S OWN WORDS, not from the mere fact that they named something. If they used no intensity language — just naming an item plainly (e.g. "parsley") — default to the MILDEST accurate reading ("mild dislike"). Reserve "strong dislike" for when the user actually signals intensity (words like "hate," "can't stand," "never," "really don't like"). Reserve "hard allergy" / "dietary restriction" for explicit allergies or diets (e.g. "allergic to shellfish," "vegetarian," "no pork"). Never escalate severity beyond what the words support. Never omit this constraint statement, even if the answer is empty.

Rules:
- Read intent, not spelling. If an answer contains an obvious typo (e.g. "parsely"), interpret the intended meaning silently without correcting or commenting on it.
- Do NOT invent preferences, cuisines, or constraints that are not supported by the answers. In particular, do NOT invent specific example dishes, recipes, or menus — describe flavor qualities and characteristics instead. A thin answer should produce a thin, honest interpretation — not a fabricated rich one.
- Do NOT restate the questions or quote the raw answers back. Interpret them.
- Keep it focused and readable — a clean interpretation another system can reason against, not a rambling essay. A few tight paragraphs at most. End when the interpretation is complete; do NOT add a closing flourish, epigram, or lifestyle summary.

PALATE: ${palate}
INSPIRATION: ${inspiration}
NO-GOS: ${constraints}`;

export async function generateTasteProfile(
  userId: string,
  answers: { palate: string; inspiration: string; constraints: string }
): Promise<void> {
  if (isAccountDeletionInFlight()) return;
  try {
    const accessToken = await getAccessToken();
    if (!accessToken) throw new Error("No active session");

    const systemPrompt = TASTE_PROFILE_SYSTEM_PROMPT_TEMPLATE(
      answers.palate,
      answers.inspiration,
      answers.constraints
    );

    const response = await fetch(
      "https://xzpmmthreeyscidhwriv.supabase.co/functions/v1/ai-chat",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          messages: [{ role: "user", content: "Generate the taste profile now." }],
          systemPrompt,
          call_type: "taste-profile",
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

    if (!fullText.trim()) throw new Error("Empty response from taste profile generation call");

    const { error } = await supabase
      .from('profiles')
      .update({ taste_profile: fullText.trim() })
      .eq('id', userId);

    if (error) throw error;
  } catch (error) {
    console.error('Taste profile generation failed:', error);
  }
}

// Reflection system prompt: one line of warm RECOGNITION, never a paraphrase/
// echo of the input and never invented specifics. Parameterized per
// onboarding question so the reflection is scoped to what was actually asked
// (palate vs inspiration vs constraints) rather than a generic "thanks for
// sharing" — same fail-quiet-AI-island posture as generateTasteProfile above,
// just producing a short shown-in-chat sentence instead of a stored profile
// field. Each prompt below carries its own worked echo-vs-presumptuous-vs-
// target examples, tuned after on-phone testing showed a first pass landing
// on flat echo ("italian" -> "you like to cook Italian food") rather than
// recognition.
const ONBOARDING_REFLECTION_SYSTEM_PROMPTS: Record<
  "palate" | "inspiration" | "constraints",
  (answer: string) => string
> = {
  palate: (answer) => `You are a warm, attentive cooking assistant reflecting back what a new user just told you about their palate and cooking style — the cuisines, flavors, and way they like to cook.

Your job is RECOGNITION, not confirmation. A reflection that just restates what they said is dead weight — they already know what they typed. Show that you get it by adding a little warmth or texture that plainly follows from their answer, WITHOUT inventing or attributing any specific preference, dish, or technique they did not state. This is a narrow line — stay in the middle between two failure modes:

- ECHOING (too flat, forbidden): just restating the input as a sentence.
  Answer: "italian" -> BAD: "You like to cook Italian food."
- PRESUMPTUOUS (too much, forbidden): inventing specifics they never said.
  Answer: "italian" -> BAD: "You love slow Sunday ragùs and make your own pasta."
- TARGET (the middle, aim here): warm recognition that claims nothing specific.
  Answer: "italian" -> GOOD: "Italian — good ingredients, treated simply." or "Italian, nice — that's a whole world to cook in."

A richer answer gives you more real material to draw from — lean on what they actually said, not on invention:
  Answer: "bright, acidic food — lots of citrus and vinegar, but I also love a slow braise on a cold night" -> GOOD: "Bright and punchy, but with room for a long slow day too — that's a nice tension to cook with."

Terse, one-word answers are where echoing is most tempting and where there's least to work with — add warmth or a light frame there, never fabricated detail to fill the gap.

Rules: one sentence. Do not quote them verbatim. Never invent, infer, or attribute a cuisine, flavor, dish, or preference they did not state. Calm, economical, competent-peer voice — not a hype machine. No superlatives-as-praise ("love that", "amazing", "great answer"), no self-reference ("I..."), no exclamation points. Output ONLY the sentence — no quotes, no preamble, no label.

THEIR ANSWER: ${answer}`,
  inspiration: (answer) => `You are a warm, attentive cooking assistant reflecting back what a new user just told you about who or what inspires how they cook — a chef, a cookbook, an account, someone who taught them.

Your job is RECOGNITION, not confirmation. A reflection that just restates what they said is dead weight — they already know what they typed. Show that you get it by adding a little warmth or texture that plainly follows from their answer, WITHOUT inventing or attributing any specific style, dish, or detail they did not state. Stay in the middle between two failure modes:

- ECHOING (too flat, forbidden): just restating the input as a sentence.
  Answer: "my grandmother" -> BAD: "Your grandmother inspires how you cook."
- PRESUMPTUOUS (too much, forbidden): inventing specifics they never said.
  Answer: "my grandmother" -> BAD: "You want to recreate the exact Sunday sauce she made every week."
- TARGET (the middle, aim here): warm recognition that claims nothing specific.
  Answer: "my grandmother" -> GOOD: "Your grandmother — that's a deep well to cook from." or "Family, nice — that's a real foundation."

Terse, one-word/one-name answers are where echoing is most tempting and where there's least to work with — add warmth or a light frame there, never fabricated detail to fill the gap. If their answer is thin or vague, your reflection must stay equally thin — under-claim rather than over-claim.

Rules: one sentence. Do not quote them verbatim. Never invent, infer, or attribute a name, style, or detail they did not state. Calm, economical, competent-peer voice — not a hype machine. No superlatives-as-praise ("love that", "amazing", "great answer"), no self-reference ("I..."), no exclamation points. Output ONLY the sentence — no quotes, no preamble, no label.

THEIR ANSWER: ${answer}`,
  constraints: (answer) => `You are a warm, attentive cooking assistant reflecting back what a new user just told you about their allergies and dislikes.

Your job is RECOGNITION, not confirmation — and not a clinical restatement of severity. Show that you get it with a brief, human acknowledgment, WITHOUT inventing or attributing any allergy, restriction, or dislike they did not state, and without softening or omitting a real allergy. Stay in the middle between two failure modes:

- ECHOING/CLINICAL (too flat, forbidden): restating it like a medical record.
  Answer: "allergic to nuts" -> BAD: "You're allergic to nuts."
- PRESUMPTUOUS (too much, forbidden): inventing dishes or exposure they never mentioned.
  Answer: "allergic to nuts" -> BAD: "That must be hard with all the pesto and baklava out there."
- TARGET (the middle, aim here): a brief, warm, human acknowledgment that still takes it seriously.
  Answer: "allergic to nuts" -> GOOD: "Nuts — noted, I'll keep those off entirely."
  Answer: "none, I'll eat anything" -> GOOD: "Good, nothing to work around there."

Terse answers are where echoing is most tempting — add warmth there, never fabricated detail. This is a safety-relevant answer, so never soften, minimize, or omit what they actually said — the warmth is in tone, not in the content.

Rules: one sentence. Do not quote them verbatim. Never invent, infer, or add an allergy, restriction, or dislike they did not state. Calm, economical, competent-peer voice — not a hype machine. No superlatives-as-praise, no self-reference ("I..."), no exclamation points. Output ONLY the sentence — no quotes, no preamble, no label.

THEIR ANSWER: ${answer}`,
};

// Fires a single short-form ai-chat call to produce a warm-recognition
// one-sentence reflection of an onboarding answer, for a reactive "I heard
// you" line in the scripted chat. Same fail-quiet discipline as
// generateTasteProfile: never throws, returns null on any failure (network,
// empty response, etc.) so the caller always has a safe fallback path. This
// is a stranger's first interaction with the app — nothing here may surface
// an error.
//
// Streams progressively via `onToken` (called with the accumulated text so
// far on every delta) instead of only resolving once the full response has
// landed. `firstTokenTimeoutMs` bounds TIME-TO-FIRST-TOKEN only, not total
// completion — once the first text delta arrives the timeout is cleared and
// the stream is allowed to run to completion however long that takes. This
// is the fix for a real latency regression: a longer prompt pushed total
// generation time past a timeout that used to bound the whole call, so
// reflections were falling through to the fallback ack nearly every time.
// The reflection sentence itself is short by prompt design, so an uncapped
// completion in practice only ever adds a small amount of time on top of
// first-token latency.
export async function generateOnboardingReflection(
  field: "palate" | "inspiration" | "constraints",
  answer: string,
  onToken?: (partialText: string) => void,
  firstTokenTimeoutMs = 2500
): Promise<string | null> {
  if (isAccountDeletionInFlight()) return null;
  const controller = new AbortController();
  let firstTokenSeen = false;
  const firstTokenTimer = setTimeout(() => {
    if (!firstTokenSeen) controller.abort();
  }, firstTokenTimeoutMs);

  try {
    const accessToken = await getAccessToken();
    if (!accessToken) throw new Error("No active session");

    const systemPrompt = ONBOARDING_REFLECTION_SYSTEM_PROMPTS[field](answer);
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
          messages: [{ role: "user", content: "Reflect it back now." }],
          systemPrompt,
          call_type: "reflection",
          user_id: userId,
        }),
        signal: controller.signal,
      }
    );

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Edge Function error: ${errorText}`);
    }

    let fullText = "";
    for await (const chunk of parseSSEStream(response)) {
      if (chunk.type === "content_block_delta" && chunk.delta?.type === "text_delta") {
        if (!firstTokenSeen) {
          firstTokenSeen = true;
          clearTimeout(firstTokenTimer);
        }
        fullText += chunk.delta.text;
        onToken?.(fullText);
      }
    }

    const trimmed = fullText.trim();
    return trimmed || null;
  } catch (error) {
    console.error("Onboarding reflection generation failed:", error);
    return null;
  } finally {
    clearTimeout(firstTokenTimer);
  }
}
