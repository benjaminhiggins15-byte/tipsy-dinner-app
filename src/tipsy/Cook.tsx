// Extracted from App.tsx (pure move, no behavior change): the Cook (Build) tab
// — the AI recipe-builder chat and its allergy-gated generation loop
// (runAllergyGatedGeneration). See "Build Conversation Persistence",
// "Allergy Gate Consolidation", and "Voice Input (Build)" in FEATURE_SPECS.md.
// handleChipClick's un-awaited IIFE around runAllergyGatedGeneration is
// intentional — preserved as-is from App.tsx.

import { useState, useRef, useEffect, useMemo } from "react";
import { saveRecipe, updateSavedRecipe, type Recipe, parseSSEStream, getAccessToken } from "./data";
import { type Screen, type ProfileType, type BuildMessage, type ConversationMessage } from "./appTypes";
import { effectiveAllergensForScan, type Big9Hit } from "./allergyMap";
import SaveRecipeFlow from "./SaveRecipeFlow";
import ExpandedRecipeOverlay from "./ExpandedRecipeOverlay";
import { type RecipeDraft, buildSystemPrompt, parseRecipeFromAIResponse, scanRecipeDraftForBig9, MAX_ALLERGEN_SAFE_ATTEMPTS, buildAllergenCorrectionNote, allergenFailureMessage, isUnreadableRecipeResponse, UNREADABLE_RECIPE_MESSAGE } from "./aiPrompt";
import { RecipeGeneratingIndicator } from "./smallUi";
import { supabase } from "../lib/supabase";
import { logEvent, isAccountDeletionInFlight } from "../lib/events";
import watermarkSquare from "../Logos/watermark_square.png";
import { IconRefresh } from "@tabler/icons-react";
import { selectDailyChips, getRecentlyShownChipIds, recordShownChipIds } from "./chips";
import { ChatBubble, TypingBubble, CookInputBar } from "./ChatUI";

