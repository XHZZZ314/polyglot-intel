"""Milestone M4 backend tests: R2 -> polyglot-sync dual-storage mirror, mobile staging & 72h purge."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import uuid

import pytest

from config import DEFAULT_USER_ID, WorkerSettings
from db.supabase_client import OfflineSupabaseStore
from pipelines.flag_prewarmer import run_flag_prewarmer
from pipelines.ingest_funnel import promote_item_to_l2
from providers.storage_r2 import LocalR2Store
from providers.storage_sync import SYNC_SCHEME_PREFIX, StorageSyncMirror, validate_sync_path
from schemas import CommuteFlagRow, StudyArticleRow


async def test_dual_storage_mirror_active_cache_mobile_staging_and_purge(tmp_path: Path) -> None:
    db = OfflineSupabaseStore(db_path=":memory:")
    r2 = LocalR2Store(tmp_path / "r2")
    cfg = WorkerSettings(_env_file=None, offline_mode="true", local_data_dir=str(tmp_path / "local"))
    mirror = StorageSyncMirror(settings=cfg)

    try:
        # 1. Cross-user sync path guard rejects foreign user_id
        with pytest.raises(PermissionError):
            validate_sync_path(
                f"{SYNC_SCHEME_PREFIX}users/{uuid.uuid4()}/mobile_uploads/memos/x.opus",
                expected_user_id=DEFAULT_USER_ID,
            )

        # 2. Promoting an article writes R2 FIRST then mirrors bundle.json + narration.opus + primer.opus to polyglot-sync
        art = db.upsert_article(
            StudyArticleRow(
                id=str(uuid.uuid4()),
                user_id=DEFAULT_USER_ID,
                funnel_stage="L1_PULSE",
                ingest_origin="auto_feed",
                lang="en",
                domain="finance",
                title="Dual Storage Test Article",
            )
        )
        res = await promote_item_to_l2(
            article=art,
            paragraphs=["Central banks rebalance liquidity buffers across global markets."],
            publisher="BIS",
            db=db,
            r2=r2,
            user_id=DEFAULT_USER_ID,
            settings=cfg,
            sync_mirror=mirror,
        )
        assert res.article.r2_bundle_key and r2.exists(res.article.r2_bundle_key)
        assert res.article.r2_audio_key and r2.exists(res.article.r2_audio_key)

        active_bundle = await mirror.get_bytes(
            f"users/{DEFAULT_USER_ID}/active/{art.id}/bundle.json",
            expected_user_id=DEFAULT_USER_ID,
        )
        active_audio = await mirror.get_bytes(
            f"users/{DEFAULT_USER_ID}/active/{art.id}/narration.opus",
            expected_user_id=DEFAULT_USER_ID,
        )
        active_primer = await mirror.get_bytes(
            f"users/{DEFAULT_USER_ID}/active/{art.id}/primer.opus",
            expected_user_id=DEFAULT_USER_ID,
        )
        assert active_bundle is not None and json.loads(active_bundle)["articleId"] == art.id
        assert active_audio is not None and active_audio.startswith(b"OggS")
        # primer.opus is no longer auto-generated (text-only overview/primer)
        assert active_primer is None

        # 3. Mobile 10s voice memo staged in polyglot-sync is transcribed & deleted by flag_prewarmer
        flag_id = str(uuid.uuid4())
        memo_rel = f"users/{DEFAULT_USER_ID}/mobile_uploads/memos/{flag_id}.opus"
        await mirror.put_bytes(memo_rel, active_audio, content_type="audio/ogg")
        db.create_commute_flag(
            CommuteFlagRow(
                id=flag_id,
                user_id=DEFAULT_USER_ID,
                article_id=art.id,
                paragraph_id="p1",
                selected_text="liquidity buffers",
                voice_memo_r2_key=f"{SYNC_SCHEME_PREFIX}{memo_rel}",
                inbox_status="pending",
            )
        )
        prewarm = await run_flag_prewarmer(
            db, r2, user_id=DEFAULT_USER_ID, settings=cfg, sync_mirror=mirror
        )
        assert flag_id in prewarm.flag_ids
        updated_flag = db.get_commute_flag(flag_id, DEFAULT_USER_ID)
        assert updated_flag is not None
        assert updated_flag.inbox_status == "prewarmed"
        assert updated_flag.voice_memo_r2_key is None
        assert await mirror.get_bytes(memo_rel, expected_user_id=DEFAULT_USER_ID) is None

        # 4. Mobile uploaded bundle promoted to R2 + active cache & deleted from staging
        mob_art_id = str(uuid.uuid4())
        db.upsert_article(
            StudyArticleRow(
                id=mob_art_id,
                user_id=DEFAULT_USER_ID,
                funnel_stage="L2_BUNDLE",
                ingest_origin="manual_url",
                lang="en",
                domain="ai",
                title="Mobile Authored Article",
            )
        )
        mob_staging = f"users/{DEFAULT_USER_ID}/mobile_uploads/bundles/{mob_art_id}.json"
        await mirror.put_bytes(mob_staging, active_bundle, content_type="application/json")
        promoted = await mirror.consume_mobile_uploaded_bundles(db, r2, user_id=DEFAULT_USER_ID)
        assert mob_art_id in promoted
        assert await mirror.get_bytes(mob_staging, expected_user_id=DEFAULT_USER_ID) is None
        reloaded_mob = db.get_article(mob_art_id, DEFAULT_USER_ID)
        assert reloaded_mob is not None and reloaded_mob.r2_bundle_key is not None
        assert r2.exists(reloaded_mob.r2_bundle_key)

        # 5. Synchronized 72h purge clears polyglot-sync active cache cleanly
        purged = await mirror.purge_article_active_cache(DEFAULT_USER_ID, art.id)
        assert len(purged) >= 2
        assert (
            await mirror.get_bytes(
                f"users/{DEFAULT_USER_ID}/active/{art.id}/bundle.json",
                expected_user_id=DEFAULT_USER_ID,
            )
            is None
        )

        # 6. Vault markdown backup mirror
        vault_path = await mirror.mirror_vault_markdown(DEFAULT_USER_ID, "boj-shift", "# BOJ Shift\n")
        assert vault_path.endswith("/vault/boj-shift.md")
        assert await mirror.get_bytes(vault_path, expected_user_id=DEFAULT_USER_ID) == b"# BOJ Shift\n"
    finally:
        db.close()
