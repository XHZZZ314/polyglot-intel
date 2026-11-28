-- =============================================================================
-- Polyglot Intel (Yudu) v3.0.1 — Mobile Voice Memo M4A Storage Policy Patch
-- Idempotent additive migration for already-provisioned v3.0.0 databases.
-- Allows Android AAC (.m4a / audio/mp4) fallback memos in polyglot-sync staging.
-- =============================================================================

BEGIN;

INSERT INTO public.schema_migrations (version)
VALUES ('0004_v3_0_1_mobile_sync_m4a')
ON CONFLICT (version) DO NOTHING;

DO $$
BEGIN
    IF to_regclass('storage.objects') IS NOT NULL THEN
        EXECUTE 'DROP POLICY IF EXISTS polyglot_sync_mobile_upload_insert ON storage.objects';
        EXECUTE $pol$
            CREATE POLICY polyglot_sync_mobile_upload_insert ON storage.objects
            FOR INSERT TO anon, authenticated
            WITH CHECK (
                bucket_id = 'polyglot-sync'
                AND (
                    name ~ '^users/[0-9a-f-]{36}/mobile_uploads/memos/[0-9a-f-]{36}\.(opus|webm|m4a)$'
                    OR name ~ '^users/[0-9a-f-]{36}/mobile_uploads/bundles/[0-9a-f-]{36}\.json$'
                )
                AND COALESCE(metadata->>'mimetype', '') IN ('audio/ogg', 'audio/webm', 'audio/mp4', 'application/json')
                AND COALESCE((metadata->>'size')::bigint, 0) <= 2097152
            )
        $pol$;
    END IF;
END $$;

COMMIT;
