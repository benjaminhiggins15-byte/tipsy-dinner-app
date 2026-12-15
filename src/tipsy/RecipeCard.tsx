// Extracted from App.tsx (pure move, no behavior change): the recipe detail
// screen — pairings, photos, send/share, cook logging, and chat hand-off to
// Build — plus its Send Recipe sheet row/chip components. See "Recipe
// Photos", "Cook History", "Pairings", "Chat from Recipe Card", "Update vs
// Save-as-New", and "Account-to-Account Sharing" in FEATURE_SPECS.md.

import { useState, useRef, useEffect } from "react";
import { createPortal } from "react-dom";
import { shareRecipeSnapshot, type Recipe, type SavedRecipe, type CookEvent, normalizeStep, addGroceryItems, enrichGroceryItems, addCookEvent, updateCookEvent, deleteCookEvent, headlineRatingFromEvents, uploadRecipePhoto, removeRecipePhoto, uploadCookPhoto, removeCookPhoto, getCookPhotoSignedUrl, postCook, unpostCook, sendRecipeToFriends, searchProfiles, getMyConnections, type ProfileSearchResult } from "./data";
import { type CropRect, compressImageFile } from "./image";
import { PhotoCropOverlay } from "./PhotoCropOverlay";
import { type Screen, type ProfileType } from "./appTypes";
import LogCookTypePicker from "./LogCookTypePicker";
import { Toast } from "./BottomSheet";
import { withPairingsTimeout } from "./pairingsTimeout";
import { supabase } from "../lib/supabase";
import { logEvent } from "../lib/events";
import {
  IconMessageCircle,
  IconLink,
  IconCheck,
  IconCamera,
  IconX,
} from "@tabler/icons-react";
import { CookInputBar } from "./ChatUI";
import { getPairingsForRecipe, regeneratePairings, clearInFlightPairings, clearPairingsFailureMemo } from "./pairingsGeneration";
import { type PairingItem } from "./pairingsSafety";

