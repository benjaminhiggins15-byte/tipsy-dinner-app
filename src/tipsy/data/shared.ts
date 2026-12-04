// Data: cross-group helpers shared by 2+ of the other data/ modules (SSE
// stream parsing, step normalization, timeout racing, user/session lookup,
// local-date formatting).

import { supabase } from '../../lib/supabase';

// Generic SSE stream decoder for the ai-chat edge function. Shared so isolated,
// non-conversational AI calls (e.g. grocery enrichment) don't need to import
// from App.tsx, which would create a circular dependency.
export async function* parseSSEStream(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("No response body");

  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";

      for (const line of lines) {
        if (line.startsWith("data: ")) {
          const data = line.slice(6);
          if (data === "[DONE]") continue;

          try {
            const parsed = JSON.parse(data);
            yield parsed;
          } catch (e) {
            console.warn("Failed to parse SSE data:", data);
          }
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}

// A recipe step is either a plain instruction string (legacy shape) or a
// structured object with an optional title. normalizeStep() is the single
// place every reader should go through so both shapes render identically.
export type RecipeStep = string | { title: string; instruction: string };

export function normalizeStep(step: RecipeStep): { title: string; instruction: string } {
  if (typeof step === 'string') return { title: '', instruction: step };
  return { title: step.title ?? '', instruction: step.instruction ?? '' };
}

// Races a promise against a ceiling, resolving null (never rejecting) if the
// ceiling is hit first or the underlying promise rejects. Moved here (from
// Onboarding.tsx) so both the onboarding capture path and the Profile edit
// path can bound the same composer call through one shared implementation.
export function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, ms);
    promise
      .then((value) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(value);
        }
      })
      .catch((err) => {
        console.error("withTimeout: underlying promise rejected:", err);
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(null);
        }
      });
  });
}

export function localDateString(): string {
  const d = new Date();
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

// Helper to get current user ID
export async function getCurrentUserId(): Promise<string | null> {
  try {
    const { data: { user } } = await supabase.auth.getUser();
    return user?.id ?? null;
  } catch (error) {
    console.error('Error getting user:', error);
    return null;
  }
}

// Real caller access token for an authenticated Edge Function call — same
// supabase.auth.getSession() source computeMySlice already uses below. Never
// falls back to the anon key; a null return means no session, and every
// caller treats that as a hard failure through its existing error handling.
export async function getAccessToken(): Promise<string | null> {
  const { data: { session } } = await supabase.auth.getSession();
  return session?.access_token ?? null;
}

// Local-date default for "today" — matches the local-midnight convention in
// chips.ts; new Date().toISOString() would use UTC and can land on the wrong
// day for users west of UTC in the evening.
export function todayLocalDateString(): string {
  const d = new Date();
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}