export function Cook({ back, push, finishSaveRecipe, screen, isTabRoot, profile, onUpdate, messages, setMessages, conversationHistory, setConversationHistory, currentRecipe, setCurrentRecipe, onClearConversation, messageIdRef, seedTick }: {
  back: () => void;
  push: (s: Screen) => void;
  finishSaveRecipe: (recipe: Recipe, categoryKey: string, categoryLabel: string) => void;
  screen: Extract<Screen, { name: "cook" }>;
  isTabRoot: boolean;
  profile?: ProfileType | null;
  onUpdate?: (updates: Partial<ProfileType>) => Promise<void>;
  messages: BuildMessage[];
  setMessages: (messages: BuildMessage[] | ((prev: BuildMessage[]) => BuildMessage[])) => void;
  conversationHistory: ConversationMessage[];
  setConversationHistory: (history: ConversationMessage[] | ((prev: ConversationMessage[]) => ConversationMessage[])) => void;
  currentRecipe: RecipeDraft | null;
  setCurrentRecipe: (recipe: RecipeDraft | null) => void;
  onClearConversation: () => void;
  messageIdRef: React.MutableRefObject<number>;
  seedTick: number;
}) {

  const [trayOpen, setTrayOpen] = useState(!!screen.newCategory);
  const [newCategorySelection, setNewCategorySelection] = useState<{ key: string; label: string } | null>(screen.newCategory || null);
  const [showUpdateChoice, setShowUpdateChoice] = useState(false); // Two-button choice for update vs save-as-new
  const [showOverwriteConfirm, setShowOverwriteConfirm] = useState(false); // Confirm-before-destroy modal, shown after tapping Update
  const [showNameInput, setShowNameInput] = useState(false); // Name input for save-as-new
  const [saveAsNewName, setSaveAsNewName] = useState(""); // Temporary name for save-as-new
  const [typing, setTyping] = useState(false);
  const [input, setInput] = useState("");
  const [recipeRevealed, setRecipeRevealed] = useState(!!currentRecipe);
  const [miniBarVisible, setMiniBarVisible] = useState(!!currentRecipe);
  const [miniTitleVisible, setMiniTitleVisible] = useState(!!currentRecipe);
  const [expanded, setExpanded] = useState(false);
  const [generatingRecipe, setGeneratingRecipe] = useState(false);
  const [recipePulse, setRecipePulse] = useState(false);
  const [showRefreshConfirm, setShowRefreshConfirm] = useState(false);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const bottomBarRef = useRef<HTMLDivElement | null>(null);
  const [bottomBarHeight, setBottomBarHeight] = useState(0);
  const abortControllerRef = useRef<AbortController | null>(null);

  // iOS Safari doesn't shrink window.innerHeight (the layout viewport) when
  // the keyboard opens or pans the visual viewport to keep a focused input
  // visible — this screen's height:"100%" column (already correctly reserves
  // space for the overlaid BottomTabBar, see ScreenStage's paddingBottom:64)
  // doesn't account for either, so content behind the keyboard/pan gets
  // hidden. `keyboardGap` is the delta between the layout viewport and
  // window.visualViewport — ~0 with no keyboard (preserving the existing
  // height:"100%" sizing exactly), and the keyboard's height once it opens —
  // shrinking the column by exactly that amount keeps the input pinned just
  // above the keyboard instead of relying on native scroll compensation.
  const [keyboardGap, setKeyboardGap] = useState(0);
  useEffect(() => {
    const vv = typeof window !== "undefined" ? window.visualViewport : null;
    if (!vv) return;
    const update = () => setKeyboardGap(Math.max(0, window.innerHeight - vv.height));
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
    };
  }, []);

  // Moment-aware daily chips (same selection Home uses). Deterministic per
  // (userId, local date) so it's stable all day but recomputes across
  // days/users instead of freezing at first mount.
  const chipUserId = profile?.id ?? "anonymous";
  const chipTodayDateKey = new Date().toDateString();
  const displayChips = useMemo(() => {
    const today = new Date();
    return selectDailyChips({
      today,
      userId: chipUserId,
      tasteProfile: profile?.taste_profile ?? null,
      recentlyShownIds: getRecentlyShownChipIds(chipUserId, today),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chipUserId, chipTodayDateKey, profile?.taste_profile]);

  // Record today's picks into the ~14-day don't-repeat memory once per
  // (user, day) — this effect only reruns when its deps change, not on every
  // remount, so a same-day remount doesn't re-stack or corrupt the window.
  useEffect(() => {
    recordShownChipIds(chipUserId, displayChips.map((c) => c.prompt));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chipUserId, chipTodayDateKey]);

  useEffect(() => {
    const measure = () => {
      if (bottomBarRef.current) setBottomBarHeight(bottomBarRef.current.offsetHeight);
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [recipeRevealed]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, typing, miniBarVisible, keyboardGap]);

  useEffect(() => {
    if (recipePulse) {
      const timer = setTimeout(() => setRecipePulse(false), 800);
      return () => clearTimeout(timer);
    }
  }, [recipePulse]);

  // Auto-fire AI call when transferring from recipe chat, or when seeded from
  // a Home prompt chip. Guard is keyed on seedTick (bumped by App on every
  // seed) rather than a plain fired-once boolean, because Cook survives
  // ordinary tab switches — a plain boolean would only ever fire once per
  // app session, silently no-op-ing every seed after the first.
  const firedSeedTickRef = useRef<number | null>(null);
  useEffect(() => {
    const seededShape =
      !typing &&
      messages.length === 1 &&
      messages[0].role === "user" &&
      conversationHistory.length === 1 &&
      conversationHistory[0].role === "user" &&
      firedSeedTickRef.current !== seedTick;

    // Existing case: transferToRecipeChat (Recipe Card chat icon) — a recipe is attached.
    const isRecipeAttachedSeed = currentRecipe !== null;
    // New case: seedBuildFromChip (Home prompt chip) — no recipe attached.
    const isPromptOnlySeed = currentRecipe === null;

    const needsAutoFire = seededShape && (isRecipeAttachedSeed || isPromptOnlySeed);

    if (needsAutoFire) {
      firedSeedTickRef.current = seedTick; // Mark this seed as fired to prevent re-firing
      // Fire AI call with the existing conversation history
      fireAICall(conversationHistory);
    }
  }, [messages, conversationHistory, typing, currentRecipe, seedTick]);

  // Shared allergy-gated generation sequence used by fireAICall (auto-fire),
  // sendMessage, and handleChipClick: build system prompt → call ai-chat →
  // stream → parse → scanRecipeDraftForBig9, regenerating up to
  // MAX_ALLERGEN_SAFE_ATTEMPTS times on a hit before surfacing an honest
  // failure. The three call sites were identical except for the `history`
  // passed in and a few dev-console-only log strings, captured here via
  // `source`.
  const runAllergyGatedGeneration = async (history: ConversationMessage[], source: "auto-fire" | "send" | "chip") => {
    // Load user profile from state
    const palate = profile?.palate || "";
    const inspiration = profile?.inspiration || "";
    const constraints = profile?.constraints || "";
    const allergiesRaw = profile?.allergies ?? null;
    const userAllergens = effectiveAllergensForScan(allergiesRaw);

    try {
      if (source === "auto-fire") {
        console.log("Calling AI chat API (auto-fire)...");
      } else if (source === "send") {
        console.log("Calling AI chat API...");
      }

      // Get the real caller access token for authorization
      const accessToken = await getAccessToken();
      if (!accessToken) {
        throw new Error("No active session");
      }

      // Create AI message immediately — shared across allergen-retry attempts
      // below, so a regeneration updates this same bubble rather than
      // stacking a new one. `typing` stays true (TypingBubble keeps showing)
      // until the first streamed chunk actually arrives, below.
      const aiMessageId = ++messageIdRef.current;
      setMessages((m) => [...m, { id: aiMessageId, role: "ai", text: "" }]);

      let lastHits: Big9Hit[] = [];

      for (let attempt = 0; attempt < MAX_ALLERGEN_SAFE_ATTEMPTS; attempt++) {
        // Build system prompt (single source of truth — see buildSystemPrompt).
        // On a retry, append a louder, specific correction naming what slipped through.
        let finalSystemPrompt = buildSystemPrompt({ palate, inspiration, constraints, allergies: allergiesRaw }, currentRecipe);
        if (attempt > 0) {
          finalSystemPrompt += buildAllergenCorrectionNote(lastHits);
        }

        // Call Supabase Edge Function
        const response = await fetch(
          "https://xzpmmthreeyscidhwriv.supabase.co/functions/v1/ai-chat",
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Authorization": `Bearer ${accessToken}`,
            },
            body: JSON.stringify({
              messages: history,
              systemPrompt: finalSystemPrompt,
              call_type: "build-chat",
              user_id: profile?.id ?? null,
            }),
          }
        );

        if (!response.ok) {
          const errorText = await response.text();
          throw new Error(`Edge Function error: ${errorText}`);
        }

        const stream = parseSSEStream(response);

        let fullText = "";

        for await (const chunk of stream) {
          if (chunk.type === "content_block_delta" && chunk.delta.type === "text_delta") {
            // First real content of the response — stop showing TypingBubble.
            setTyping(false);
            fullText += chunk.delta.text;

            // Detect if recipe generation has started
            if (!generatingRecipe && fullText.includes("<recipe>")) {
              setGeneratingRecipe(true);
            }

            // Strip recipe XML from display text
            let displayText = fullText;
            displayText = displayText.replace(/<recipe>[\s\S]*?<\/recipe>/g, "");
            const recipeStartIndex = displayText.indexOf("<recipe>");
            if (recipeStartIndex !== -1) {
              displayText = displayText.substring(0, recipeStartIndex);
            }
            displayText = displayText.trim();

            setMessages((m) => m.map(msg =>
              msg.id === aiMessageId ? { ...msg, text: displayText } : msg
            ));
          }
        }

        if (source !== "chip") {
          console.log("Anthropic response received");
        }

        if (!fullText) {
          throw new Error("Empty response from API");
        }

        const parsedRecipe = parseRecipeFromAIResponse(fullText, currentRecipe?.sourceId, currentRecipe?.sourceTitle);

        // A '<recipe>' block was attempted but didn't parse (e.g. cut off
        // mid-stream, missing a required tag) — never show/save the raw
        // half-formed XML, and never leave the generating-dots indicator
        // stuck on. Terminal, like the exhausted-retries branch below: no
        // further regeneration attempt.
        if (isUnreadableRecipeResponse(fullText, parsedRecipe)) {
          console.error("Allergen backstop: recipe response failed to parse", fullText);
          setGeneratingRecipe(false);
          setMessages((m) => m.map(msg =>
            msg.id === aiMessageId ? { ...msg, text: UNREADABLE_RECIPE_MESSAGE } : msg
          ));
          setConversationHistory([...history, { role: "assistant", content: UNREADABLE_RECIPE_MESSAGE }]);
          return;
        }

        // Deterministic allergen backstop — scan the ACTUAL parsed recipe (title,
        // description, ingredients, and step text) against this user's Big-9
        // allergens before showing or saving anything.
        const hits = parsedRecipe ? scanRecipeDraftForBig9(parsedRecipe, userAllergens) : [];

        if (hits.length === 0) {
          // Clean (or no recipe in this turn at all) — this is the response we keep.
          const displayText = fullText.replace(/<recipe>[\s\S]*?<\/recipe>/g, "").trim();
          setMessages((m) => m.map(msg =>
            msg.id === aiMessageId ? { ...msg, text: displayText || "..." } : msg
          ));

          // Update conversation history
          setConversationHistory([...history, { role: "assistant", content: fullText }]);
          setGeneratingRecipe(false);

          // Handle recipe if present (update the existing recipe)
          if (parsedRecipe) {
            setCurrentRecipe(parsedRecipe);

            // Trigger mini player animation
            if (!recipeRevealed) {
              setRecipeRevealed(true);
              setTimeout(() => {
                setMiniBarVisible(true);
                setTimeout(() => {
                  setMiniTitleVisible(true);
                  setRecipePulse(true);
                }, 200);
              }, 300);
            } else {
              setMiniBarVisible(true);
              setMiniTitleVisible(true);
              setRecipePulse(true);
            }
          }
          return;
        }

        // Hit — never render or save this recipe.
        lastHits = hits;
        if (attempt === MAX_ALLERGEN_SAFE_ATTEMPTS - 1) {
          console.error("Allergen backstop: exhausted retries without a clean recipe", hits);
          setGeneratingRecipe(false);
          const failureText = allergenFailureMessage(hits);
          setMessages((m) => m.map(msg =>
            msg.id === aiMessageId ? { ...msg, text: failureText } : msg
          ));
          setConversationHistory([...history, { role: "assistant", content: failureText }]);
          return;
        }
        console.warn(`Allergen backstop: attempt ${attempt + 1} contained a hit, regenerating`, hits);
      }
    } catch (error) {
      console.error(source === "auto-fire" ? "Error in auto-fire AI call:" : "Error sending message:", error);
      setTyping(false);
      setGeneratingRecipe(false);
      setMessages((m) => [
        ...m,
        {
          id: ++messageIdRef.current,
          role: "ai",
          text: `Error: ${error instanceof Error ? error.message : "Unknown error"}`,
        },
      ]);
    }
  };

  const fireAICall = async (history: ConversationMessage[]) => {
    if (isAccountDeletionInFlight()) return;
    setTyping(true);
    setGeneratingRecipe(false);
    await runAllergyGatedGeneration(history, "auto-fire");
  };

  const sendMessage = async () => {
    if (!input.trim() || typing) return;
    if (isAccountDeletionInFlight()) return;

    // Collapse expanded recipe card if open
    if (expanded) {
      setExpanded(false);
    }

    const userText = input.trim();
    const userMsg: BuildMessage = { id: ++messageIdRef.current, role: "user", text: userText };
    setMessages((m) => [...m, userMsg]);
    setInput("");
    setTyping(true);
    setGeneratingRecipe(false);

    // Add user message to conversation history
    const updatedHistory = [...conversationHistory, { role: "user" as const, content: userText }];
    setConversationHistory(updatedHistory);

    await runAllergyGatedGeneration(updatedHistory, "send");
  };

  const onUpdateRecipe = async () => {
    if (!currentRecipe || !currentRecipe.sourceId) return;

    try {
      // Step 5: Edge case handling - if updateSavedRecipe returns null, the recipe was deleted
      const updatedRecipe = await updateSavedRecipe(currentRecipe.sourceId, {
        title: currentRecipe.title,
        description: currentRecipe.description,
        ingredients: currentRecipe.ingredients,
        steps: currentRecipe.steps,
      });

      if (!updatedRecipe) {
        // Recipe was deleted - fall back to save-as-new path
        setTrayOpen(true);
        return;
      }

      // Re-anchor: keep sourceId pointing at the updated recipe (same ID), and
      // refresh sourceTitle to what was just written so the next AI turn's
      // drift check compares against the recipe's current true title.
      setCurrentRecipe({
        ...currentRecipe,
        sourceId: String(updatedRecipe.id), // Explicitly re-anchor for next save
        sourceTitle: updatedRecipe.title,
      });

      // Query the first category this recipe is in (for navigation)
      const userId = (await supabase.auth.getUser()).data.user?.id;
      if (userId) {
        const { data: categoryData } = await supabase
          .from('recipe_categories')
          .select('category_id, categories!inner(name)')
          .eq('recipe_id', updatedRecipe.id)
          .eq('user_id', userId)
          .limit(1)
          .single();

        if (categoryData) {
          const catKey = categoryData.category_id;
          const catLabel = (categoryData.categories as any).name;

          // Build Recipe object for navigation
          // (finishSaveRecipe handles cache clearing — no need to duplicate it here)
          const recipe: Recipe = {
            title: updatedRecipe.title,
            description: updatedRecipe.description,
            color: "linear-gradient(135deg, #C5DCF4 0%, #85B7EB 100%)",
            category: catLabel.toLowerCase(),
            ingredients: updatedRecipe.ingredients,
            steps: updatedRecipe.steps,
            savedId: updatedRecipe.id,
            categoryKey: catKey,
          };

          finishSaveRecipe(recipe, catKey, catLabel);
          return;
        }
      }

      // Fallback: if no category found, update succeeded but can't navigate
      // Rare edge case (recipe has no categories or query failed) — return to previous screen
      back();
    } catch (error) {
      console.error('Error in onUpdateRecipe:', error);
      // On error, fall back to save-as-new
      setTrayOpen(true);
    }
  };

  const onPickCategory = async (catKey: string, catLabel: string) => {
    if (!currentRecipe) return;

    const recipeId = await saveRecipe({
      id: Date.now(),
      title: currentRecipe.title,
      description: currentRecipe.description,
      category: catKey,
      ingredients: currentRecipe.ingredients,
      steps: currentRecipe.steps,
      createdAt: new Date().toISOString(),
    }, 'ai', catKey); // AI-generated recipe with category association

    // F&F-BET (swappable): For save-as-new, base stays anchored to original sourceId.
    // This allows spinning off multiple siblings from one base in a single chat session.
    // currentRecipe.sourceId is intentionally NOT updated here (would re-anchor to new recipe).
    // To reverse behavior: add `setCurrentRecipe({ ...currentRecipe, sourceId: recipeId })` here.

    const recipe: Recipe = {
      title: currentRecipe.title,
      description: currentRecipe.description,
      color: "linear-gradient(135deg, #C5DCF4 0%, #85B7EB 100%)",
      category: catLabel.toLowerCase(),
      ingredients: currentRecipe.ingredients,
      steps: currentRecipe.steps,
      savedId: recipeId,
      categoryKey: catKey,
    };
    setTrayOpen(false);
    // recipe_saved — recipe saved from Build/chat
    if (recipeId) logEvent("recipe_saved", { recipe_id: recipeId, source: "build_chat" });
    finishSaveRecipe(recipe, catKey, catLabel);
  };

  const onPickNewCategory = () => {
    if (!currentRecipe) return;

    setTrayOpen(false);
    push({
      name: "newcategoryforrecipe",
      draft: {
        title: currentRecipe.title,
        description: currentRecipe.description,
        ingredients: currentRecipe.ingredients,
        steps: currentRecipe.steps,
      },
      returnTo: "cook",
    });
  };

  const isEmpty = messages.length === 0;
  const placeholder = "ask anything";

  const handleChipClick = (text: string) => {
    if (typing) return;
    if (isAccountDeletionInFlight()) return;
    // Directly send the chip text as a message
    const userText = text.trim();
    const userMsg: BuildMessage = { id: ++messageIdRef.current, role: "user", text: userText };
    setMessages((m) => [...m, userMsg]);
    setTyping(true);
    setGeneratingRecipe(false);

    const updatedHistory = [...conversationHistory, { role: "user" as const, content: userText }];
    setConversationHistory(updatedHistory);

    (async () => {
      await runAllergyGatedGeneration(updatedHistory, "chip");
    })();
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", height: keyboardGap > 0 ? `calc(100% - ${keyboardGap}px)` : "100%", position: "relative", background: "#FAF7F2" }}>
      {/* Header - Logo (and Write your own button when empty) */}
      {!expanded && (
        <div style={{ height: 52, display: "flex", alignItems: "center", justifyContent: "flex-end", padding: "20px 24px 0 24px", flexShrink: 0, position: "relative", zIndex: 1 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            {isEmpty && (
              <button
                onClick={() => push({ name: "addown" })}
                style={{
                  fontSize: 10,
                  fontWeight: 500,
                  letterSpacing: "0.06em",
                  textTransform: "uppercase",
                  color: "rgba(35,60,0,0.6)",
                  border: "1px solid rgba(35,60,0,0.2)",
                  borderRadius: 20,
                  padding: "7px 14px",
                  background: "transparent",
                  cursor: "pointer",
                  fontFamily: "Inter, sans-serif",
                }}
              >
                Write a recipe
              </button>
            )}
            {!isEmpty && (
              <button
                onClick={() => setShowRefreshConfirm(true)}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  width: 36,
                  height: 36,
                  background: "transparent",
                  border: "none",
                  cursor: "pointer",
                  color: "rgba(35,60,0,0.5)",
                  padding: 0,
                }}
                aria-label="Refresh chat"
              >
                <IconRefresh size={20} stroke={1.5} />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Body */}
      {isEmpty ? (
        <>
          {/* Hero text */}
          <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", padding: "0 32px 20px", position: "relative", zIndex: 1 }}>
            <div style={{
              fontFamily: "Inter, sans-serif",
              fontStyle: "normal",
              fontSize: 30,
              fontWeight: 300,
              color: "#233C00",
              textTransform: "lowercase",
              lineHeight: 1.1,
              textAlign: "center",
            }}>
              what's on<br />the menu?
            </div>
          </div>

          {/* Prompt chips - horizontal scrolling row */}
          <div style={{
            flexShrink: 0,
            display: "flex",
            flexDirection: "row",
            overflowX: "auto",
            padding: "0 20px 8px",
            position: "relative",
            zIndex: 1,
            gap: 12,
            WebkitOverflowScrolling: "touch",
          }}>
            {displayChips.map((chip, index) => (
              <button
                key={index}
                onClick={() => handleChipClick(chip.prompt)}
                style={{
                  minWidth: 200,
                  height: 72,
                  background: "rgba(35,60,0,0.06)",
                  border: "1px solid rgba(35,60,0,0.1)",
                  borderRadius: 16,
                  padding: "14px 16px",
                  cursor: "pointer",
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "flex-start",
                  justifyContent: "center",
                  gap: 4,
                  flexShrink: 0,
                }}
              >
                <div style={{
                  fontFamily: "Inter, sans-serif",
                  fontWeight: 700,
                  fontSize: 15,
                  color: "#233C00",
                  lineHeight: 1.2,
                }}>
                  {chip.header}
                </div>
                <div style={{
                  fontFamily: "Fraunces, serif",
                  fontStyle: "italic",
                  fontWeight: 300,
                  fontSize: 13,
                  color: "rgba(35,60,0,0.55)",
                  lineHeight: 1.2,
                }}>
                  {chip.body}
                </div>
              </button>
            ))}
          </div>
        </>
      ) : (
        <div ref={scrollRef} style={{ flex: 1, overflowY: "auto", padding: "48px 20px 12px", display: "flex", flexDirection: "column", gap: 20, position: "relative", zIndex: 1 }}>
          {messages.map((m) => (
            <ChatBubble key={m.id} role={m.role} text={m.text} />
          ))}
          {typing && <TypingBubble />}
          {generatingRecipe && <RecipeGeneratingIndicator />}
        </div>
      )}

      {/* Expanded recipe overlay — grows upward out of the mini player */}
      {currentRecipe && (
        <ExpandedRecipeOverlay
          open={expanded}
          bottomOffset={bottomBarHeight}
          onSave={() => {
            // If recipe has a sourceId, show update-vs-save-as-new choice
            // Otherwise, go straight to normal save flow
            if (currentRecipe.sourceId) {
              setShowUpdateChoice(true);
            } else {
              setTrayOpen(true);
            }
          }}
          recipe={currentRecipe}
        />
      )}

      {/* Bottom bars (mini player + input) — never move, never hide */}
      <div ref={bottomBarRef} style={{ flexShrink: 0, position: "relative", zIndex: 60 }}>
        {recipeRevealed && currentRecipe && (
          <div
            onClick={() => setExpanded((v) => !v)}
            style={{
              background: "#FAF7F2",
              borderTop: "1px solid rgba(35,60,0,0.08)",
              padding: "12px 20px",
              display: "flex",
              alignItems: "center",
              gap: 12,
              cursor: "pointer",
              opacity: !miniBarVisible ? 0 : (generatingRecipe && recipeRevealed ? 0.5 : 1),
              transition: generatingRecipe ? "opacity 300ms ease" : "opacity 600ms ease",
              boxShadow: recipePulse ? "0 0 0 rgba(42, 78, 90, 0)" : "0 0 0 rgba(42, 78, 90, 0)",
              animation: recipePulse ? "tipsyRecipePulse 800ms ease-out" : "none",
            }}
          >
            <img
              src={watermarkSquare}
              alt=""
              style={{
                width: 40,
                height: 40,
                flexShrink: 0,
                display: "block",
                border: "none",
                background: "none",
              }}
            />
            <div style={{
              flex: 1, overflow: "hidden",
              opacity: miniTitleVisible ? 1 : 0,
              transition: "opacity 150ms ease",
            }}>
              <div style={{
                fontFamily: "Inter, sans-serif",
                fontSize: 10,
                textTransform: "uppercase",
                letterSpacing: "0.08em",
                color: "rgba(35,60,0,0.35)",
                fontWeight: 500,
              }}>
                Recipe ready
              </div>
              <div style={{
                fontFamily: "Inter, sans-serif",
                fontSize: 15,
                color: "#233C00",
                fontWeight: 500,
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
              }}>
                {currentRecipe.title}
              </div>
            </div>
            <div style={{ color: "rgba(35,60,0,0.35)", fontSize: 18, flexShrink: 0, lineHeight: 1 }}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                <polyline points={expanded ? "6 9 12 15 18 9" : "18 15 12 9 6 15"} />
              </svg>
            </div>
          </div>
        )}
        <style>{`
          @keyframes tipsyRecipePulse {
            0% {
              box-shadow: 0 0 0 0 rgba(42, 78, 90, 0.4);
            }
            50% {
              box-shadow: 0 0 20px 8px rgba(42, 78, 90, 0.3);
            }
            100% {
              box-shadow: 0 0 0 0 rgba(42, 78, 90, 0);
            }
          }
        `}</style>

        <CookInputBar
          value={input}
          onChange={setInput}
          onSend={sendMessage}
          placeholder={placeholder}
          disabled={typing}
          voiceEnabled
        />
      </div>

      {/* Update-vs-Save-as-New choice sheet */}
      {showUpdateChoice && currentRecipe && (
        <div
          onClick={() => setShowUpdateChoice(false)}
          style={{
            position: "absolute",
            inset: 0,
            background: "rgba(35, 60, 0, 0.08)",
            zIndex: 80,
            display: "flex",
            alignItems: "flex-end",
            justifyContent: "center",
            animation: "tipsy-fade 0.22s ease",
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              background: "#FAF7F2",
              borderRadius: "24px 24px 0 0",
              padding: "16px 20px 24px",
              width: "100%",
              animation: "tipsy-slideup 0.32s cubic-bezier(0.32, 0.72, 0, 1)",
            }}
          >
            {/* Handle */}
            <div style={{ width: 36, height: 4, borderRadius: 2, background: "rgba(35,60,0,0.15)", margin: "0 auto 20px" }} />

            {/* Buttons */}
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              {/* Primary: Update — labeled with the recipe being overwritten (sourceTitle),
                  not the in-progress recipe's title, so the label always names the same
                  row the write will target. Tapping opens a confirm step rather than
                  writing immediately. */}
              <button
                onClick={() => {
                  setShowUpdateChoice(false);
                  setShowOverwriteConfirm(true);
                }}
                style={{
                  width: "100%",
                  padding: "16px 20px",
                  background: "#233C00",
                  color: "#FAF7F2",
                  border: "none",
                  borderRadius: 14,
                  fontFamily: "Inter, sans-serif",
                  fontSize: 15,
                  fontWeight: 500,
                  textTransform: "uppercase",
                  letterSpacing: "0.05em",
                  cursor: "pointer",
                }}
              >
                Update {currentRecipe.sourceTitle ?? currentRecipe.title}
              </button>

              {/* Secondary: Save as new */}
              <button
                onClick={() => {
                  setShowUpdateChoice(false);
                  setSaveAsNewName(currentRecipe.title); // Prefill with base recipe's title
                  setShowNameInput(true);
                }}
                style={{
                  width: "100%",
                  padding: "16px 20px",
                  background: "rgba(35,60,0,0.06)",
                  color: "#233C00",
                  border: "1px solid rgba(35,60,0,0.12)",
                  borderRadius: 14,
                  fontFamily: "Inter, sans-serif",
                  fontSize: 15,
                  fontWeight: 500,
                  textTransform: "uppercase",
                  letterSpacing: "0.05em",
                  cursor: "pointer",
                }}
              >
                Save as new
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Overwrite confirmation modal — shown after tapping Update, before any write
          happens. Reuses the same centered-card pattern as the recipe-delete and
          Build-refresh confirm modals. Names the recipe being destroyed (sourceTitle)
          explicitly so the user can't mistake this for a routine save. Cancel writes
          nothing and returns to the update-vs-save-as-new sheet. */}
      {showOverwriteConfirm && currentRecipe && currentRecipe.sourceId && (() => {
        const destroyedTitle = currentRecipe.sourceTitle ?? currentRecipe.title;
        const sameName = destroyedTitle.trim().toLowerCase() === currentRecipe.title.trim().toLowerCase();
        const headline = sameName
          ? `Overwrite ${destroyedTitle}?`
          : `Replace ${destroyedTitle} with ${currentRecipe.title}?`;
        const body = sameName
          ? `Your saved ${destroyedTitle} will be permanently replaced with this version. This can't be undone.`
          : `${destroyedTitle} will be permanently overwritten. This can't be undone.`;

        return (
          <div
            onClick={() => {
              setShowOverwriteConfirm(false);
              setShowUpdateChoice(true);
            }}
            style={{
              position: "absolute",
              inset: 0,
              background: "rgba(35,60,0,0.25)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              zIndex: 90,
              padding: 24,
            }}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              style={{
                background: "#FAF7F2",
                borderRadius: 16,
                padding: "24px 20px",
                width: "100%",
                maxWidth: 280,
                display: "flex",
                flexDirection: "column",
                gap: 8,
                border: "0.5px solid rgba(35,60,0,0.1)",
              }}
            >
              <div style={{
                fontFamily: "'Inter', sans-serif",
                fontSize: 16,
                fontWeight: 700,
                letterSpacing: "0.04em",
                textTransform: "uppercase",
                color: "#233C00",
                textAlign: "center",
              }}>
                {headline}
              </div>
              <div style={{
                fontFamily: "'Inter', sans-serif",
                fontSize: 13,
                color: "#233C00",
                textAlign: "center",
                marginBottom: 12,
              }}>
                {body}
              </div>
              <button
                onClick={() => {
                  setShowOverwriteConfirm(false);
                  setShowUpdateChoice(true);
                }}
                style={{
                  width: "100%",
                  padding: "12px",
                  borderRadius: 10,
                  background: "transparent",
                  border: "0.5px solid rgba(35,60,0,0.1)",
                  color: "#233C00",
                  fontFamily: "'Inter', sans-serif",
                  fontSize: 13,
                  fontWeight: 500,
                  cursor: "pointer",
                }}
              >
                Cancel
              </button>
              <button
                onClick={async () => {
                  setShowOverwriteConfirm(false);
                  await onUpdateRecipe();
                }}
                style={{
                  width: "100%",
                  padding: "12px",
                  borderRadius: 10,
                  background: "#FEE7C0",
                  border: "none",
                  color: "#233C00",
                  fontFamily: "'Inter', sans-serif",
                  fontSize: 13,
                  fontWeight: 700,
                  textTransform: "uppercase",
                  letterSpacing: "0.04em",
                  cursor: "pointer",
                }}
              >
                Overwrite
              </button>
            </div>
          </div>
        );
      })()}

      {/* Name input sheet for save-as-new */}
      {showNameInput && currentRecipe && (
        <div
          onClick={() => setShowNameInput(false)}
          style={{
            position: "absolute",
            inset: 0,
            background: "rgba(35, 60, 0, 0.08)",
            zIndex: 80,
            display: "flex",
            alignItems: "flex-end",
            justifyContent: "center",
            animation: "tipsy-fade 0.22s ease",
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              background: "#FAF7F2",
              borderRadius: "24px 24px 0 0",
              padding: "16px 20px 24px",
              width: "100%",
              animation: "tipsy-slideup 0.32s cubic-bezier(0.32, 0.72, 0, 1)",
            }}
          >
            {/* Handle */}
            <div style={{ width: 36, height: 4, borderRadius: 2, background: "rgba(35,60,0,0.15)", margin: "0 auto 20px" }} />

            {/* Label */}
            <div style={{
              fontFamily: "Inter, sans-serif",
              fontSize: 10,
              fontWeight: 500,
              textTransform: "uppercase",
              letterSpacing: "0.1em",
              color: "rgba(35,60,0,0.35)",
              marginBottom: 10,
            }}>
              Recipe name
            </div>

            {/* Name input */}
            <input
              type="text"
              value={saveAsNewName}
              onChange={(e) => setSaveAsNewName(e.target.value)}
              autoFocus
              style={{
                width: "100%",
                padding: "14px 16px",
                background: "rgba(35,60,0,0.05)",
                border: "1px solid rgba(35,60,0,0.12)",
                borderRadius: 10,
                fontFamily: "Inter, sans-serif",
                fontSize: 16,
                color: "#233C00",
                outline: "none",
                marginBottom: 16,
              }}
            />

            {/* Continue button */}
            <button
              onClick={() => {
                if (!saveAsNewName.trim()) return;
                setShowNameInput(false);
                // Update the currentRecipe title with the new name, then open save flow
                setCurrentRecipe({
                  ...currentRecipe,
                  title: saveAsNewName.trim(),
                });
                setTrayOpen(true);
              }}
              disabled={!saveAsNewName.trim()}
              style={{
                width: "100%",
                padding: "16px 20px",
                background: saveAsNewName.trim() ? "#233C00" : "rgba(35,60,0,0.2)",
                color: "#FAF7F2",
                border: "none",
                borderRadius: 14,
                fontFamily: "Inter, sans-serif",
                fontSize: 15,
                fontWeight: 500,
                textTransform: "uppercase",
                letterSpacing: "0.05em",
                cursor: saveAsNewName.trim() ? "pointer" : "not-allowed",
              }}
            >
              Continue
            </button>
          </div>
        </div>
      )}

      {/* Bottom sheet: pick a category to save the AI recipe */}
      {trayOpen && (
        <SaveRecipeFlow
          onClose={() => {
            setTrayOpen(false);
            setNewCategorySelection(null);
          }}
          onPick={onPickCategory}
          onNew={onPickNewCategory}
          initialSelectedCategory={newCategorySelection}
        />
      )}

      {/* Refresh confirmation modal */}
      {showRefreshConfirm && (
        <div
          onClick={() => setShowRefreshConfirm(false)}
          style={{
            position: "absolute",
            inset: 0,
            background: "rgba(35,60,0,0.25)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 20,
            padding: 24,
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              background: "#FAF7F2",
              borderRadius: 16,
              padding: "24px 20px",
              width: "100%",
              maxWidth: 280,
              display: "flex",
              flexDirection: "column",
              gap: 8,
              border: "0.5px solid rgba(35,60,0,0.1)",
            }}
          >
            <div style={{
              fontFamily: "'Inter', sans-serif",
              fontSize: 16,
              fontWeight: 700,
              letterSpacing: "0.04em",
              textTransform: "uppercase",
              color: "#233C00",
              textAlign: "center",
            }}>
              Refresh this chat?
            </div>
            <div style={{
              fontFamily: "'Inter', sans-serif",
              fontSize: 13,
              color: "#233C00",
              textAlign: "center",
              marginBottom: 12,
            }}>
              This will clear the conversation and start fresh.
            </div>
            <button
              onClick={() => setShowRefreshConfirm(false)}
              style={{
                width: "100%",
                padding: "12px",
                borderRadius: 10,
                background: "transparent",
                border: "0.5px solid rgba(35,60,0,0.1)",
                color: "#233C00",
                fontFamily: "'Inter', sans-serif",
                fontSize: 13,
                fontWeight: 500,
                cursor: "pointer",
              }}
            >
              Cancel
            </button>
            <button
              onClick={() => {
                onClearConversation();
                setShowRefreshConfirm(false);
              }}
              style={{
                width: "100%",
                padding: "12px",
                borderRadius: 10,
                background: "#FEE7C0",
                border: "none",
                color: "#233C00",
                fontFamily: "'Inter', sans-serif",
                fontSize: 13,
                fontWeight: 700,
                textTransform: "uppercase",
                letterSpacing: "0.04em",
                cursor: "pointer",
              }}
            >
              Refresh
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
