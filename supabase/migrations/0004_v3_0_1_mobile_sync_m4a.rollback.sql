-- Rollback for 0004_v3_0_1_mobile_sync_m4a.sql
BEGIN;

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
                    name ~ '^users/[0-9a-f-]{36}/mobile_uploads/memos/[0-9a-f-]{36}\.(opus|webm)$'
                    OR name ~ '^users/[0-9a-f-]{36}/mobile_uploads/bundles/[0-9a-f-]{36}\.json$'
                )
                AND COALESCE(metadata->>'mimetype', '') IN ('audio/ogg', 'audio/webm', 'application/json')
                AND COALESCE((metadata->>'size')::bigint, 0) <= 2097152
            )
        $pol$;
    END IF;
END $$;

DELETE FROM public.schema_migrations WHERE version = '0004_v3_0_1_mobile_sync_m4a';

COMMIT;
