import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  DEFAULT_USER_ID,
  type CommuteFlagRow,
  type DossierRow,
  type LexicalLedgerRow,
  type StudyArticleRow,
  type ThesisCardRow,
} from "@polyglot-intel/contracts";

export const USER_ID: string =
  import.meta.env.VITE_USER_ID?.trim() || DEFAULT_USER_ID;

let cachedClient: SupabaseClient | null | undefined;

export function isSupabaseConfigured(): boolean {
  const url = import.meta.env.VITE_SUPABASE_URL?.trim() ?? "";
  const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY?.trim() ?? "";
  return Boolean(url && anonKey);
}

export function getSupabaseClient(): SupabaseClient | null {
  if (cachedClient !== undefined) {
    return cachedClient;
  }
  if (!isSupabaseConfigured()) {
    cachedClient = null;
    return null;
  }
  const url = import.meta.env.VITE_SUPABASE_URL!.trim();
  const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY!.trim();
  cachedClient = createClient(url, anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
  return cachedClient;
}

export function resetSupabaseClientForTesting(): void {
  cachedClient = undefined;
}

export async function fetchActiveMagazineFromSupabase(
  userId = USER_ID
): Promise<StudyArticleRow[] | null> {
  const client = getSupabaseClient();
  if (!client) return null;
  try {
    const { data, error } = await client
      .from("study_articles")
      .select("*")
      .eq("user_id", userId)
      .in("funnel_stage", ["MORNING_DIGEST", "L1_PULSE", "L2_BUNDLE"])
      .order("published_at", { ascending: false });
    if (error) return null;
    return (data as StudyArticleRow[]) ?? [];
  } catch {
    return null;
  }
}

export async function fetchLexicalLedgerFromSupabase(
  userId = USER_ID
): Promise<LexicalLedgerRow[] | null> {
  const client = getSupabaseClient();
  if (!client) return null;
  try {
    const { data, error } = await client
      .from("lexical_ledger")
      .select("*")
      .eq("user_id", userId)
      .order("next_review_at", { ascending: true });
    if (error) return null;
    return (data as LexicalLedgerRow[]) ?? [];
  } catch {
    return null;
  }
}

export async function fetchCommuteFlagsFromSupabase(
  userId = USER_ID
): Promise<CommuteFlagRow[] | null> {
  const client = getSupabaseClient();
  if (!client) return null;
  try {
    const { data, error } = await client
      .from("commute_flags")
      .select("*")
      .eq("user_id", userId)
      .order("created_at", { ascending: false });
    if (error) return null;
    return (data as CommuteFlagRow[]) ?? [];
  } catch {
    return null;
  }
}

export async function fetchDossiersFromSupabase(
  userId = USER_ID
): Promise<{ dossiers: DossierRow[]; thesisCards: ThesisCardRow[] } | null> {
  const client = getSupabaseClient();
  if (!client) return null;
  try {
    const [dossiersRes, cardsRes] = await Promise.all([
      client
        .from("dossiers")
        .select("*")
        .eq("user_id", userId)
        .order("updated_at", { ascending: false }),
      client
        .from("thesis_cards")
        .select("*")
        .eq("user_id", userId)
        .order("created_at", { ascending: false }),
    ]);
    if (dossiersRes.error || cardsRes.error) return null;
    return {
      dossiers: (dossiersRes.data as DossierRow[]) ?? [],
      thesisCards: (cardsRes.data as ThesisCardRow[]) ?? [],
    };
  } catch {
    return null;
  }
}