export function RecipeCard({
  recipe,
  categoryLabel,
  categoryKey,
  back,
  push,
  clearRecipeCache,
  transferToRecipeChat,
  profile,
  onUpdate,
  autoOpenLog,
  toastMessage,
  hasPlans,
  fromFeed,
  onCookLogged,
}: {
  recipe: Recipe;
  categoryLabel: string;
  categoryKey: string;
  back: () => void;
  push: (s: Screen) => void;
  clearRecipeCache?: (categoryKey: string) => void;
  transferToRecipeChat?: (recipe: SavedRecipe, question: string, onCollisionCancel: () => void) => void;
  profile?: ProfileType | null;
  onUpdate?: (updates: Partial<ProfileType>) => Promise<void>;
  autoOpenLog?: boolean;
  toastMessage?: string;
  hasPlans?: boolean;
  // Present only when this screen was reached via Feed's Log Cook pill —
  // gates the post-log return-to-Feed behavior below (nav-rework step 2).
  fromFeed?: boolean;
  // Fires once a cook event is durably saved (see handleSaveLog) — always,
  // regardless of fromFeed, so the Feed cache refreshes even when this
  // screen was reached some other way (decision C).
  onCookLogged?: (fromFeed: boolean) => void;
}) {
  const [tab, setTab] = useState<"ingredients" | "steps" | "history" | "pairings">("ingredients");
  const [shareConfirm, setShareConfirm] = useState(false);
  const [shareError, setShareError] = useState<string | null>(null);
  // "Show my name" toggle, initialized from the persisted profile default
  // (profiles.share_show_name) — toggling here both drives THIS share and
  // updates that default for next time, via onUpdate.
  const [showSharerName, setShowSharerName] = useState(() => profile?.share_show_name ?? true);
  const [groceryAddedConfirm, setGroceryAddedConfirm] = useState(false);
  const [showChatInput, setShowChatInput] = useState(false);
  const [chatQuestion, setChatQuestion] = useState("");
  const [expandedCookEvents, setExpandedCookEvents] = useState<Set<string>>(new Set());
  const [expandedSteps, setExpandedSteps] = useState<Set<number>>(new Set());
  const [cookEvents, setCookEvents] = useState<CookEvent[]>(recipe.cookEvents ?? []);
  const [photoUrl, setPhotoUrl] = useState<string | null>(recipe.photo_url ?? null);
  const [photoVersion, setPhotoVersion] = useState<number>(recipe.photo_version ?? 0);
  const [photoUploading, setPhotoUploading] = useState(false);
  const [photoRemoving, setPhotoRemoving] = useState(false);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [photoMenuOpen, setPhotoMenuOpen] = useState(false);
  const [confirmRemovePhoto, setConfirmRemovePhoto] = useState(false);
  const [cropFile, setCropFile] = useState<File | null>(null);
  const photoInputRef = useRef<HTMLInputElement>(null);
  const [showLogSheet, setShowLogSheet] = useState(false);
  const [showLogTypePicker, setShowLogTypePicker] = useState(false);
  const [logMode, setLogMode] = useState<"create" | "edit">("create");
  const [editingEventId, setEditingEventId] = useState<string | null>(null);
  const [logDate, setLogDate] = useState("");
  const [logScoreDigits, setLogScoreDigits] = useState("");
  const [logNote, setLogNote] = useState("");
  const [savingLog, setSavingLog] = useState(false);
  const [confirmDeleteEvent, setConfirmDeleteEvent] = useState(false);
  const [deleteLogError, setDeleteLogError] = useState(false);
  // "Post publicly" toggle + its own photo UI — fully separate from the
  // recipe hero photo state above (photoMenuOpen/cropFile/etc.): different
  // bucket (cook-photos-private, never getPublicUrl()), different storage
  // path shape, different lifecycle (tied to the log sheet, not the card).
  const [logPostPublicly, setLogPostPublicly] = useState(false);
  const [postingLog, setPostingLog] = useState(false);
  const [postError, setPostError] = useState(false);
  const [confirmRemoveCookPhoto, setConfirmRemoveCookPhoto] = useState(false);
  const [cookCropFile, setCookCropFile] = useState<File | null>(null);
  const cookPhotoInputRef = useRef<HTMLInputElement>(null);
  const [cookPhotoUploading, setCookPhotoUploading] = useState(false);
  const [cookPhotoRemoving, setCookPhotoRemoving] = useState(false);
  const [cookPhotoError, setCookPhotoError] = useState<string | null>(null);
  const [cookPhotoSignedUrl, setCookPhotoSignedUrl] = useState<string | null>(null);
  const cookPhotoRequestIdRef = useRef(0);
  // A new cook has no event id yet, so its photo can't be uploaded at crop
  // time like the edit-mode case above — the cropped/compressed Blob is held
  // here instead and uploaded in handleSaveLog once the event id exists.
  const [pendingCookPhotoBlob, setPendingCookPhotoBlob] = useState<Blob | null>(null);
  const [pendingCookPhotoPreviewUrl, setPendingCookPhotoPreviewUrl] = useState<string | null>(null);
  const [confirmRemovePost, setConfirmRemovePost] = useState<string | null>(null);
  const [removePostError, setRemovePostError] = useState(false);
  const [removingPost, setRemovingPost] = useState(false);
  const [showSendSheet, setShowSendSheet] = useState(false);
  const [sendQuery, setSendQuery] = useState("");
  const [sendResults, setSendResults] = useState<ProfileSearchResult[]>([]);
  const [sendSearching, setSendSearching] = useState(false);
  const [sendConnections, setSendConnections] = useState<ProfileSearchResult[]>([]);
  const [selectedRecipients, setSelectedRecipients] = useState<Map<string, ProfileSearchResult>>(new Map());
  const [sendNote, setSendNote] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [sentConfirm, setSentConfirm] = useState(false);
  // Toast carried in from ChooseDishOrMenu (step 3c) via popChooseDishOrMenuWithToast
  // — "Cook logged"/"Posted" after logging a cook for a saved dish/menu plan.
  const [incomingToast, setIncomingToast] = useState<string | null>(toastMessage ?? null);
  // Pairings tab state — kept per-mount (reset on recipe change below) so
  // switching tabs back and forth never refetches. "off" means the server
  // truth (wants_pairings read fresh in getPairingsForRecipe) disagreed with
  // the profile prop's wants_pairings — body renders nothing, same as the
  // tab button hiding once the profile prop catches up.
  type PairingsTabState =
    | { status: "idle" }
    | { status: "loading" }
    | { status: "ok"; items: PairingItem[] }
    | { status: "failed" }
    | { status: "off" };
  const [pairingsState, setPairingsState] = useState<PairingsTabState>({ status: "idle" });
  const [expandedPairings, setExpandedPairings] = useState<Set<number>>(new Set());
  const [regeneratingPairings, setRegeneratingPairings] = useState(false);
  const [regenerateFailed, setRegenerateFailed] = useState(false);
  const wantsPairings = profile?.wants_pairings === true;
  const ingredients = recipe.ingredients ?? [];
  const steps = recipe.steps ?? [];
  const headlineRating = headlineRatingFromEvents(cookEvents);
  const editable = recipe.savedId != null;
  // The cook event currently open in the log sheet (edit mode only) — reused
  // by the cook-photo UI and the "Post publicly" section below to read its
  // current photoPath/postId without a second state copy.
  const editingEvent = editingEventId ? cookEvents.find((e) => e.id === editingEventId) ?? null : null;
  // Which photo (if any) the log sheet's Photo section should show. Priority
  // is on pendingCookPhotoBlob (not on logMode) because logMode flips to
  // "edit" right after a brand-new cook's insert succeeds — so a photo picked
  // before that insert, or one still unsaved after a failed upload retry,
  // must keep showing even though editingEventId is now set.
  const cookPhotoHasPhoto = !!pendingCookPhotoBlob || !!editingEvent?.photoPath;
  const cookPhotoPreviewUrl = pendingCookPhotoBlob ? pendingCookPhotoPreviewUrl : cookPhotoSignedUrl;

  // recipe_opened — RecipeCard mounted for a saved recipe
  useEffect(() => {
    if (!recipe.savedId) return;
    logEvent("recipe_opened", { recipe_id: recipe.savedId });
  }, [recipe.savedId]);

  // Tracks which recipe the effect below has already fired a fetch for.
  // Deliberately a ref, not state: putting pairingsState.status in that
  // effect's dependency array (previous version of this code) meant the
  // setPairingsState("loading") call INSIDE the effect was itself a
  // dependency change, so React re-ran the effect immediately — cleaning up
  // the in-flight instance (flipping its `ignore`/`cancelled` flag) before
  // the request had even resolved. The result then arrived to a closure that
  // had already been told to discard it, leaving the UI stuck on "loading"
  // forever on every single invocation. A ref sidesteps this: it changes
  // without triggering a re-render or an effect re-run.
  const pairingsFetchedForRef = useRef<string | null>(null);

  // Pairings state resets whenever the displayed recipe changes, so a stale
  // result from the previous recipe never bleeds into the new one.
  useEffect(() => {
    pairingsFetchedForRef.current = null;
    setPairingsState({ status: "idle" });
    setExpandedPairings(new Set());
    setRegeneratingPairings(false);
    setRegenerateFailed(false);
  }, [recipe.savedId]);

  // Generation only fires once the Pairings tab is actually opened, never on
  // card mount, and at most once per recipe (pairingsFetchedForRef). Any
  // thrown error or rejection (including the 45s timeout below) resolves to
  // "failed" rather than leaving status stuck on "loading".
  useEffect(() => {
    if (tab !== "pairings" || !wantsPairings || !recipe.savedId) return;
    const recipeKey = recipe.savedId.toString();
    if (pairingsFetchedForRef.current === recipeKey) return;
    pairingsFetchedForRef.current = recipeKey;
    let cancelled = false;
    setPairingsState({ status: "loading" });
    (async () => {
      try {
        const { data } = await supabase.auth.getUser();
        const userId = data.user?.id;
        if (!userId) throw new Error("Not signed in");
        const result = await withPairingsTimeout(
          getPairingsForRecipe(recipeKey, userId),
          () => clearInFlightPairings(recipeKey)
        );
        if (cancelled) return;
        setPairingsState(result.status === "ok" ? { status: "ok", items: result.items } : { status: result.status });
      } catch {
        if (cancelled) return;
        setPairingsState({ status: "failed" });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [tab, wantsPairings, recipe.savedId]);

  // Debounced server search — the ignore flag guards against a slow earlier
  // query's response landing after a newer one (same pattern as every other
  // async fetch in this app; see the Lovable double-mount note in CLAUDE.md).
  // The setTimeout provides the debounce; clearing it on every keystroke is
  // what makes it a debounce rather than a per-keystroke fetch. sendSearching
  // itself is set synchronously in the input's onChange, not here — setting
  // it in this effect instead left a one-paint gap where the query had
  // already changed but this effect hadn't run yet, flashing stale state.
  // A single character is treated the same as empty — too noisy to be
  // useful, and the render below keeps it in the calm resting state rather
  // than firing a search or showing any searching/no-match state for it.
  useEffect(() => {
    const trimmed = sendQuery.trim();
    if (trimmed.length < 2) {
      setSendResults([]);
      setSendSearching(false);
      return;
    }
    let ignore = false;
    const timer = setTimeout(async () => {
      const results = await searchProfiles(trimmed);
      if (ignore) return;
      setSendResults(results ?? []);
      setSendSearching(false);
    }, 280);
    return () => {
      ignore = true;
      clearTimeout(timer);
    };
  }, [sendQuery]);

  // Connections load once per sheet-open, for the empty-search state.
  useEffect(() => {
    if (!showSendSheet) return;
    let ignore = false;
    (async () => {
      const conns = await getMyConnections();
      if (ignore) return;
      setSendConnections(conns ?? []);
    })();
    return () => {
      ignore = true;
    };
  }, [showSendSheet]);

  const toggleCookEvent = (id: string) => {
    const next = new Set(expandedCookEvents);
    if (next.has(id)) {
      next.delete(id);
    } else {
      next.add(id);
    }
    setExpandedCookEvents(next);
  };

  const toggleStep = (idx: number) => {
    const next = new Set(expandedSteps);
    if (next.has(idx)) {
      next.delete(idx);
    } else {
      next.add(idx);
    }
    setExpandedSteps(next);
  };

  const togglePairing = (idx: number) => {
    const next = new Set(expandedPairings);
    if (next.has(idx)) {
      next.delete(idx);
    } else {
      next.add(idx);
    }
    setExpandedPairings(next);
  };

  const handleRetryPairings = async () => {
    if (!recipe.savedId) return;
    const recipeKey = recipe.savedId.toString();
    // Explicit retry is the only thing allowed to clear the session failure
    // memo — automatic calls (tab open, remount) must keep bouncing off it.
    clearPairingsFailureMemo(recipeKey);
    setPairingsState({ status: "loading" });
    try {
      const { data } = await supabase.auth.getUser();
      const userId = data.user?.id;
      if (!userId) throw new Error("Not signed in");
      const result = await withPairingsTimeout(
        getPairingsForRecipe(recipeKey, userId),
        () => clearInFlightPairings(recipeKey)
      );
      setPairingsState(result.status === "ok" ? { status: "ok", items: result.items } : { status: result.status });
    } catch {
      setPairingsState({ status: "failed" });
    }
  };

  const handleRegeneratePairings = async () => {
    if (!recipe.savedId) return;
    const recipeKey = recipe.savedId.toString();
    setRegeneratingPairings(true);
    setRegenerateFailed(false);
    try {
      const { data } = await supabase.auth.getUser();
      const userId = data.user?.id;
      if (!userId) throw new Error("Not signed in");
      const result = await withPairingsTimeout(
        regeneratePairings(recipeKey, userId),
        () => clearInFlightPairings(recipeKey)
      );
      if (result.status === "ok") {
        setExpandedPairings(new Set());
        setPairingsState({ status: "ok", items: result.items });
      } else if (result.status === "off") {
        setPairingsState({ status: "off" });
      } else {
        setRegenerateFailed(true);
      }
    } catch {
      setRegenerateFailed(true);
    } finally {
      setRegeneratingPairings(false);
    }
  };

  const formatCookedOn = (dateStr: string): string => {
    const [year, month, day] = dateStr.split("-").map(Number);
    return new Date(year, month - 1, day).toLocaleDateString("en-US", {
      month: "long",
      day: "numeric",
      year: "numeric",
    });
  };

  // Local-date default for "today" — matches the local-midnight convention
  // used throughout the app; new Date().toISOString() would use UTC and can
  // land on the wrong day for users west of UTC in the evening.
  const todayLocalDateString = (): string => {
    const d = new Date();
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  };

  const sortCookEventsDesc = (events: CookEvent[]): CookEvent[] => {
    return [...events].sort((a, b) => {
      if (a.cookedOn !== b.cookedOn) return a.cookedOn < b.cookedOn ? 1 : -1;
      return a.createdAt < b.createdAt ? 1 : -1;
    });
  };

  // Drops the held-but-not-yet-uploaded create-mode photo, revoking its
  // preview object URL so it doesn't leak.
  const clearPendingCookPhoto = () => {
    if (pendingCookPhotoPreviewUrl) URL.revokeObjectURL(pendingCookPhotoPreviewUrl);
    setPendingCookPhotoBlob(null);
    setPendingCookPhotoPreviewUrl(null);
  };

  const openLogSheetForCreate = () => {
    setLogMode("create");
    setEditingEventId(null);
    setLogDate(todayLocalDateString());
    setLogScoreDigits("");
    setLogNote("");
    setLogPostPublicly(false);
    setPostError(false);
    setCookPhotoError(null);
    setCookPhotoSignedUrl(null);
    clearPendingCookPhoto();
    setShowLogSheet(true);
  };

  // Home's "+ Log cook" -> picker -> choose-a-recipe path arrives here via a
  // freshly pushed "recipe" screen carrying autoOpenLog — open today's
  // unchanged Log a cook sheet immediately rather than requiring a second tap.
  useEffect(() => {
    if (!autoOpenLog) return;
    openLogSheetForCreate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoOpenLog]);

  useEffect(() => {
    if (!toastMessage) return;
    setIncomingToast(toastMessage);
    const t = setTimeout(() => setIncomingToast(null), 1800);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toastMessage]);

  const openLogSheetForEdit = (event: CookEvent) => {
    setLogMode("edit");
    setEditingEventId(event.id);
    setLogDate(event.cookedOn);
    setLogScoreDigits(event.score != null ? event.score.toFixed(1) : "");
    setLogNote(event.note ?? "");
    setLogPostPublicly(false);
    setPostError(false);
    setCookPhotoError(null);
    setCookPhotoSignedUrl(null);
    clearPendingCookPhoto();
    if (event.photoPath) {
      const requestId = ++cookPhotoRequestIdRef.current;
      getCookPhotoSignedUrl(event.photoPath).then((url) => {
        if (cookPhotoRequestIdRef.current === requestId) setCookPhotoSignedUrl(url);
      });
    }
    setShowLogSheet(true);
  };

  // Decimal keypad for score entry: builds a string left-to-right, at most
  // one decimal place, whole-number part capped at 10 (so it can only ever
  // represent 1.0-10.0 or be empty).
  const handleKeypadDigit = (digit: string) => {
    setLogScoreDigits((current) => {
      const dotIndex = current.indexOf(".");
      if (dotIndex !== -1 && current.length - dotIndex > 1) return current; // already has one decimal digit
      if (current === "" && digit === "0") return current; // no leading zero — min score is 1.0
      const candidate = current + digit;
      const wholePart = dotIndex !== -1 ? candidate.slice(0, candidate.indexOf(".")) : candidate;
      if (Number(wholePart) > 10) return current;
      return candidate;
    });
  };

  const handleKeypadDecimal = () => {
    setLogScoreDigits((current) => {
      if (current === "" || current.includes(".")) return current;
      return current + ".";
    });
  };

  const handleKeypadBackspace = () => {
    setLogScoreDigits((current) => current.slice(0, -1));
  };

  // Empty pad = no score. Otherwise clamp into the valid 1.0-10.0 range and
  // round to one decimal place, matching the numeric(3,1) column.
  const parseLogScore = (): number | null => {
    if (logScoreDigits === "" || logScoreDigits === ".") return null;
    const parsed = parseFloat(logScoreDigits);
    if (Number.isNaN(parsed)) return null;
    const clamped = Math.min(10, Math.max(1, parsed));
    return Number(clamped.toFixed(1));
  };

  const closeLogSheet = () => {
    setShowLogSheet(false);
    setEditingEventId(null);
    setLogPostPublicly(false);
    setPostError(false);
    setCookPhotoError(null);
    setCookPhotoSignedUrl(null);
    clearPendingCookPhoto();
    // An unconfirmed crop (file picked, overlay never confirmed/cancelled)
    // must not resurface after the sheet closes.
    setCookCropFile(null);
  };

  const handleSaveLog = async () => {
    if (!recipe.savedId || savingLog || postingLog) return;
    setSavingLog(true);
    setPostError(false);
    setCookPhotoError(null);
    try {
      const score = parseLogScore();
      const note = logNote.trim() || null;
      const cookedOn = logDate || todayLocalDateString();
      let savedEventId: string | null = null;

      if (logMode === "create") {
        const created = await addCookEvent(recipe.savedId.toString(), { cookedOn, score, note });
        if (created) {
          setCookEvents((prev) => sortCookEventsDesc([...prev, created]));
          savedEventId = created.id;
          // The event now exists in the DB — flip to edit mode immediately so
          // that if a downstream step (photo upload or posting) below fails
          // and the sheet stays open, a retried Save updates this same row
          // instead of re-inserting a second cook event.
          setLogMode("edit");
          setEditingEventId(created.id);
          // cook_logged — a cook event was logged for this recipe
          logEvent("cook_logged", { recipe_id: recipe.savedId });
        }
      } else if (editingEventId) {
        await updateCookEvent(editingEventId, { cookedOn, score, note });
        setCookEvents((prev) =>
          sortCookEventsDesc(
            prev.map((e) => (e.id === editingEventId ? { ...e, cookedOn, score, note } : e))
          )
        );
        savedEventId = editingEventId;
      }
      clearRecipeCache?.(categoryKey);

      // Step 2: a photo picked for a brand-new cook was held in state (no
      // event id existed yet to upload against) — upload it now that one
      // does. Gated on pendingCookPhotoBlob itself, not logMode — logMode was
      // already flipped to "edit" above, and this same block must also run on
      // a retried Save after this step previously failed (the blob survives
      // that failure; it's only cleared on success or by closeLogSheet). The
      // cook event above is already durably saved regardless of what happens
      // here. Mirrors logGroupingCook's soft-fail: a photo failure must never
      // block the save or the post below — it just posts/saves photoless,
      // surfaced via a toast after the sheet closes (photoFailed below).
      let photoFailed = false;
      if (pendingCookPhotoBlob && savedEventId) {
        try {
          const { path, version } = await uploadCookPhoto(savedEventId, pendingCookPhotoBlob);
          const uploadedEventId = savedEventId;
          setCookEvents((prev) =>
            prev.map((e) => (e.id === uploadedEventId ? { ...e, photoPath: path, photoVersion: version } : e))
          );
          clearPendingCookPhoto();
        } catch (err) {
          photoFailed = true;
          console.error("Cook photo upload failed (cook will be saved/posted photoless):", err);
        }
      }

      // Step 3: posting is a separate, best-effort step that must never undo
      // the save above — a posting failure here keeps the sheet open with an
      // inline message rather than rolling back or silently dropping the save.
      if (logPostPublicly && savedEventId) {
        setSavingLog(false);
        setPostingLog(true);
        const result = await postCook(savedEventId);
        setPostingLog(false);
        if (!result) {
          setPostError(true);
          return;
        }
        if (result.photoFailed) photoFailed = true;
        const postedId = savedEventId;
        setCookEvents((prev) =>
          prev.map((e) => (e.id === postedId ? { ...e, postId: result.postId } : e))
        );
      }

      closeLogSheet();
      onCookLogged?.(!!fromFeed);
      if (photoFailed) {
        const msg = logPostPublicly
          ? "Posted, but the photo couldn't be attached."
          : "Cook logged, but the photo couldn't be attached.";
        setIncomingToast(msg);
        setTimeout(() => setIncomingToast(null), 1800);
      }
    } catch (err) {
      console.error("Failed to save cook event:", err);
    } finally {
      setSavingLog(false);
      setPostingLog(false);
    }
  };

  const handleDeleteLog = async () => {
    if (!editingEventId) return;
    setDeleteLogError(false);
    const ok = await deleteCookEvent(editingEventId);
    if (!ok) {
      // Matches deleteSavedRecipe's boolean-check convention (AddYourOwn.tsx):
      // false means nothing was removed (storage-sweep failure or a 0-row
      // delete), so don't touch local state or close anything — let the user
      // see the confirm modal's error and retry instead of silently
      // pretending the cook event is gone.
      setDeleteLogError(true);
      return;
    }
    setCookEvents((prev) => prev.filter((e) => e.id !== editingEventId));
    clearRecipeCache?.(categoryKey);
    setConfirmDeleteEvent(false);
    closeLogSheet();
  };

  async function handleShare() {
    if (!recipe.savedId) return;
    setShareError(null);
    const url = await shareRecipeSnapshot(recipe.savedId.toString(), showSharerName);
    if (!url) {
      setShareError("Couldn't share this recipe. Try again.");
      return;
    }

    // share_link_created — recipe share link minted from RecipeCard
    let shareToken: string | undefined;
    try {
      const segments = new URL(url).pathname.split("/").filter(Boolean);
      shareToken = segments[segments.length - 1];
    } catch {
      shareToken = undefined;
    }
    logEvent("share_link_created", { recipe_id: recipe.savedId, share_token: shareToken });

    // Try native share sheet first
    if (navigator.share) {
      try {
        await navigator.share({ url: url });
      } catch (err) {
        // User cancelled — silent fail
      }
    } else {
      // Fallback: copy to clipboard
      try {
        await navigator.clipboard.writeText(url);
        setShareConfirm(true);
        setTimeout(() => setShareConfirm(false), 2000);
      } catch (err) {
        console.error('Clipboard write failed:', err);
      }
    }
  }

  // Toggling persists the new default to profiles.share_show_name (fire-and-
  // forget — a failed write only affects next time's default, never this
  // share, which already reads the local state synchronously).
  function handleToggleShowSharerName() {
    const next = !showSharerName;
    setShowSharerName(next);
    onUpdate?.({ share_show_name: next });
  }

  function openSendSheet() {
    setSendQuery("");
    setSendResults([]);
    setSelectedRecipients(new Map());
    setSendNote("");
    setSendError(null);
    setShowSendSheet(true);
  }

  function closeSendSheet() {
    setShowSendSheet(false);
  }

  function toggleRecipient(profile: ProfileSearchResult) {
    setSelectedRecipients((prev) => {
      const next = new Map(prev);
      if (next.has(profile.id)) {
        next.delete(profile.id);
      } else {
        next.set(profile.id, profile);
      }
      return next;
    });
  }

  // Closes the send sheet, then defers to the existing, unmodified gift-link
  // flow — same function, same behavior, just a second entry point onto it.
  function handleShareLinkFromSendSheet() {
    setShowSendSheet(false);
    handleShare();
  }

  async function handleSendRecipe() {
    if (!recipe.savedId || selectedRecipients.size === 0 || sending) return;
    setSending(true);
    setSendError(null);
    const result = await sendRecipeToFriends(recipe.savedId, Array.from(selectedRecipients.keys()), sendNote.trim());
    setSending(false);
    if (!result) {
      setSendError("Couldn't send. Try again.");
      return;
    }
    // recipe_sent — recipe sent to one or more connections
    logEvent("recipe_sent", { recipe_id: recipe.savedId, recipient_count: selectedRecipients.size });
    setShowSendSheet(false);
    setSentConfirm(true);
    setTimeout(() => setSentConfirm(false), 2000);
  }

  async function handleAddToGroceryList() {
    if (!ingredients.length) return;
    try {
      const insertedItems = await addGroceryItems(
        ingredients.map((i) => ({
          display_name: i.name,
          quantity: i.qty,
          source_recipe_id: recipe.savedId != null ? recipe.savedId.toString() : null,
        }))
      );
      enrichGroceryItems(
        insertedItems.map((i) => ({ id: i.id, display_name: i.displayName, quantity: i.quantity }))
      ).catch((err) => console.error('Grocery enrichment failed:', err));
      setGroceryAddedConfirm(true);
      setTimeout(() => setGroceryAddedConfirm(false), 2000);
    } catch (err) {
      console.error('Failed to add to grocery list:', err);
    }
  }

  async function handlePhotoSelected(file: File, cropRect?: CropRect) {
    if (!recipe.savedId) return;
    setPhotoError(null);
    setPhotoUploading(true);
    try {
      const { url, version } = await uploadRecipePhoto(recipe.savedId, file, cropRect);
      setPhotoUrl(url);
      setPhotoVersion(version);
      clearRecipeCache?.(categoryKey);
    } catch (err) {
      setPhotoError(err instanceof Error ? err.message : "Couldn't upload photo. Please try again.");
    } finally {
      setPhotoUploading(false);
    }
  }

  function handleCameraIconClick() {
    if (photoUrl) {
      setPhotoMenuOpen(true);
    } else {
      photoInputRef.current?.click();
    }
  }

  function handleReplacePhoto() {
    setPhotoMenuOpen(false);
    photoInputRef.current?.click();
  }

  function handlePhotoFileInputChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) {
      setCropFile(file);
    }
  }

  function handleCropCancel() {
    setCropFile(null);
  }

  function handleCropConfirm(cropRect: CropRect) {
    const file = cropFile;
    setCropFile(null);
    if (file) {
      handlePhotoSelected(file, cropRect);
    }
  }

  function handleRemovePhotoRequest() {
    setPhotoMenuOpen(false);
    setConfirmRemovePhoto(true);
  }

  async function handleConfirmRemovePhoto() {
    if (!recipe.savedId) return;
    setConfirmRemovePhoto(false);
    setPhotoError(null);
    setPhotoRemoving(true);
    try {
      const version = await removeRecipePhoto(recipe.savedId);
      setPhotoUrl(null);
      setPhotoVersion(version);
      clearRecipeCache?.(categoryKey);
    } catch (err) {
      setPhotoError(err instanceof Error ? err.message : "Couldn't remove photo. Please try again.");
    } finally {
      setPhotoRemoving(false);
    }
  }

  // ---- Cook photo (log sheet) ----
  // Entirely separate state/handlers from the recipe hero photo above: a
  // different bucket (cook-photos-private, private), a different path shape,
  // and display is always via a just-in-time signed URL, never getPublicUrl().
  // Edit mode uploads immediately (a real cook_event id already exists).
  // Create mode has no id yet, so the cropped photo is held in
  // pendingCookPhotoBlob and uploaded by handleSaveLog once the event is saved.
  function handleCookCameraIconClick() {
    cookPhotoInputRef.current?.click();
  }

  function handleCookReplacePhoto() {
    cookPhotoInputRef.current?.click();
  }

  function handleCookPhotoFileInputChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) setCookCropFile(file);
  }

  function handleCookCropCancel() {
    setCookCropFile(null);
  }

  function handleCookCropConfirm(cropRect: CropRect) {
    const file = cookCropFile;
    setCookCropFile(null);
    if (!file) return;
    if (logMode === "edit" && editingEventId) {
      handleCookPhotoSelected(file, cropRect);
    } else {
      handleCookPhotoPicked(file, cropRect);
    }
  }

  async function handleCookPhotoSelected(file: File, cropRect?: CropRect) {
    if (!editingEventId) return;
    setCookPhotoError(null);
    setCookPhotoUploading(true);
    try {
      const { path, version } = await uploadCookPhoto(editingEventId, file, cropRect);
      setCookEvents((prev) =>
        prev.map((e) => (e.id === editingEventId ? { ...e, photoPath: path, photoVersion: version } : e))
      );
      // Supersede any stale unsaved pending Blob from an earlier failed
      // create-mode photo upload (logMode may have since flipped to "edit") —
      // this freshly-uploaded photo should win, not a retry of the old one.
      clearPendingCookPhoto();
      const requestId = ++cookPhotoRequestIdRef.current;
      const url = await getCookPhotoSignedUrl(path);
      if (cookPhotoRequestIdRef.current === requestId) setCookPhotoSignedUrl(url);
    } catch (err) {
      setCookPhotoError(err instanceof Error ? err.message : "Couldn't upload photo. Please try again.");
    } finally {
      setCookPhotoUploading(false);
    }
  }

  // Create mode: no cook_event id exists yet, so nothing can be uploaded.
  // Crop/compress now (so the preview matches exactly what gets uploaded
  // later) and hold the result in state; handleSaveLog uploads it after the
  // event is saved.
  async function handleCookPhotoPicked(file: File, cropRect?: CropRect) {
    setCookPhotoError(null);
    setCookPhotoUploading(true);
    try {
      const compressed = await compressImageFile(file, cropRect);
      if (pendingCookPhotoPreviewUrl) URL.revokeObjectURL(pendingCookPhotoPreviewUrl);
      setPendingCookPhotoBlob(compressed);
      setPendingCookPhotoPreviewUrl(URL.createObjectURL(compressed));
    } catch (err) {
      setCookPhotoError(err instanceof Error ? err.message : "Couldn't process this photo. Please try again.");
    } finally {
      setCookPhotoUploading(false);
    }
  }

  function handleCookRemovePhotoRequest() {
    // Gated on pendingCookPhotoBlob itself, not logMode — logMode may already
    // be "edit" here (flipped right after a brand-new cook's insert) while
    // this photo is still only a local, not-yet-uploaded Blob. In that case
    // there's nothing in storage yet, so no confirmation is needed.
    if (pendingCookPhotoBlob) {
      clearPendingCookPhoto();
    } else {
      setConfirmRemoveCookPhoto(true);
    }
  }

  async function handleConfirmRemoveCookPhoto() {
    if (!editingEventId) return;
    setConfirmRemoveCookPhoto(false);
    setCookPhotoError(null);
    setCookPhotoRemoving(true);
    try {
      const version = await removeCookPhoto(editingEventId);
      setCookEvents((prev) =>
        prev.map((e) => (e.id === editingEventId ? { ...e, photoPath: null, photoVersion: version } : e))
      );
      setCookPhotoSignedUrl(null);
    } catch (err) {
      setCookPhotoError(err instanceof Error ? err.message : "Couldn't remove photo. Please try again.");
    } finally {
      setCookPhotoRemoving(false);
    }
  }

  // ---- Remove post (History tab) ----
  function openRemovePostConfirm(postId: string) {
    setRemovePostError(false);
    setConfirmRemovePost(postId);
  }

  async function handleRemovePost() {
    if (!confirmRemovePost) return;
    setRemovePostError(false);
    setRemovingPost(true);
    const postId = confirmRemovePost;
    const ok = await unpostCook(postId);
    setRemovingPost(false);
    if (!ok) {
      setRemovePostError(true);
      return;
    }
    setCookEvents((prev) => prev.map((e) => (e.postId === postId ? { ...e, postId: null } : e)));
    clearRecipeCache?.(categoryKey);
    setConfirmRemovePost(null);
  }

  const handleChatIconClick = () => {
    setShowChatInput(true);
  };

  const handleChatSend = () => {
    if (!chatQuestion.trim() || !transferToRecipeChat || !recipe.savedId) return;

    // Build SavedRecipe object from card data
    const savedRecipe: SavedRecipe = {
      id: recipe.savedId!,
      title: recipe.title,
      description: recipe.description,
      category: categoryKey,
      ingredients: recipe.ingredients ?? [],
      steps: recipe.steps ?? [],
      createdAt: new Date().toISOString(),
    };

    // riff_started — chat-from-recipe message sent, handing off to Build
    logEvent("riff_started", { recipe_id: recipe.savedId });

    // Transfer to Build with question (App-level function handles seeding + navigation)
    transferToRecipeChat(savedRecipe, chatQuestion, () => {
      setShowChatInput(false);
    });

    // Clean up local state
    setShowChatInput(false);
    setChatQuestion("");
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      <div style={{ flex: 1, overflowY: "auto" }}>
        {/* Hero */}
        <div style={{ padding: "4px 24px 20px", flexShrink: 0 }}>
          {/* Top row - back and actions */}
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 20 }}>
            <button
              onClick={back}
              aria-label="Back"
              style={{ background: "transparent", border: "none", padding: 0, cursor: "pointer", display: "flex", alignItems: "center" }}
            >
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="rgba(35,60,0,0.6)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="15 18 9 12 15 6" />
              </svg>
            </button>
            <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
              {editable && (
                <button
                  onClick={openSendSheet}
                  aria-label="Share"
                  style={{ background: "transparent", border: "none", padding: 0, cursor: "pointer", display: "flex", alignItems: "center" }}
                >
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="rgba(35,60,0,0.5)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                    <circle cx="18" cy="5" r="3" />
                    <circle cx="6" cy="12" r="3" />
                    <circle cx="18" cy="19" r="3" />
                    <line x1="8.59" y1="13.51" x2="15.42" y2="17.49" />
                    <line x1="15.41" y1="6.51" x2="8.59" y2="10.49" />
                  </svg>
                </button>
              )}
              {editable && (
                <button
                  onClick={() => push({ name: "addown", editRecipe: recipe, editCategoryLabel: categoryLabel })}
                  aria-label="Edit"
                  style={{ background: "transparent", border: "none", padding: 0, cursor: "pointer", display: "flex", alignItems: "center" }}
                >
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="rgba(35,60,0,0.5)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7" />
                    <path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z" />
                  </svg>
                </button>
              )}
              {editable && (
                <div style={{ position: "relative", display: "flex", alignItems: "center" }}>
                  <input
                    ref={photoInputRef}
                    type="file"
                    accept="image/*"
                    onChange={handlePhotoFileInputChange}
                    style={{ display: "none" }}
                  />
                  <button
                    onClick={handleCameraIconClick}
                    aria-label="Recipe photo"
                    style={{ background: "transparent", border: "none", padding: 0, cursor: "pointer", display: "flex", alignItems: "center" }}
                  >
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="rgba(35,60,0,0.5)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M23 19a2 2 0 01-2 2H3a2 2 0 01-2-2V8a2 2 0 012-2h4l2-3h6l2 3h4a2 2 0 012 2z" />
                      <circle cx="12" cy="13" r="4" />
                    </svg>
                  </button>
                  {photoMenuOpen && (
                    <>
                      <div
                        onClick={() => setPhotoMenuOpen(false)}
                        style={{ position: "fixed", inset: 0, zIndex: 25 }}
                      />
                      <div style={{
                        position: "absolute",
                        top: "calc(100% + 6px)",
                        right: 0,
                        background: "#FAF7F2",
                        borderRadius: 12,
                        border: "0.5px solid rgba(35,60,0,0.1)",
                        boxShadow: "0 4px 16px rgba(0,0,0,0.15)",
                        overflow: "hidden",
                        zIndex: 26,
                        minWidth: 150,
                      }}>
                        <button
                          onClick={handleReplacePhoto}
                          style={{
                            display: "block",
                            width: "100%",
                            textAlign: "left",
                            padding: "12px 16px",
                            background: "transparent",
                            border: "none",
                            fontFamily: "'Inter', sans-serif",
                            fontSize: 14,
                            fontWeight: 500,
                            color: "#233C00",
                            cursor: "pointer",
                          }}
                        >
                          Replace photo
                        </button>
                        <button
                          onClick={handleRemovePhotoRequest}
                          style={{
                            display: "block",
                            width: "100%",
                            textAlign: "left",
                            padding: "12px 16px",
                            background: "transparent",
                            border: "none",
                            borderTop: "0.5px solid rgba(35,60,0,0.08)",
                            fontFamily: "'Inter', sans-serif",
                            fontSize: 14,
                            fontWeight: 500,
                            color: "#B85C5C",
                            cursor: "pointer",
                          }}
                        >
                          Remove photo
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )}
              {editable && ingredients.length > 0 && (
                <button
                  onClick={handleAddToGroceryList}
                  aria-label="Add to grocery list"
                  style={{ background: "transparent", border: "none", padding: 0, cursor: "pointer", display: "flex", alignItems: "center" }}
                >
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="rgba(35,60,0,0.5)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                    <circle cx="9" cy="21" r="1" />
                    <circle cx="20" cy="21" r="1" />
                    <path d="M1 1h4l2.68 13.39a2 2 0 002 1.61h9.72a2 2 0 002-1.61L23 6H6" />
                  </svg>
                </button>
              )}
            </div>
          </div>

          {shareError && (
            <div style={{ marginBottom: 12, fontFamily: "Inter, sans-serif", fontSize: 12, color: "#B85C5C" }}>
              {shareError}
            </div>
          )}

          {/* Hero photo — renders only when there's a photo, an in-flight
              upload/remove, or an error to show; a recipe with photo_url
              null and no in-flight action renders none of this, unchanged
              from before this feature existed. */}
          {(photoUrl || photoUploading || photoRemoving || photoError) && (
            <div style={{ marginBottom: 18 }}>
              {(photoUrl || photoUploading || photoRemoving || (photoError && !photoUrl)) && (
                <div style={{
                  position: "relative",
                  width: "100%",
                  aspectRatio: "4 / 3",
                  borderRadius: 30,
                  overflow: "hidden",
                  background: "rgba(35,60,0,0.06)",
                }}>
                  {photoUrl && (
                    <img
                      src={`${photoUrl}?v=${photoVersion}`}
                      alt=""
                      style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
                    />
                  )}
                  {(photoUploading || photoRemoving) && (
                    <div style={{
                      position: "absolute",
                      inset: 0,
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: 8,
                      background: photoUrl ? "rgba(35,60,0,0.35)" : "transparent",
                    }}>
                      <div style={{
                        width: 16, height: 16,
                        border: photoUrl ? "1.5px solid rgba(254,231,192,0.4)" : "1.5px solid rgba(35,60,0,0.25)",
                        borderTopColor: photoUrl ? "#FEE7C0" : "rgba(35,60,0,0.6)",
                        borderRadius: "50%",
                        animation: "photoUploadSpin 0.8s linear infinite",
                      }} />
                      <span style={{
                        fontFamily: "Inter, sans-serif",
                        fontSize: 12,
                        fontWeight: 500,
                        letterSpacing: "0.04em",
                        color: photoUrl ? "#FEE7C0" : "rgba(35,60,0,0.6)",
                      }}>
                        {photoRemoving ? "Removing photo…" : "Uploading photo…"}
                      </span>
                      <style>{`@keyframes photoUploadSpin { to { transform: rotate(360deg); } }`}</style>
                    </div>
                  )}
                  {photoError && !photoUrl && !photoUploading && !photoRemoving && (
                    <div style={{
                      position: "absolute",
                      inset: 0,
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      padding: 16,
                      textAlign: "center",
                    }}>
                      <span style={{ fontFamily: "Inter, sans-serif", fontSize: 12, color: "#B85C5C" }}>
                        {photoError}
                      </span>
                    </div>
                  )}
                </div>
              )}
              {photoError && photoUrl && !photoUploading && !photoRemoving && (
                <div style={{ marginTop: 8, fontFamily: "Inter, sans-serif", fontSize: 12, color: "#B85C5C" }}>
                  {photoError}
                </div>
              )}
            </div>
          )}

          {/* Category label */}
          <div style={{
            fontFamily: "Inter, sans-serif",
            fontSize: 11,
            fontWeight: 500,
            letterSpacing: "0.12em",
            textTransform: "uppercase",
            color: "rgba(35,60,0,0.35)",
            marginBottom: 6,
          }}>
            {recipe.category}
          </div>

          {/* Title */}
          <div style={{ marginBottom: 8 }}>
            <div style={{
              fontFamily: "Inter, sans-serif",
              fontStyle: "normal",
              fontSize: 28,
              fontWeight: 700,
              letterSpacing: "0.04em",
              textTransform: "capitalize",
              color: "#233C00",
              lineHeight: 1.1,
            }}>
              {recipe.title}
            </div>
          </div>

          {recipe.inspired_by_name && (
            <div style={{
              fontFamily: "Inter, sans-serif",
              fontSize: 12,
              fontWeight: 500,
              color: "rgba(35,60,0,0.5)",
              marginBottom: 12,
            }}>
              inspired by {recipe.inspired_by_name}
            </div>
          )}

          {/* Description */}
          <div style={{
            fontFamily: "Fraunces, serif",
            fontStyle: "italic",
            fontWeight: 300,
            fontSize: 15,
            color: "rgba(35,60,0,0.55)",
            lineHeight: 1.5,
            marginBottom: 18,
          }}>
            {recipe.description}
          </div>

          {/* Headline rating */}
          {headlineRating != null && (
            <div style={{ display: "flex", alignItems: "baseline", gap: 6, marginBottom: 18 }}>
              <span style={{
                fontFamily: "Inter, sans-serif",
                fontSize: 11,
                fontWeight: 500,
                letterSpacing: "0.12em",
                textTransform: "uppercase",
                color: "rgba(35,60,0,0.35)",
                lineHeight: 1,
              }}>
                Rating
              </span>
              <span style={{
                fontFamily: "Inter, sans-serif",
                fontSize: 13,
                fontWeight: 500,
                fontVariantNumeric: "tabular-nums",
                color: "#233C00",
                lineHeight: 1,
              }}>
                {headlineRating.toFixed(1)}
              </span>
            </div>
          )}

          {/* Log cook — moved here from the History tab (same style/label,
              unchanged) so it sits under the rating row, or directly under
              the description when there's no rating yet (this block simply
              renders nothing in that case, so the button lands right after
              the description above). */}
          {editable && (
            <button
              onClick={() => setShowLogTypePicker(true)}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                padding: "10px 16px",
                marginBottom: 18,
                background: "#233C00",
                border: "none",
                borderRadius: 10,
                color: "#FEE7C0",
                fontFamily: "Inter, sans-serif",
                fontSize: 12,
                fontWeight: 500,
                letterSpacing: "0.06em",
                textTransform: "uppercase",
                cursor: "pointer",
              }}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#FEE7C0" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                <line x1="12" y1="5" x2="12" y2="19" />
                <line x1="5" y1="12" x2="19" y2="12" />
              </svg>
              Log cook
            </button>
          )}

          {/* Meta row */}
          {recipe.yield && (
            <div style={{ display: "flex", gap: 24 }}>
              <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                <div style={{
                  fontFamily: "Inter, sans-serif",
                  fontSize: 10,
                  fontWeight: 500,
                  letterSpacing: "0.1em",
                  textTransform: "uppercase",
                  color: "rgba(35,60,0,0.3)",
                }}>
                  Yield
                </div>
                <div style={{
                  fontFamily: "Inter, sans-serif",
                  fontSize: 14,
                  fontWeight: 500,
                  color: "#233C00",
                }}>
                  {recipe.yield}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Tabs - left-aligned with underlines */}
        <div style={{
          display: "flex",
          padding: "20px 24px 0",
          flexShrink: 0,
          gap: 28,
          borderBottom: "1px solid rgba(35,60,0,0.08)",
          position: "sticky",
          top: 0,
          zIndex: 10,
          background: "#FAF7F2",
        }}>
          <button
            onClick={() => setTab("ingredients")}
            style={{
              paddingBottom: 12,
              fontFamily: "Inter, sans-serif",
              fontSize: 11,
              fontWeight: 500,
              letterSpacing: "0.08em",
              textTransform: "uppercase",
              color: tab === "ingredients" ? "#233C00" : "rgba(35,60,0,0.3)",
              position: "relative",
              cursor: "pointer",
              background: "transparent",
              border: "none",
            }}
          >
            Ingredients
            {tab === "ingredients" && (
              <div style={{
                position: "absolute",
                bottom: -1,
                left: 0,
                right: 0,
                height: 1.5,
                background: "#233C00",
                borderRadius: 2,
              }} />
            )}
          </button>
          <button
            onClick={() => setTab("steps")}
            style={{
              paddingBottom: 12,
              fontFamily: "Inter, sans-serif",
              fontSize: 11,
              fontWeight: 500,
              letterSpacing: "0.08em",
              textTransform: "uppercase",
              color: tab === "steps" ? "#233C00" : "rgba(35,60,0,0.3)",
              position: "relative",
              cursor: "pointer",
              background: "transparent",
              border: "none",
            }}
          >
            Steps
            {tab === "steps" && (
              <div style={{
                position: "absolute",
                bottom: -1,
                left: 0,
                right: 0,
                height: 1.5,
                background: "#233C00",
                borderRadius: 2,
              }} />
            )}
          </button>
          <button
            onClick={() => setTab("history")}
            style={{
              paddingBottom: 12,
              fontFamily: "Inter, sans-serif",
              fontSize: 11,
              fontWeight: 500,
              letterSpacing: "0.08em",
              textTransform: "uppercase",
              color: tab === "history" ? "#233C00" : "rgba(35,60,0,0.3)",
              position: "relative",
              cursor: "pointer",
              background: "transparent",
              border: "none",
            }}
          >
            History
            {tab === "history" && (
              <div style={{
                position: "absolute",
                bottom: -1,
                left: 0,
                right: 0,
                height: 1.5,
                background: "#233C00",
                borderRadius: 2,
              }} />
            )}
          </button>
          {wantsPairings && (
            <button
              onClick={() => setTab("pairings")}
              style={{
                paddingBottom: 12,
                fontFamily: "Inter, sans-serif",
                fontSize: 11,
                fontWeight: 500,
                letterSpacing: "0.08em",
                textTransform: "uppercase",
                color: tab === "pairings" ? "#233C00" : "rgba(35,60,0,0.3)",
                position: "relative",
                cursor: "pointer",
                background: "transparent",
                border: "none",
              }}
            >
              Pairings
              {tab === "pairings" && (
                <div style={{
                  position: "absolute",
                  bottom: -1,
                  left: 0,
                  right: 0,
                  height: 1.5,
                  background: "#233C00",
                  borderRadius: 2,
                }} />
              )}
            </button>
          )}
        </div>

        {/* Tab content */}
        <div style={{ paddingTop: 4 }}>
          <div style={{ display: tab === "ingredients" ? "block" : "none" }}>
            {ingredients.map((i, idx) => (
              <div key={idx} style={{
                display: "flex",
                flexDirection: "row",
                alignItems: "flex-start",
                justifyContent: "space-between",
                gap: 8,
                padding: "12px 24px",
                borderBottom: idx === ingredients.length - 1 ? "none" : "1px dotted rgba(35,60,0,0.1)",
              }}>
                <span style={{
                  fontFamily: "Inter, sans-serif",
                  fontSize: 15,
                  fontWeight: 400,
                  color: "#233C00",
                  textAlign: "left",
                  flex: 1,
                  maxWidth: "58%",
                }}>{i.name}</span>
                <span style={{
                  fontFamily: "Inter, sans-serif",
                  fontSize: 14,
                  fontWeight: 500,
                  fontVariantNumeric: "tabular-nums",
                  color: "rgba(35,60,0,0.4)",
                  textAlign: "right",
                  flexShrink: 0,
                  maxWidth: "40%",
                }}>{i.qty}</span>
              </div>
            ))}
            {ingredients.length === 0 && (
              <p style={{
                fontFamily: "Inter, sans-serif",
                fontSize: 13,
                color: "rgba(35,60,0,0.4)",
                padding: "20px 24px",
              }}>No ingredients yet.</p>
            )}
          </div>
          <div style={{ display: tab === "steps" ? "block" : "none", padding: "20px 24px" }}>
            {steps.some((s) => !!normalizeStep(s).title.trim()) && (
              <div style={{
                fontFamily: "Fraunces, serif",
                fontStyle: "italic",
                fontWeight: 300,
                fontSize: 15,
                color: "rgba(35,60,0,0.55)",
                lineHeight: 1.5,
                marginBottom: 18,
              }}>
                Tap each step for details
              </div>
            )}
            {steps.map((s, idx) => {
              const normalized = normalizeStep(s);
              const hasTitle = !!(normalized.title && normalized.title.trim().length > 0);
              const isExpanded = expandedSteps.has(idx);

              if (!hasTitle) {
                return (
                  <div key={idx} style={{
                    display: "flex",
                    gap: 14,
                    alignItems: "flex-start",
                    marginBottom: idx === steps.length - 1 ? 0 : 20,
                  }}>
                    <span style={{
                      fontFamily: "Inter, sans-serif",
                      fontSize: 18,
                      fontWeight: 500,
                      color: "rgba(35,60,0,0.3)",
                      flexShrink: 0,
                      lineHeight: 1.4,
                    }}>
                      {idx + 1}
                    </span>
                    <p style={{
                      fontFamily: "Inter, sans-serif",
                      fontSize: 14,
                      color: "#233C00",
                      lineHeight: 1.6,
                      margin: 0,
                    }}>{normalized.instruction}</p>
                  </div>
                );
              }

              return (
                <div key={idx} style={{ marginBottom: idx === steps.length - 1 ? 0 : 10 }}>
                  <button
                    onClick={() => toggleStep(idx)}
                    style={{
                      width: "100%",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 10,
                      padding: "12px 14px",
                      background: "rgba(35,60,0,0.03)",
                      border: "1px solid rgba(35,60,0,0.08)",
                      borderRadius: isExpanded ? "10px 10px 0 0" : 10,
                      borderBottom: isExpanded ? "none" : "1px solid rgba(35,60,0,0.08)",
                      cursor: "pointer",
                    }}
                  >
                    <span style={{
                      fontFamily: "Inter, sans-serif",
                      fontSize: 14,
                      fontWeight: 500,
                      color: "#233C00",
                      textAlign: "left",
                    }}>{idx + 1}) {normalized.title}</span>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="rgba(35,60,0,0.25)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" style={{
                      transform: isExpanded ? "rotate(90deg)" : "rotate(0deg)",
                      transition: "transform 200ms ease",
                      flexShrink: 0,
                    }}>
                      <polyline points="9 18 15 12 9 6" />
                    </svg>
                  </button>
                  {isExpanded && (
                    <div style={{
                      background: "rgba(35,60,0,0.03)",
                      border: "1px solid rgba(35,60,0,0.08)",
                      borderTop: "none",
                      borderRadius: "0 0 10px 10px",
                      padding: "12px 14px",
                    }}>
                      <p style={{
                        fontFamily: "Inter, sans-serif",
                        fontSize: 14,
                        color: "#233C00",
                        lineHeight: 1.6,
                        margin: 0,
                      }}>{normalized.instruction}</p>
                    </div>
                  )}
                </div>
              );
            })}
            {steps.length === 0 && (
              <p style={{
                fontFamily: "Inter, sans-serif",
                fontSize: 13,
                color: "rgba(35,60,0,0.4)",
              }}>No steps yet.</p>
            )}
          </div>
          <div style={{ display: tab === "history" ? "block" : "none", padding: "20px 24px" }}>
            {cookEvents.map((event, idx) => {
              const hasNote = !!(event.note && event.note.trim().length > 0);
              const isExpanded = expandedCookEvents.has(event.id);

              if (!hasNote) {
                return (
                  <div key={event.id} style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    padding: "12px 0",
                    borderBottom: idx === cookEvents.length - 1 ? "none" : "1px dotted rgba(35,60,0,0.1)",
                  }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <span style={{
                        fontFamily: "Inter, sans-serif",
                        fontSize: 14,
                        fontWeight: 400,
                        color: "#233C00",
                      }}>{formatCookedOn(event.cookedOn)}</span>
                      {event.postId && (
                        <span style={{
                          fontFamily: "Inter, sans-serif",
                          fontSize: 9,
                          fontWeight: 600,
                          letterSpacing: "0.08em",
                          textTransform: "uppercase",
                          color: "#233C00",
                          background: "rgba(35,60,0,0.08)",
                          padding: "3px 6px",
                          borderRadius: 6,
                        }}>Posted</span>
                      )}
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                      {event.score != null && (
                        <span style={{
                          fontFamily: "Inter, sans-serif",
                          fontSize: 14,
                          fontWeight: 500,
                          fontVariantNumeric: "tabular-nums",
                          color: "rgba(35,60,0,0.4)",
                        }}>{event.score.toFixed(1)}</span>
                      )}
                      <button
                        onClick={() => openLogSheetForEdit(event)}
                        aria-label="Edit this cook"
                        style={{ background: "transparent", border: "none", padding: 0, cursor: "pointer", display: "flex", alignItems: "center" }}
                      >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="rgba(35,60,0,0.3)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7" />
                          <path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z" />
                        </svg>
                      </button>
                    </div>
                  </div>
                );
              }

              return (
                <div key={event.id} style={{ marginBottom: idx === cookEvents.length - 1 ? 0 : 10 }}>
                  <button
                    onClick={() => toggleCookEvent(event.id)}
                    style={{
                      width: "100%",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 10,
                      padding: "12px 14px",
                      background: "rgba(35,60,0,0.03)",
                      border: "1px solid rgba(35,60,0,0.08)",
                      borderRadius: isExpanded ? "10px 10px 0 0" : 10,
                      borderBottom: isExpanded ? "none" : "1px solid rgba(35,60,0,0.08)",
                      cursor: "pointer",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <span style={{
                        fontFamily: "Inter, sans-serif",
                        fontSize: 14,
                        fontWeight: 400,
                        color: "#233C00",
                      }}>{formatCookedOn(event.cookedOn)}</span>
                      {event.postId && (
                        <span style={{
                          fontFamily: "Inter, sans-serif",
                          fontSize: 9,
                          fontWeight: 600,
                          letterSpacing: "0.08em",
                          textTransform: "uppercase",
                          color: "#233C00",
                          background: "rgba(35,60,0,0.08)",
                          padding: "3px 6px",
                          borderRadius: 6,
                        }}>Posted</span>
                      )}
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                      {event.score != null && (
                        <span style={{
                          fontFamily: "Inter, sans-serif",
                          fontSize: 14,
                          fontWeight: 500,
                          fontVariantNumeric: "tabular-nums",
                          color: "rgba(35,60,0,0.4)",
                        }}>{event.score.toFixed(1)}</span>
                      )}
                      <span
                        role="button"
                        aria-label="Edit this cook"
                        onClick={(e) => {
                          e.stopPropagation();
                          openLogSheetForEdit(event);
                        }}
                        style={{ display: "flex", alignItems: "center", cursor: "pointer" }}
                      >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="rgba(35,60,0,0.3)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7" />
                          <path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z" />
                        </svg>
                      </span>
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="rgba(35,60,0,0.25)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" style={{
                        transform: isExpanded ? "rotate(90deg)" : "rotate(0deg)",
                        transition: "transform 200ms ease",
                        flexShrink: 0,
                      }}>
                        <polyline points="9 18 15 12 9 6" />
                      </svg>
                    </div>
                  </button>
                  {isExpanded && (
                    <div style={{
                      background: "rgba(35,60,0,0.03)",
                      border: "1px solid rgba(35,60,0,0.08)",
                      borderTop: "none",
                      borderRadius: "0 0 10px 10px",
                      padding: "12px 14px",
                    }}>
                      <p style={{
                        fontFamily: "Fraunces, serif",
                        fontStyle: "italic",
                        fontWeight: 300,
                        fontSize: 14,
                        color: "rgba(35,60,0,0.6)",
                        margin: 0,
                        lineHeight: 1.5,
                      }}>{event.note}</p>
                    </div>
                  )}
                </div>
              );
            })}
            {cookEvents.length === 0 && (
              <p style={{
                fontFamily: "Fraunces, serif",
                fontStyle: "italic",
                fontWeight: 300,
                fontSize: 14,
                color: "rgba(35,60,0,0.35)",
              }}>no cooks logged yet.</p>
            )}
          </div>
          {wantsPairings && (
            <div style={{ display: tab === "pairings" ? "block" : "none", padding: "20px 24px" }}>
              {(pairingsState.status === "idle" || pairingsState.status === "loading") && (
                <p style={{
                  fontFamily: "Inter, sans-serif",
                  fontSize: 13,
                  color: "rgba(35,60,0,0.4)",
                }}>Loading pairings…</p>
              )}
              {pairingsState.status === "failed" && (
                <>
                  <p style={{
                    fontFamily: "Inter, sans-serif",
                    fontSize: 13,
                    color: "rgba(35,60,0,0.4)",
                    marginBottom: 12,
                  }}>Couldn't come up with pairings right now.</p>
                  <button
                    onClick={handleRetryPairings}
                    style={{
                      background: "transparent",
                      border: "none",
                      padding: 0,
                      cursor: "pointer",
                      fontFamily: "Inter, sans-serif",
                      fontSize: 14,
                      fontWeight: 500,
                      color: "rgba(35,60,0,0.5)",
                    }}
                  >
                    Try again
                  </button>
                </>
              )}
              {pairingsState.status === "ok" && (
                regeneratingPairings ? (
                  <p style={{
                    fontFamily: "Inter, sans-serif",
                    fontSize: 13,
                    color: "rgba(35,60,0,0.4)",
                  }}>Loading pairings…</p>
                ) : (
                  <>
                    {pairingsState.items.map((item, idx) => {
                      const isExpanded = expandedPairings.has(idx);
                      return (
                        <div key={idx} style={{ marginBottom: idx === pairingsState.items.length - 1 ? 0 : 10 }}>
                          <button
                            onClick={() => togglePairing(idx)}
                            style={{
                              width: "100%",
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: 10,
                              padding: "12px 14px",
                              background: "rgba(35,60,0,0.03)",
                              border: "1px solid rgba(35,60,0,0.08)",
                              borderRadius: isExpanded ? "10px 10px 0 0" : 10,
                              borderBottom: isExpanded ? "none" : "1px solid rgba(35,60,0,0.08)",
                              cursor: "pointer",
                            }}
                          >
                            <span style={{
                              fontFamily: "Inter, sans-serif",
                              fontSize: 14,
                              fontWeight: 500,
                              color: "#233C00",
                              textAlign: "left",
                            }}>{item.name}</span>
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="rgba(35,60,0,0.25)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" style={{
                              transform: isExpanded ? "rotate(90deg)" : "rotate(0deg)",
                              transition: "transform 200ms ease",
                              flexShrink: 0,
                            }}>
                              <polyline points="9 18 15 12 9 6" />
                            </svg>
                          </button>
                          {isExpanded && (
                            <div style={{
                              background: "rgba(35,60,0,0.03)",
                              border: "1px solid rgba(35,60,0,0.08)",
                              borderTop: "none",
                              borderRadius: "0 0 10px 10px",
                              padding: "12px 14px",
                            }}>
                              <p style={{
                                fontFamily: "Inter, sans-serif",
                                fontSize: 14,
                                color: "#233C00",
                                lineHeight: 1.6,
                                margin: 0,
                              }}>{item.why}</p>
                            </div>
                          )}
                        </div>
                      );
                    })}
                    <button
                      onClick={handleRegeneratePairings}
                      style={{
                        display: "block",
                        marginTop: 14,
                        background: "transparent",
                        border: "none",
                        padding: 0,
                        cursor: "pointer",
                        fontFamily: "Inter, sans-serif",
                        fontSize: 14,
                        fontWeight: 500,
                        color: "rgba(35,60,0,0.5)",
                      }}
                    >
                      Suggest different pairings
                    </button>
                    {regenerateFailed && (
                      <p style={{
                        fontFamily: "Inter, sans-serif",
                        fontSize: 12,
                        color: "#B85C5C",
                        marginTop: 8,
                      }}>Couldn't find different ones right now.</p>
                    )}
                  </>
                )
              )}
            </div>
          )}
        </div>
      </div>

      {/* Remove-photo confirmation modal */}
      {confirmRemovePhoto && (
        <div
          onClick={() => setConfirmRemovePhoto(false)}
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
              marginBottom: 12,
            }}>
              Remove this photo?
            </div>
            <button
              onClick={() => setConfirmRemovePhoto(false)}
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
              onClick={handleConfirmRemovePhoto}
              style={{
                width: "100%",
                padding: "12px",
                borderRadius: 10,
                background: "#B85C5C",
                border: "none",
                color: "#FAF7F2",
                fontFamily: "'Inter', sans-serif",
                fontSize: 13,
                fontWeight: 500,
                cursor: "pointer",
              }}
            >
              Remove
            </button>
          </div>
        </div>
      )}

      <LogCookTypePicker
        open={showLogTypePicker}
        onClose={() => setShowLogTypePicker(false)}
        preselectedRecipeTitle={recipe.title}
        hasPlans={hasPlans ?? false}
        onPickRecipe={() => {
          setShowLogTypePicker(false);
          openLogSheetForCreate();
        }}
        onPickDish={() => {
          setShowLogTypePicker(false);
          push({ name: "dishScreen", recipe });
        }}
        onPickMenu={() => {
          setShowLogTypePicker(false);
          push({ name: "menuScreen", recipe });
        }}
        onStartFromSaved={() => {
          setShowLogTypePicker(false);
          push({ name: "chooseDishOrMenu" });
        }}
      />

      {/* Log-cook create/edit sheet */}
      {showLogSheet && (
        <>
          <style>{`
            @keyframes tipsy-fade { from { opacity: 0; } to { opacity: 1; } }
            @keyframes tipsy-slideup { from { transform: translateY(100%); } to { transform: translateY(0); } }
          `}</style>
          <div
            onClick={closeLogSheet}
            style={{
              position: "fixed",
              top: 0,
              left: 0,
              right: 0,
              bottom: 64, // nav-bar clearance — anchor to the real viewport, not the padded screen layer (see ScreenStage)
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
                width: "100%",
                maxHeight: "85vh",
                display: "flex",
                flexDirection: "column",
                position: "relative",
                animation: "tipsy-slideup 0.32s cubic-bezier(0.32, 0.72, 0, 1)",
              }}
            >
              <button
                onClick={closeLogSheet}
                aria-label="Close"
                style={{
                  position: "absolute",
                  top: 14,
                  right: 16,
                  width: 32,
                  height: 32,
                  minWidth: 32,
                  borderRadius: "50%",
                  background: "rgba(35,60,0,0.06)",
                  border: "none",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  cursor: "pointer",
                  zIndex: 1,
                }}
              >
                <IconX size={16} stroke={1.75} color="rgba(35,60,0,0.6)" />
              </button>
              {/* Scrollable content */}
              <div style={{ overflowY: "auto", minHeight: 0, flex: "1 1 auto", padding: "16px 20px 0" }}>
              {/* Handle */}
              <div style={{ width: 36, height: 4, borderRadius: 2, background: "rgba(35,60,0,0.15)", margin: "0 auto 20px" }} />

              {/* Title */}
              <div style={{
                fontFamily: "'Inter', sans-serif",
                fontSize: 16,
                fontWeight: 700,
                letterSpacing: "0.04em",
                textTransform: "uppercase",
                color: "#233C00",
                textAlign: "center",
                marginBottom: 20,
              }}>
                {logMode === "create" ? "Log a cook" : "Edit this cook"}
              </div>

              {/* Post publicly — hidden once this cook already has a post:
                  there is no UPDATE policy on cook_posts, so re-toggling
                  could only ever create a second, duplicate post (blocked by
                  the DB's one-post-per-cook_event UNIQUE constraint anyway),
                  never edit the existing one. Instead, a posted cook shows
                  its posted state plus a "Remove post" button that reuses
                  the existing confirm-modal/unpostCook flow; a successful
                  removal nulls out editingEvent.postId, so this block falls
                  back to the normal toggle automatically. */}
              {editingEvent?.postId ? (
                <div style={{
                  marginBottom: 20,
                  padding: "12px 14px",
                  background: "rgba(35,60,0,0.05)",
                  borderRadius: 10,
                  fontFamily: "Inter, sans-serif",
                  fontSize: 12,
                  color: "rgba(35,60,0,0.6)",
                  lineHeight: 1.5,
                }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                    <span>This cook is posted publicly. Editing the score or note here won't update the public post.</span>
                    <button
                      onClick={() => openRemovePostConfirm(editingEvent.postId!)}
                      style={{
                        flexShrink: 0,
                        background: "transparent",
                        border: "none",
                        padding: 0,
                        fontFamily: "Inter, sans-serif",
                        fontSize: 12,
                        fontWeight: 600,
                        color: "#B85C5C",
                        cursor: "pointer",
                        textDecoration: "underline",
                      }}
                    >
                      Remove post
                    </button>
                  </div>
                </div>
              ) : (
                <div style={{ marginBottom: 20 }}>
                  <label style={{ display: "flex", alignItems: "center", justifyContent: "space-between", cursor: "pointer" }}>
                    <span style={{
                      fontFamily: "Inter, sans-serif",
                      fontSize: 14,
                      fontWeight: 500,
                      color: "#233C00",
                    }}>
                      Post publicly
                    </span>
                    <span
                      role="switch"
                      aria-checked={logPostPublicly}
                      onClick={() => setLogPostPublicly((v) => !v)}
                      style={{
                        position: "relative",
                        width: 42,
                        height: 24,
                        borderRadius: 12,
                        background: logPostPublicly ? "#233C00" : "rgba(35,60,0,0.15)",
                        transition: "background 150ms ease",
                        flexShrink: 0,
                      }}
                    >
                      <span style={{
                        position: "absolute",
                        top: 3,
                        left: logPostPublicly ? 21 : 3,
                        width: 18,
                        height: 18,
                        borderRadius: "50%",
                        background: "#FAF7F2",
                        transition: "left 150ms ease",
                      }} />
                    </span>
                  </label>
                  <div style={{
                    marginTop: 6,
                    fontFamily: "Inter, sans-serif",
                    fontSize: 12,
                    color: "rgba(35,60,0,0.4)",
                  }}>
                    {logPostPublicly ? "Shows in the feed. Off keeps it in your private history." : "Only you see this. Turn on to share it in the feed."}
                  </div>
                </div>
              )}

              {/* Cook photo (optional) — a brand-new cook holds its cropped
                  photo in pendingCookPhotoBlob (no event id exists yet to
                  upload against) and uploads it in handleSaveLog; an existing
                  cook (edit mode) uploads immediately against its real id.
                  Fully separate from the recipe hero photo's state/UI above.
                  Markup mirrors LogGroupingCookSheet's photo section (dashed
                  tile / inline 4:3 preview + Change/Remove) for visual parity;
                  state and handlers below are unchanged. */}
              <>
                  <div style={{
                    fontFamily: "Inter, sans-serif",
                    fontSize: 10,
                    fontWeight: 500,
                    textTransform: "uppercase",
                    letterSpacing: "0.1em",
                    color: "rgba(35,60,0,0.35)",
                    marginBottom: 8,
                  }}>
                    Photo (optional)
                  </div>
                  <input
                    ref={cookPhotoInputRef}
                    type="file"
                    accept="image/*"
                    onChange={handleCookPhotoFileInputChange}
                    style={{ display: "none" }}
                  />
                  {cookPhotoHasPhoto ? (
                    <div style={{ position: "relative", width: "100%", aspectRatio: "4 / 3", borderRadius: 18, overflow: "hidden", marginBottom: 8 }}>
                      {cookPhotoPreviewUrl && (
                        <img
                          src={cookPhotoPreviewUrl}
                          alt=""
                          style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
                        />
                      )}
                      {(cookPhotoUploading || cookPhotoRemoving) && (
                        <div style={{
                          position: "absolute",
                          inset: 0,
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                          background: "rgba(35,60,0,0.35)",
                        }}>
                          <div style={{
                            width: 18, height: 18,
                            border: "1.5px solid rgba(254,231,192,0.4)",
                            borderTopColor: "#FEE7C0",
                            borderRadius: "50%",
                            animation: "photoUploadSpin 0.8s linear infinite",
                          }} />
                        </div>
                      )}
                      <div style={{ position: "absolute", bottom: 10, right: 10, display: "flex", gap: 8 }}>
                        <button
                          onClick={handleCookRemovePhotoRequest}
                          disabled={cookPhotoUploading || cookPhotoRemoving}
                          style={{
                            padding: "6px 14px",
                            borderRadius: 999,
                            background: "rgba(35,60,0,0.5)",
                            border: "none",
                            color: "#FAF7F2",
                            fontFamily: "Inter, sans-serif",
                            fontSize: 11,
                            fontWeight: 700,
                            letterSpacing: "0.05em",
                            textTransform: "uppercase",
                            cursor: (cookPhotoUploading || cookPhotoRemoving) ? "not-allowed" : "pointer",
                            opacity: (cookPhotoUploading || cookPhotoRemoving) ? 0.6 : 1,
                          }}
                        >
                          Remove
                        </button>
                        <button
                          onClick={handleCookReplacePhoto}
                          disabled={cookPhotoUploading || cookPhotoRemoving}
                          style={{
                            padding: "6px 14px",
                            borderRadius: 999,
                            background: "#233C00",
                            border: "none",
                            color: "#FAF7F2",
                            fontFamily: "Inter, sans-serif",
                            fontSize: 11,
                            fontWeight: 700,
                            letterSpacing: "0.05em",
                            textTransform: "uppercase",
                            cursor: (cookPhotoUploading || cookPhotoRemoving) ? "not-allowed" : "pointer",
                            opacity: (cookPhotoUploading || cookPhotoRemoving) ? 0.6 : 1,
                          }}
                        >
                          {cookPhotoUploading ? "…" : "Change photo"}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      onClick={handleCookCameraIconClick}
                      disabled={cookPhotoUploading}
                      style={{
                        width: "100%",
                        padding: "28px 20px",
                        borderRadius: 18,
                        background: "transparent",
                        border: "1.5px dashed rgba(35,60,0,0.22)",
                        display: "flex",
                        flexDirection: "column",
                        alignItems: "center",
                        gap: 8,
                        cursor: cookPhotoUploading ? "not-allowed" : "pointer",
                        opacity: cookPhotoUploading ? 0.6 : 1,
                        marginBottom: 8,
                      }}
                    >
                      <IconCamera size={22} stroke={1.5} color="rgba(35,60,0,0.6)" />
                      <span style={{ fontFamily: "'Fraunces', serif", fontStyle: "italic", fontSize: 13, color: "rgba(35,60,0,0.6)" }}>
                        {cookPhotoUploading ? "Processing…" : "Add a photo"}
                      </span>
                    </button>
                  )}
                  {cookPhotoError && (
                    <div style={{ marginBottom: 8, fontFamily: "Inter, sans-serif", fontSize: 12, color: "#B85C5C" }}>
                      {cookPhotoError}
                    </div>
                  )}
                  <div style={{ marginBottom: 12 }} />
                </>

              {/* Date */}
              <div style={{
                fontFamily: "Inter, sans-serif",
                fontSize: 10,
                fontWeight: 500,
                textTransform: "uppercase",
                letterSpacing: "0.1em",
                color: "rgba(35,60,0,0.35)",
                marginBottom: 8,
              }}>
                Date
              </div>
              <input
                type="date"
                value={logDate}
                onChange={(e) => setLogDate(e.target.value)}
                style={{
                  width: "100%",
                  padding: "12px 14px",
                  background: "rgba(35,60,0,0.05)",
                  border: "1px solid rgba(35,60,0,0.12)",
                  borderRadius: 10,
                  fontFamily: "Inter, sans-serif",
                  fontSize: 15,
                  color: "#233C00",
                  outline: "none",
                  marginBottom: 20,
                }}
              />

              {/* Score keypad */}
              <div style={{
                fontFamily: "Inter, sans-serif",
                fontSize: 10,
                fontWeight: 500,
                textTransform: "uppercase",
                letterSpacing: "0.1em",
                color: "rgba(35,60,0,0.35)",
                marginBottom: 8,
              }}>
                Score (optional)
              </div>
              <div style={{
                textAlign: "center",
                fontFamily: "Inter, sans-serif",
                fontSize: 32,
                fontWeight: 700,
                fontVariantNumeric: "tabular-nums",
                color: logScoreDigits ? "#233C00" : "rgba(35,60,0,0.25)",
                marginBottom: 14,
              }}>
                {logScoreDigits || "—"}
              </div>
              <div style={{
                display: "grid",
                gridTemplateColumns: "repeat(3, 1fr)",
                gap: 8,
                marginBottom: 20,
              }}>
                {["1", "2", "3", "4", "5", "6", "7", "8", "9", ".", "0", "back"].map((key) => (
                  <button
                    key={key}
                    onClick={() => {
                      if (key === "back") handleKeypadBackspace();
                      else if (key === ".") handleKeypadDecimal();
                      else handleKeypadDigit(key);
                    }}
                    style={{
                      padding: "14px 0",
                      background: "rgba(35,60,0,0.05)",
                      border: "1px solid rgba(35,60,0,0.1)",
                      borderRadius: 10,
                      fontFamily: "Inter, sans-serif",
                      fontSize: 16,
                      fontWeight: 500,
                      color: "#233C00",
                      cursor: "pointer",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    {key === "back" ? (
                      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#233C00" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M21 4H8l-7 8 7 8h13a2 2 0 002-2V6a2 2 0 00-2-2z" />
                        <line x1="18" y1="9" x2="12" y2="15" />
                        <line x1="12" y1="9" x2="18" y2="15" />
                      </svg>
                    ) : key}
                  </button>
                ))}
              </div>

              {/* Note */}
              <div style={{
                fontFamily: "Inter, sans-serif",
                fontSize: 10,
                fontWeight: 500,
                textTransform: "uppercase",
                letterSpacing: "0.1em",
                color: "rgba(35,60,0,0.35)",
                marginBottom: 8,
              }}>
                Note (optional)
              </div>
              <textarea
                value={logNote}
                onChange={(e) => setLogNote(e.target.value)}
                placeholder="how did it go?"
                rows={3}
                style={{
                  width: "100%",
                  padding: "12px 14px",
                  background: "rgba(35,60,0,0.05)",
                  border: "1px solid rgba(35,60,0,0.12)",
                  borderRadius: 10,
                  fontFamily: "Fraunces, serif",
                  fontStyle: "italic",
                  fontSize: 14,
                  color: "#233C00",
                  outline: "none",
                  resize: "none",
                  marginBottom: 16,
                }}
              />
              </div>

              {/* Pinned footer: Save always stays reachable, never scrolls out of view */}
              <div style={{ flexShrink: 0, padding: "16px 20px 24px" }}>
                {postError && (
                  <div style={{
                    marginBottom: 12,
                    fontFamily: "Inter, sans-serif",
                    fontSize: 12,
                    color: "#B85C5C",
                    textAlign: "center",
                  }}>
                    Saved, but this cook wasn't posted. Try again.
                  </div>
                )}
                <button
                  onClick={handleSaveLog}
                  disabled={savingLog}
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
                    cursor: savingLog ? "not-allowed" : "pointer",
                    opacity: savingLog ? 0.6 : 1,
                    marginBottom: logMode === "edit" ? 12 : 0,
                  }}
                >
                  Save
                </button>

                {/* Delete (edit mode only) */}
                {logMode === "edit" && (
                  <button
                    onClick={() => {
                      setDeleteLogError(false);
                      setConfirmDeleteEvent(true);
                    }}
                    style={{
                      width: "100%",
                      padding: "12px",
                      background: "transparent",
                      border: "none",
                      color: "#B85C5C",
                      fontFamily: "Inter, sans-serif",
                      fontSize: 13,
                      fontWeight: 500,
                      cursor: "pointer",
                    }}
                  >
                    Delete this cook
                  </button>
                )}
              </div>
            </div>
          </div>
        </>
      )}

      {/* Delete cook-event confirmation modal */}
      {confirmDeleteEvent && (
        <div
          onClick={() => setConfirmDeleteEvent(false)}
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
              Delete this cook event?
            </div>
            <div style={{
              fontFamily: "'Inter', sans-serif",
              fontSize: 13,
              color: "#233C00",
              textAlign: "center",
              marginBottom: 12,
            }}>
              {editingEvent?.postId
                ? "This also removes the public post for this cook. This can't be undone."
                : "This can't be undone."}
            </div>
            {deleteLogError && (
              <div style={{
                fontFamily: "'Inter', sans-serif",
                fontSize: 12,
                color: "#B85C5C",
                textAlign: "center",
                marginBottom: 4,
              }}>
                Couldn't delete this cook. Try again.
              </div>
            )}
            <button
              onClick={() => {
                setConfirmDeleteEvent(false);
                setDeleteLogError(false);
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
              onClick={handleDeleteLog}
              style={{
                width: "100%",
                padding: "12px",
                borderRadius: 10,
                background: "#B85C5C",
                border: "none",
                color: "#FAF7F2",
                fontFamily: "'Inter', sans-serif",
                fontSize: 13,
                fontWeight: 500,
                cursor: "pointer",
              }}
            >
              Delete
            </button>
          </div>
        </div>
      )}

      {/* Remove-post confirmation modal */}
      {confirmRemovePost && (
        <div
          onClick={() => { setConfirmRemovePost(null); setRemovePostError(false); }}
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
              Remove this post?
            </div>
            <div style={{
              fontFamily: "'Inter', sans-serif",
              fontSize: 13,
              color: "#233C00",
              textAlign: "center",
              marginBottom: 12,
            }}>
              It will no longer be visible to anyone. This can't be undone.
            </div>
            {removePostError && (
              <div style={{
                fontFamily: "'Inter', sans-serif",
                fontSize: 12,
                color: "#B85C5C",
                textAlign: "center",
                marginBottom: 4,
              }}>
                Couldn't remove this post. Try again.
              </div>
            )}
            <button
              onClick={() => { setConfirmRemovePost(null); setRemovePostError(false); }}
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
              onClick={handleRemovePost}
              disabled={removingPost}
              style={{
                width: "100%",
                padding: "12px",
                borderRadius: 10,
                background: "#B85C5C",
                border: "none",
                color: "#FAF7F2",
                fontFamily: "'Inter', sans-serif",
                fontSize: 13,
                fontWeight: 500,
                cursor: removingPost ? "default" : "pointer",
                opacity: removingPost ? 0.6 : 1,
              }}
            >
              {removingPost ? "Removing..." : "Remove"}
            </button>
          </div>
        </div>
      )}

      {/* Floating chat icon */}
      {editable && transferToRecipeChat && (
        <button
          onClick={handleChatIconClick}
          style={{
            position: "fixed",
            bottom: "80px", // Above nav bar
            right: "20px",
            width: "56px",
            height: "56px",
            borderRadius: "50%",
            background: "#1E3A42",
            border: "none",
            cursor: "pointer",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 10,
            boxShadow: "0 4px 12px rgba(35,60,0,0.2)",
          }}
          aria-label="Chat about this recipe"
        >
          <IconMessageCircle size={24} stroke={1.5} color="#FEE7C0" />
        </button>
      )}

      {/* Slide-up chat input */}
      {showChatInput && (
        <>
          {/* Backdrop to dismiss (covers content area only, not nav bar) */}
          <div
            onClick={() => {
              setShowChatInput(false);
              setChatQuestion("");
            }}
            style={{
              position: "fixed",
              top: 0,
              left: 0,
              right: 0,
              bottom: 64,
              background: "rgba(35,60,0,0.15)",
              zIndex: 49,
            }}
          />
          {/* Input bar (flush above nav bar) */}
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              position: "fixed",
              bottom: 64,
              left: 0,
              right: 0,
              maxWidth: "480px",
              margin: "0 auto",
              zIndex: 50,
              animation: "slideUpFromNav 300ms ease-out",
            }}
          >
            <style>{`
              @keyframes slideUpFromNav {
                from {
                  transform: translateY(calc(100% + 64px));
                }
                to {
                  transform: translateY(0);
                }
              }
            `}</style>
            <CookInputBar
              value={chatQuestion}
              onChange={setChatQuestion}
              onSend={handleChatSend}
              placeholder="ask anything"
              disabled={false}
              voiceEnabled
            />
          </div>
        </>
      )}

      {/* Send recipe sheet */}
      {showSendSheet && (
        <>
          <style>{`
            @keyframes tipsy-fade { from { opacity: 0; } to { opacity: 1; } }
            @keyframes tipsy-slideup { from { transform: translateY(100%); } to { transform: translateY(0); } }
            @keyframes tipsy-chip-in { from { opacity: 0; transform: scale(0.85); } to { opacity: 1; transform: scale(1); } }
          `}</style>
          <div
            onClick={closeSendSheet}
            style={{
              position: "fixed",
              top: 0,
              left: 0,
              right: 0,
              bottom: 64, // nav-bar clearance — anchor to the real viewport, not the padded screen layer (see ScreenStage)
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
                width: "100%",
                maxHeight: "85vh",
                display: "flex",
                flexDirection: "column",
                animation: "tipsy-slideup 0.32s cubic-bezier(0.32, 0.72, 0, 1)",
              }}
            >
              {/* Scrollable content */}
              <div style={{ overflowY: "auto", minHeight: 0, flex: "1 1 auto", padding: "16px 20px 0" }}>
                {/* Handle */}
                <div style={{ width: 36, height: 4, borderRadius: 2, background: "rgba(35,60,0,0.15)", margin: "0 auto 20px" }} />

                {/* Title */}
                <div style={{
                  fontFamily: "'Inter', sans-serif",
                  fontSize: 16,
                  fontWeight: 700,
                  letterSpacing: "0.04em",
                  textTransform: "uppercase",
                  color: "#233C00",
                  textAlign: "center",
                }}>
                  Send recipe
                </div>
                <div style={{
                  fontFamily: "Fraunces, serif",
                  fontStyle: "italic",
                  fontSize: 13,
                  color: "rgba(35,60,0,0.5)",
                  textAlign: "center",
                  marginTop: 4,
                  marginBottom: 20,
                }}>
                  {recipe.title}
                </div>

                {/* Search input */}
                <div style={{
                  display: "flex", alignItems: "center", gap: 8,
                  background: "transparent",
                  borderBottom: "1px solid rgba(35,60,0,0.12)",
                  padding: "8px 0 10px",
                  marginBottom: 16,
                }}>
                  <input
                    value={sendQuery}
                    onChange={(e) => {
                      const value = e.target.value;
                      setSendQuery(value);
                      // Flip the pending flag in the SAME render as the keystroke —
                      // if this waited on the debounce effect instead, there'd be one
                      // paint where the query is already new but sendSearching hasn't
                      // caught up yet, flashing the stale/empty state. Only 2+ chars
                      // count as "pending a search" — 1 char never searches at all.
                      setSendSearching(value.trim().length >= 2);
                    }}
                    placeholder="search by name or @handle"
                    style={{
                      flex: 1, background: "transparent", border: "none", outline: "none",
                      fontFamily: "Inter, sans-serif", fontSize: 16, fontWeight: 400, color: "#233C00",
                    }}
                  />
                  {sendQuery && (
                    <button
                      onClick={() => setSendQuery("")}
                      aria-label="Clear search"
                      style={{ background: "transparent", border: "none", padding: 0, cursor: "pointer", display: "flex", alignItems: "center", flexShrink: 0 }}
                    >
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="rgba(35,60,0,0.4)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                        <line x1="18" y1="6" x2="6" y2="18" />
                        <line x1="6" y1="6" x2="18" y2="18" />
                      </svg>
                    </button>
                  )}
                </div>

                {/* Selected-recipients chip row — persists across search state so
                    the selection is never invisible; removal happens only here. */}
                {selectedRecipients.size > 0 && (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 16 }}>
                    {Array.from(selectedRecipients.values()).map((profile) => (
                      <SendRecipientChip
                        key={profile.id}
                        profile={profile}
                        onRemove={() => toggleRecipient(profile)}
                      />
                    ))}
                  </div>
                )}

                {/* Results / connections list — selected people are filtered out here;
                    they only appear as chips above until removed. */}
                <div style={{ marginBottom: 16 }}>
                  {sendQuery.trim().length >= 2 ? (
                    sendSearching ? (
                      <div style={{
                        fontFamily: "Fraunces, serif",
                        fontStyle: "italic",
                        fontSize: 13,
                        color: "rgba(35,60,0,0.35)",
                        textAlign: "center",
                        padding: "16px 0",
                      }}>
                        searching…
                      </div>
                    ) : sendResults.length === 0 ? (
                      <div style={{
                        fontFamily: "Fraunces, serif",
                        fontStyle: "italic",
                        fontSize: 13,
                        color: "rgba(35,60,0,0.45)",
                        textAlign: "center",
                        padding: "16px 0",
                      }}>
                        No one found. Check the handle and try again.
                      </div>
                    ) : (
                      sendResults
                        .filter((profile) => !selectedRecipients.has(profile.id))
                        .map((profile) => (
                          <SendRecipientRow
                            key={profile.id}
                            profile={profile}
                            selected={false}
                            onToggle={() => toggleRecipient(profile)}
                          />
                        ))
                    )
                  ) : (
                    sendConnections.length > 0 && (
                      <>
                        <div style={{
                          fontFamily: "Inter, sans-serif",
                          fontSize: 10,
                          fontWeight: 500,
                          textTransform: "uppercase",
                          letterSpacing: "0.1em",
                          color: "rgba(35,60,0,0.35)",
                          marginBottom: 8,
                        }}>
                          Your connections
                        </div>
                        {sendConnections
                          .filter((profile) => !selectedRecipients.has(profile.id))
                          .map((profile) => (
                            <SendRecipientRow
                              key={profile.id}
                              profile={profile}
                              selected={false}
                              onToggle={() => toggleRecipient(profile)}
                            />
                          ))}
                      </>
                    )
                  )}
                </div>

                {/* Note */}
                <div style={{
                  fontFamily: "Inter, sans-serif",
                  fontSize: 10,
                  fontWeight: 500,
                  textTransform: "uppercase",
                  letterSpacing: "0.1em",
                  color: "rgba(35,60,0,0.35)",
                  marginBottom: 8,
                }}>
                  Add a note (optional)
                </div>
                <textarea
                  value={sendNote}
                  onChange={(e) => setSendNote(e.target.value)}
                  placeholder="say something about it"
                  rows={2}
                  style={{
                    width: "100%",
                    padding: "12px 14px",
                    background: "rgba(35,60,0,0.05)",
                    border: "1px solid rgba(35,60,0,0.12)",
                    borderRadius: 10,
                    fontFamily: "Fraunces, serif",
                    fontStyle: "italic",
                    fontSize: 14,
                    color: "#233C00",
                    outline: "none",
                    resize: "none",
                    marginBottom: 16,
                  }}
                />

                {sendError && (
                  <div style={{ fontFamily: "Inter, sans-serif", fontSize: 12, color: "#B85C5C", textAlign: "center", marginBottom: 12 }}>
                    {sendError}
                  </div>
                )}
              </div>

              {/* Pinned footer */}
              <div style={{ flexShrink: 0, padding: "16px 20px 24px" }}>
                {selectedRecipients.size > 0 && (
                  <button
                    onClick={handleSendRecipe}
                    disabled={sending}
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
                      cursor: sending ? "not-allowed" : "pointer",
                      opacity: sending ? 0.6 : 1,
                      marginBottom: 16,
                    }}
                  >
                    {selectedRecipients.size === 1 ? "Send to 1 person" : `Send to ${selectedRecipients.size} people`}
                  </button>
                )}

                <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 16 }}>
                  <div style={{ flex: 1, height: 1, background: "rgba(35,60,0,0.1)" }} />
                  <div style={{
                    fontFamily: "Inter, sans-serif", fontSize: 11, fontWeight: 500,
                    letterSpacing: "0.05em", textTransform: "uppercase", color: "rgba(35,60,0,0.35)",
                  }}>
                    Or
                  </div>
                  <div style={{ flex: 1, height: 1, background: "rgba(35,60,0,0.1)" }} />
                </div>

                <button
                  onClick={handleShareLinkFromSendSheet}
                  style={{
                    width: "100%",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 6,
                    background: "transparent",
                    border: "none",
                    padding: 0,
                    fontFamily: "Inter, sans-serif",
                    fontSize: 13,
                    fontWeight: 500,
                    color: "rgba(35,60,0,0.5)",
                    cursor: "pointer",
                  }}
                >
                  <IconLink size={15} stroke={1.5} />
                  Share as link instead
                </button>

                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    handleToggleShowSharerName();
                  }}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 6,
                    width: "100%",
                    background: "transparent",
                    border: "none",
                    padding: "10px 0 0",
                    fontFamily: "Inter, sans-serif",
                    fontSize: 11,
                    fontWeight: 500,
                    color: "rgba(35,60,0,0.4)",
                    cursor: "pointer",
                  }}
                >
                  <span
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      width: 28,
                      height: 16,
                      borderRadius: 999,
                      background: showSharerName ? "#233C00" : "rgba(35,60,0,0.15)",
                      padding: 2,
                      transition: "background 150ms ease",
                    }}
                  >
                    <span
                      style={{
                        width: 12,
                        height: 12,
                        borderRadius: "50%",
                        background: "#FAF7F2",
                        transform: showSharerName ? "translateX(12px)" : "translateX(0)",
                        transition: "transform 150ms ease",
                      }}
                    />
                  </span>
                  Show my name on the shared link
                </button>
              </div>
            </div>
          </div>
        </>
      )}

      {/* Cook-logged toast, carried in from ChooseDishOrMenu */}
      <Toast
        show={!!incomingToast}
        message={incomingToast}
        portal={false}
        placement="bottom"
        offset={80}
        background="#233C00"
        color="#FEE7C0"
        borderRadius={8}
        padding="8px 16px"
        fontSize={12}
        fontWeight={500}
      />

      {/* Sent confirmation toast */}
      {sentConfirm && (
        <div
          style={{
            position: "fixed",
            bottom: "80px",
            left: "50%",
            transform: "translateX(-50%)",
            background: "#233C00",
            color: "#FEE7C0",
            padding: "8px 16px",
            borderRadius: "8px",
            fontSize: "12px",
            fontFamily: "Inter, sans-serif",
            fontWeight: 500,
            zIndex: 1000,
          }}
        >
          Sent
        </div>
      )}

      {/* Share confirmation toast */}
      {shareConfirm && (
        <div
          style={{
            position: "fixed",
            bottom: "80px",
            left: "50%",
            transform: "translateX(-50%)",
            background: "#233C00",
            color: "#FEE7C0",
            padding: "8px 16px",
            borderRadius: "8px",
            fontSize: "12px",
            fontFamily: "Inter, sans-serif",
            fontWeight: 500,
            zIndex: 1000,
          }}
        >
          Link copied
        </div>
      )}

      {/* Grocery list confirmation toast */}
      {groceryAddedConfirm && (
        <div
          style={{
            position: "fixed",
            bottom: "80px",
            left: "50%",
            transform: "translateX(-50%)",
            background: "#233C00",
            color: "#FEE7C0",
            padding: "8px 16px",
            borderRadius: "8px",
            fontSize: "12px",
            fontFamily: "Inter, sans-serif",
            fontWeight: 500,
            zIndex: 1000,
          }}
        >
          Added to grocery list
        </div>
      )}

      <PhotoCropOverlay file={cropFile} onCancel={handleCropCancel} onConfirm={handleCropConfirm} />
      {/* Portaled to document.body, matching LogGroupingCookSheet.tsx:345-349 —
          this sheet's own backdrop is a higher z-index (80) than
          PhotoCropOverlay's internal 60, so an inline render here would be
          invisible and unclickable behind it. The wrapper's own z-index (not
          PhotoCropOverlay's internal 60) is what puts it on top; the opaque
          background gives it a full-viewport backing since the overlay's own
          `bottom: 64` leaves a gap otherwise. */}
      {cookCropFile && createPortal(
        <div style={{ position: "fixed", inset: 0, zIndex: 500, background: "#FAF7F2" }}>
          <PhotoCropOverlay file={cookCropFile} onCancel={handleCookCropCancel} onConfirm={handleCookCropConfirm} />
        </div>,
        document.body
      )}
    </div>
  );
}

