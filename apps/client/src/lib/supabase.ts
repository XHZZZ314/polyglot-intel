import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  DEFAULT_USER_ID,
  type CommuteFlagRow,
  type DossierRow,
  type InboxStatus,
  type LexicalLedgerRow,
  type ReadStatus,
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

export async function fetchUserKanaPhonicsFromSupabase(
  userId = USER_ID
): Promise<{ unlockedKana: string[]; unlockedPhonemes: string[] } | null> {
  const client = getSupabaseClient();
  if (!client) return null;
  try {
    const { data, error } = await client
      .from("user_profiles")
      .select("lang_profile")
      .eq("user_id", userId)
      .maybeSingle();
    if (error || !data) return null;
    const lp = (data as { lang_profile?: Record<string, unknown> }).lang_profile;
    const ja = (lp?.ja as { unlocked_kana?: unknown } | undefined)?.unlocked_kana;
    const de = (lp?.de as { unlocked_phonemes?: unknown } | undefined)
      ?.unlocked_phonemes;
    return {
      unlockedKana: Array.isArray(ja)
        ? ja.filter((x): x is string => typeof x === "string")
        : [],
      unlockedPhonemes: Array.isArray(de)
        ? de.filter((x): x is string => typeof x === "string")
        : [],
    };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Bidirectional Write / Upsert Helpers (Personal Phase anon grants)
// ---------------------------------------------------------------------------

async function ensureUserProfileRow(
  client: SupabaseClient,
  userId: string
): Promise<void> {
  try {
    await client
      .from("user_profiles")
      .upsert(
        {
          user_id: userId,
          display_name: "Owner",
        },
        { onConflict: "user_id", ignoreDuplicates: true }
      );
  } catch {
    // Best-effort ensure FK parent exists
  }
}

export async function upsertArticleToSupabase(
  article: StudyArticleRow,
  userId = USER_ID
): Promise<boolean> {
  const client = getSupabaseClient();
  if (!client) return false;
  try {
    await ensureUserProfileRow(client, userId);
    const payload = {
      id: article.id,
      user_id: userId,
      source_id: article.source_id ?? null,
      same_event_cluster_id: article.same_event_cluster_id ?? null,
      funnel_stage: article.funnel_stage,
      ingest_origin: article.ingest_origin,
      lang: article.lang,
      domain: article.domain,
      title: article.title,
      original_url: article.original_url ?? null,
      pulse_summary_zh: article.pulse_summary_zh ?? null,
      r2_bundle_key: article.r2_bundle_key ?? null,
      r2_audio_key: article.r2_audio_key ?? null,
      audio_duration_sec: article.audio_duration_sec ?? null,
      is_pinned: Boolean(article.is_pinned),
      read_status: article.read_status,
      published_at: article.published_at ?? new Date().toISOString(),
      expires_at: article.expires_at ?? null,
    };
    const { error } = await client
      .from("study_articles")
      .upsert(payload, { onConflict: "id" });
    return !error;
  } catch {
    return false;
  }
}

export async function upsertLexicalRowToSupabase(
  row: LexicalLedgerRow,
  userId = USER_ID
): Promise<boolean> {
  const client = getSupabaseClient();
  if (!client) return false;
  try {
    await ensureUserProfileRow(client, userId);
    const payload = {
      id: row.id,
      user_id: userId,
      lang: row.lang,
      lemma: row.lemma,
      surface_forms: Array.isArray(row.surface_forms) ? row.surface_forms : [],
      pos_or_kind: row.pos_or_kind ?? "vocab",
      zh_core_gloss: row.zh_core_gloss || row.lemma,
      spoken_counterpart: row.spoken_counterpart ?? null,
      false_friend_note: row.false_friend_note ?? null,
      scaffold_tier: row.scaffold_tier,
      fsrs_state: row.fsrs_state,
      fsrs_stability: row.fsrs_stability,
      fsrs_difficulty: row.fsrs_difficulty,
      reps: row.reps,
      lapses: row.lapses,
      last_review_at: row.last_review_at ?? null,
      next_review_at: row.next_review_at ?? new Date().toISOString(),
      fsrs_card_raw: row.fsrs_card_raw ?? {},
    };
    const { error } = await client
      .from("lexical_ledger")
      .upsert(payload, { onConflict: "user_id,lang,lemma" });
    return !error;
  } catch {
    return false;
  }
}

export async function upsertCommuteFlagToSupabase(
  flag: CommuteFlagRow,
  userId = USER_ID
): Promise<boolean> {
  const client = getSupabaseClient();
  if (!client) return false;
  try {
    await ensureUserProfileRow(client, userId);
    const payload = {
      id: flag.id,
      user_id: userId,
      article_id: flag.article_id,
      paragraph_id: flag.paragraph_id,
      sentence_id: flag.sentence_id ?? null,
      selected_text: flag.selected_text ?? null,
      audio_sec: flag.audio_sec ?? null,
      track_hint: flag.track_hint ?? "both",
      voice_memo_r2_key: flag.voice_memo_r2_key ?? null,
      voice_memo_transcript: flag.voice_memo_transcript ?? null,
      prewarmed_blue_card: flag.prewarmed_blue_card ?? null,
      prewarmed_gold_card: flag.prewarmed_gold_card ?? null,
      inbox_status: flag.inbox_status ?? "pending",
    };
    const { error } = await client
      .from("commute_flags")
      .upsert(payload, { onConflict: "id" });
    return !error;
  } catch {
    return false;
  }
}

export async function upsertDossierToSupabase(
  dossier: DossierRow,
  userId = USER_ID
): Promise<boolean> {
  const client = getSupabaseClient();
  if (!client) return false;
  try {
    await ensureUserProfileRow(client, userId);
    const payload = {
      id: dossier.id,
      user_id: userId,
      slug: dossier.slug,
      title: dossier.title,
      domain: dossier.domain,
      evolving_synthesis: dossier.evolving_synthesis ?? null,
      updated_at: dossier.updated_at ?? new Date().toISOString(),
    };
    const { error } = await client
      .from("dossiers")
      .upsert(payload, { onConflict: "user_id,slug" });
    return !error;
  } catch {
    return false;
  }
}

export async function upsertThesisCardToSupabase(
  card: ThesisCardRow,
  userId = USER_ID
): Promise<boolean> {
  const client = getSupabaseClient();
  if (!client) return false;
  try {
    await ensureUserProfileRow(client, userId);
    const payload = {
      id: card.id,
      user_id: userId,
      dossier_id: card.dossier_id,
      source_article_id: card.source_article_id ?? null,
      paragraph_anchor: card.paragraph_anchor ?? null,
      core_claim: card.core_claim,
      causal_dominoes: Array.isArray(card.causal_dominoes)
        ? card.causal_dominoes
        : [],
      counter_steelman: card.counter_steelman ?? null,
      key_foreign_expressions: Array.isArray(card.key_foreign_expressions)
        ? card.key_foreign_expressions
        : [],
      fsrs_stability: card.fsrs_stability,
      next_review_at:
        card.next_review_at ??
        new Date(Date.now() + 3 * 24 * 3600 * 1000).toISOString(),
      fsrs_card_raw: card.fsrs_card_raw ?? {},
      exported_md_at: card.exported_md_at ?? null,
    };
    const { error } = await client
      .from("thesis_cards")
      .upsert(payload, { onConflict: "id" });
    return !error;
  } catch {
    return false;
  }
}

export async function updateArticleStatusInSupabase(
  articleId: string,
  patch: {
    read_status?: ReadStatus;
    is_pinned?: boolean;
    expires_at?: string | null;
  },
  userId = USER_ID
): Promise<boolean> {
  const client = getSupabaseClient();
  if (!client) return false;
  try {
    const updateBody: Record<string, unknown> = {};
    if (patch.read_status !== undefined) updateBody.read_status = patch.read_status;
    if (patch.is_pinned !== undefined) updateBody.is_pinned = patch.is_pinned;
    if (patch.expires_at !== undefined) updateBody.expires_at = patch.expires_at;
    if (Object.keys(updateBody).length === 0) return true;

    const { error } = await client
      .from("study_articles")
      .update(updateBody)
      .eq("id", articleId)
      .eq("user_id", userId);
    return !error;
  } catch {
    return false;
  }
}

export async function updateCommuteFlagStatusInSupabase(
  flagId: string,
  inboxStatus: InboxStatus,
  userId = USER_ID
): Promise<boolean> {
  const client = getSupabaseClient();
  if (!client) return false;
  try {
    const { error } = await client
      .from("commute_flags")
      .update({ inbox_status: inboxStatus })
      .eq("id", flagId)
      .eq("user_id", userId);
    return !error;
  } catch {
    return false;
  }
}

export async function syncKanaPhonicsToSupabase(
  unlockedKana: string[],
  unlockedPhonemes: string[],
  userId = USER_ID
): Promise<boolean> {
  const client = getSupabaseClient();
  if (!client) return false;
  try {
    const { data: existing } = await client
      .from("user_profiles")
      .select("lang_profile")
      .eq("user_id", userId)
      .maybeSingle();

    const prevLp =
      ((existing as { lang_profile?: Record<string, unknown> } | null)
        ?.lang_profile ?? {}) as Record<string, Record<string, unknown>>;

    const nextLangProfile = {
      en: prevLp.en ?? { stage: "L2_FULL", target_budget_per_1k: 10 },
      ja: {
        stage: "L0_ICEBREAK",
        vocab_mastered: 0,
        ...(prevLp.ja ?? {}),
        unlocked_kana: Array.from(new Set(unlockedKana)),
      },
      de: {
        stage: "L0_ICEBREAK",
        vocab_mastered: 0,
        ...(prevLp.de ?? {}),
        unlocked_phonemes: Array.from(new Set(unlockedPhonemes)),
      },
    };

    const { error } = await client.from("user_profiles").upsert(
      {
        user_id: userId,
        display_name: "Owner",
        lang_profile: nextLangProfile,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "user_id" }
    );
    return !error;
  } catch {
    return false;
  }
}