// One row in the Send Recipe sheet's result/connection list — shared by both the
// search-results branch and the empty-query connections branch (both RPCs return
// the same {id, display_name, handle} shape).
export function SendRecipientRow({ profile, selected, onToggle }: {
  profile: ProfileSearchResult;
  selected: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      onClick={onToggle}
      style={{
        width: "100%",
        display: "flex",
        alignItems: "center",
        gap: 12,
        background: "transparent",
        border: "none",
        padding: "10px 0",
        cursor: "pointer",
        textAlign: "left",
      }}
    >
      <div style={{
        width: 36,
        height: 36,
        borderRadius: "50%",
        background: "rgba(35,60,0,0.08)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
        fontFamily: "Inter, sans-serif",
        fontSize: 15,
        fontWeight: 700,
        color: "#233C00",
      }}>
        {profile.display_name?.charAt(0).toUpperCase() || "?"}
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontFamily: "Inter, sans-serif", fontSize: 15, fontWeight: 700, color: "#233C00" }}>
          {profile.display_name}
        </div>
        <div style={{
          fontFamily: "Fraunces, serif",
          fontStyle: "italic",
          fontSize: 12,
          color: "rgba(35,60,0,0.45)",
        }}>
          @{profile.handle}
        </div>
      </div>
      <div style={{
        width: 22,
        height: 22,
        borderRadius: "50%",
        flexShrink: 0,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: selected ? "#233C00" : "transparent",
        border: selected ? "none" : "1.5px solid rgba(35,60,0,0.25)",
      }}>
        {selected && <IconCheck size={13} stroke={2.5} color="#FAF7F2" />}
      </div>
    </button>
  );
}

// A selected recipient's chip in the Send Recipe sheet's persistent chip row —
// the only way to deselect once someone is chosen is this chip's x.
export function SendRecipientChip({ profile, onRemove }: {
  profile: ProfileSearchResult;
  onRemove: () => void;
}) {
  const firstName = profile.display_name?.split(" ")[0] || profile.display_name;
  return (
    <div style={{
      display: "flex",
      alignItems: "center",
      gap: 6,
      background: "#233C00",
      borderRadius: 999,
      padding: "5px 6px 5px 5px",
      animation: "tipsy-chip-in 0.18s ease",
    }}>
      <div style={{
        width: 20,
        height: 20,
        borderRadius: "50%",
        background: "rgba(254,231,192,0.2)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
        fontFamily: "Inter, sans-serif",
        fontSize: 11,
        fontWeight: 700,
        color: "#FEE7C0",
      }}>
        {profile.display_name?.charAt(0).toUpperCase() || "?"}
      </div>
      <div style={{ fontFamily: "Inter, sans-serif", fontSize: 13, fontWeight: 500, color: "#FEE7C0" }}>
        {firstName}
      </div>
      <button
        onClick={onRemove}
        aria-label={`Remove ${firstName}`}
        style={{ background: "transparent", border: "none", padding: 2, cursor: "pointer", display: "flex", alignItems: "center" }}
      >
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#FEE7C0" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <line x1="18" y1="6" x2="6" y2="18" />
          <line x1="6" y1="6" x2="18" y2="18" />
        </svg>
      </button>
    </div>
  );
}
