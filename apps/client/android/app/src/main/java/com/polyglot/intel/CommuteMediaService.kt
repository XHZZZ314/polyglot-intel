package com.polyglot.intel

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.media.AudioAttributes as PlatformAudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.view.KeyEvent
import androidx.annotation.OptIn
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.core.content.IntentCompat
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.session.CommandButton
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import androidx.media3.session.SessionCommand
import androidx.media3.session.SessionResult
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import java.io.File
import java.lang.ref.WeakReference
import java.util.Locale
import java.util.concurrent.CopyOnWriteArraySet
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.max
import kotlin.math.min
import kotlin.math.round

data class SentenceCueItem(
    val sid: String,
    val pid: String,
    val startSec: Double,
    val endSec: Double,
)

data class TtsSegmentItem(
    val paragraphId: String,
    val sentenceId: String = "",
    val text: String,
    val lang: String = "en",
    val startSec: Double = 0.0,
    val endSec: Double = 5.0,
)

data class PlaybackSnapshot(
    val articleId: String,
    val paragraphId: String,
    val sentenceId: String = "",
    val positionSec: Double,
    val isPlaying: Boolean,
    val abLoopActive: Boolean = false,
    val abLoopStartSec: Double? = null,
    val abLoopEndSec: Double? = null,
)

interface CommuteBridgeListener {
    fun onDoubleTapFlag(
        articleId: String,
        paragraphId: String,
        currentPositionSec: Double,
        timestampMs: Long,
        sentenceId: String = "",
    )

    fun onPlaybackProgress(
        articleId: String,
        positionSec: Double,
        isPlaying: Boolean,
        paragraphId: String = "",
        sentenceId: String = "",
        engine: String = "media",
        abLoopActive: Boolean = false,
        abLoopStartSec: Double? = null,
        abLoopEndSec: Double? = null,
    )

    fun onPlaybackComplete(articleId: String) {}

    fun onTtsStatus(available: Boolean, reason: String, lang: String) {}
}

@OptIn(UnstableApi::class)
class CommuteMediaService : MediaSessionService() {

    private enum class PlaybackEngine {
        IDLE,
        EXOPLAYER,
        TTS,
        SYNTHETIC,
    }

    private var player: ExoPlayer? = null
    private var mediaSession: MediaSession? = null

    private val mainHandler = Handler(Looper.getMainLooper())
    private var lastMediaTapMs: Long = 0L
    private var pendingSingleTapRunnable: Runnable? = null

    private var playbackEngine: PlaybackEngine = PlaybackEngine.IDLE
    private var currentArticleId: String = ""
    private var initialParagraphId: String = "p1"
    private var currentParagraphId: String = ""
    private var currentSentenceId: String = ""
    private var currentTitle: String = "Polyglot Intel"
    private var currentLang: String = "en"
    private var currentPlaybackRate: Float = 1.0f
    private var requestedStartSec: Double = 0.0

    // Live sentence/paragraph cue table for ExoPlayer & synthetic timeline resolution
    private var sentenceCues: List<SentenceCueItem> = emptyList()

    // Single-sentence A-B loop state (main-looper confined)
    private var abLoopActive: Boolean = false
    private var abLoopStartSec: Double? = null
    private var abLoopEndSec: Double? = null
    private var lastAbLoopSeekAtMs: Long = 0L

    private var syntheticMode: Boolean = false
    private var syntheticPlaying: Boolean = false
    private var syntheticPositionSec: Double = 0.0

    // Android Native TextToSpeech engine state (main-looper confined)
    private var tts: TextToSpeech? = null
    private var ttsReady: Boolean = false
    private var ttsInitFailed: Boolean = false
    private val pendingTtsTasks = mutableListOf<() -> Unit>()
    private var ttsSegments: List<TtsSegmentItem> = emptyList()
    private var ttsSegmentIndex: Int = 0
    private var ttsPlaying: Boolean = false
    private var ttsPositionSec: Double = 0.0
    private var ttsSegmentStartedAtMs: Long = 0L
    private var ttsSegmentStartOffsetSec: Double = 0.0
    private val ttsGeneration = AtomicInteger(0)
    private var activeSegmentUtteranceId: String? = null
    private var oneShotUtteranceId: String? = null

    // AudioFocus & AudioBecomingNoisy handling for TTS playback
    private var audioManager: AudioManager? = null
    private var audioFocusRequest: Any? = null
    private var hasTtsAudioFocus: Boolean = false
    private var noisyReceiverRegistered: Boolean = false

    private val audioFocusChangeListener = AudioManager.OnAudioFocusChangeListener { focusChange ->
        mainHandler.post {
            when (focusChange) {
                AudioManager.AUDIOFOCUS_LOSS,
                AudioManager.AUDIOFOCUS_LOSS_TRANSIENT,
                AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK -> {
                    if (playbackEngine == PlaybackEngine.TTS && ttsPlaying) {
                        pausePlayback()
                    }
                    stopOneShotSpeechInternal()
                }
            }
        }
    }

    private val becomingNoisyReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY) {
                mainHandler.post {
                    if (playbackEngine == PlaybackEngine.TTS && ttsPlaying) {
                        pausePlayback()
                    }
                    stopOneShotSpeechInternal()
                }
            }
        }
    }

    @Volatile
    private var snapshotArticleId: String = ""
    @Volatile
    private var snapshotParagraphId: String = ""
    @Volatile
    private var snapshotSentenceId: String = ""
    @Volatile
    private var snapshotPositionSec: Double = 0.0
    @Volatile
    private var snapshotIsPlaying: Boolean = false
    @Volatile
    private var snapshotEngine: String = "media"
    @Volatile
    private var snapshotAbLoopActive: Boolean = false
    @Volatile
    private var snapshotAbLoopStartSec: Double? = null
    @Volatile
    private var snapshotAbLoopEndSec: Double? = null

    private val progressTicker = object : Runnable {
        override fun run() {
            val active = isCurrentlyPlaying()
            if (playbackEngine == PlaybackEngine.SYNTHETIC && syntheticMode && syntheticPlaying) {
                syntheticPositionSec += 0.25 * currentPlaybackRate.toDouble()
            } else if (playbackEngine == PlaybackEngine.TTS && ttsPlaying) {
                advanceInterpolatedTtsPosition()
            }
            enforceAbLoopIfNeededOnMain()
            updateSnapshotOnMain()
            emitProgress()
            if (active) {
                mainHandler.postDelayed(this, PROGRESS_INTERVAL_MS)
            }
        }
    }

    private val abLoopGuard = object : Runnable {
        override fun run() {
            if (!abLoopActive || !isCurrentlyPlaying() || playbackEngine != PlaybackEngine.EXOPLAYER) {
                return
            }
            if (enforceAbLoopIfNeededOnMain()) {
                updateSnapshotOnMain()
                emitProgress()
            }
            if (abLoopActive && isCurrentlyPlaying() && playbackEngine == PlaybackEngine.EXOPLAYER) {
                mainHandler.postDelayed(this, AB_LOOP_GUARD_INTERVAL_MS)
            }
        }
    }

    override fun onCreate() {
        super.onCreate()
        instanceRef = WeakReference(this)
        audioManager = getSystemService(Context.AUDIO_SERVICE) as? AudioManager
        ensureNotificationChannel()
        registerNoisyReceiverSafely()

        val audioAttributes = AudioAttributes.Builder()
            .setUsage(C.USAGE_MEDIA)
            .setContentType(C.AUDIO_CONTENT_TYPE_SPEECH)
            .build()

        val exoPlayer = ExoPlayer.Builder(this)
            .setAudioAttributes(audioAttributes, true)
            .setHandleAudioBecomingNoisy(true)
            .setWakeMode(C.WAKE_MODE_NETWORK)
            .build()

        exoPlayer.addListener(object : Player.Listener {
            override fun onIsPlayingChanged(isPlaying: Boolean) {
                if (playbackEngine != PlaybackEngine.EXOPLAYER) {
                    return
                }
                if (isPlaying && !syntheticMode) {
                    cancelFallbackNotificationOnly()
                }
                if (isPlaying) {
                    scheduleProgressTicker()
                    if (abLoopActive) {
                        scheduleAbLoopGuard()
                    }
                } else {
                    stopAbLoopGuard()
                }
                updateSnapshotOnMain()
                emitProgress()
            }

            override fun onPlaybackStateChanged(playbackState: Int) {
                if (playbackEngine != PlaybackEngine.EXOPLAYER) {
                    return
                }
                if (playbackState == Player.STATE_ENDED) {
                    val loopStart = abLoopStartSec
                    if (abLoopActive && loopStart != null) {
                        lastAbLoopSeekAtMs = SystemClock.elapsedRealtime()
                        exoPlayer.seekTo((loopStart * 1000.0).toLong())
                        exoPlayer.playWhenReady = true
                        exoPlayer.play()
                        updateSnapshotOnMain()
                        emitProgress()
                        scheduleProgressTicker()
                        scheduleAbLoopGuard()
                        return
                    }
                    stopProgressTicker()
                    stopAbLoopGuard()
                    updateSnapshotOnMain()
                    emitProgress()
                    emitPlaybackComplete(currentArticleId)
                    return
                }
                updateSnapshotOnMain()
                emitProgress()
            }

            override fun onPositionDiscontinuity(
                oldPosition: Player.PositionInfo,
                newPosition: Player.PositionInfo,
                reason: Int,
            ) {
                if (playbackEngine != PlaybackEngine.EXOPLAYER) {
                    return
                }
                updateSnapshotOnMain()
                emitProgress()
            }

            override fun onPlayerError(error: PlaybackException) {
                stopProgressTicker()
                stopAbLoopGuard()
                syntheticMode = false
                syntheticPlaying = false
                snapshotIsPlaying = false
                cancelFallbackForegroundNotification()
                updateSnapshotOnMain()
                emitProgress()
                fallbackToTtsAfterPlayerError()
            }
        })

        val flagCommand = SessionCommand(CUSTOM_ACTION_FLAG, Bundle.EMPTY)
        val flagButton = CommandButton.Builder(CommandButton.ICON_UNDEFINED)
            .setCustomIconResId(R.drawable.ic_commute_flag)
            .setDisplayName("🚩 插旗")
            .setSessionCommand(flagCommand)
            .build()

        val session = MediaSession.Builder(this, exoPlayer)
            .setCallback(CommuteMediaSessionCallback(flagCommand, flagButton))
            .setMediaButtonPreferences(listOf(flagButton))
            .build()

        player = exoPlayer
        mediaSession = session
        updateSnapshotOnMain()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_PREPARE_FOREGROUND) {
            promoteFallbackForegroundIfIdle()
        }
        return super.onStartCommand(intent, flags, startId)
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? {
        return mediaSession
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        val exoPlayer = player
        val exoActive = exoPlayer != null && exoPlayer.playWhenReady && exoPlayer.mediaItemCount > 0
        if (!exoActive && !syntheticPlaying && !ttsPlaying) {
            stopSelf()
        }
    }

    override fun onDestroy() {
        stopProgressTicker()
        stopAbLoopGuard()
        clearAbLoopInternal(emit = false)
        pendingSingleTapRunnable?.let { mainHandler.removeCallbacks(it) }
        pendingSingleTapRunnable = null
        unregisterNoisyReceiverSafely()
        shutdownTtsEngine()
        abandonTtsAudioFocus()
        snapshotIsPlaying = false
        cancelFallbackForegroundNotification()
        mediaSession?.run {
            player.release()
            release()
        }
        mediaSession = null
        player = null
        if (instanceRef?.get() === this) {
            instanceRef = null
        }
        super.onDestroy()
    }

    private fun runOnMain(action: () -> Unit) {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            action()
        } else {
            mainHandler.post(action)
        }
    }

    private fun registerNoisyReceiverSafely() {
        if (noisyReceiverRegistered) return
        try {
            ContextCompat.registerReceiver(
                this,
                becomingNoisyReceiver,
                IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY),
                ContextCompat.RECEIVER_NOT_EXPORTED,
            )
            noisyReceiverRegistered = true
        } catch (_: Throwable) {
            noisyReceiverRegistered = false
        }
    }

    private fun unregisterNoisyReceiverSafely() {
        if (!noisyReceiverRegistered) return
        try {
            unregisterReceiver(becomingNoisyReceiver)
        } catch (_: Throwable) {
            // Ignore if already unregistered
        } finally {
            noisyReceiverRegistered = false
        }
    }

    private fun ensureTtsInitialized(onReady: (Boolean) -> Unit) {
        runOnMain {
            if (ttsReady && tts != null) {
                onReady(true)
                return@runOnMain
            }
            if (ttsInitFailed) {
                onReady(false)
                return@runOnMain
            }
            pendingTtsTasks.add { onReady(ttsReady && tts != null) }
            if (tts != null) {
                return@runOnMain
            }

            try {
                var created: TextToSpeech? = null
                created = TextToSpeech(applicationContext) { status ->
                    mainHandler.post {
                        val engine = created
                        if (status == TextToSpeech.SUCCESS && engine != null) {
                            configureTtsEngineAttributes(engine)
                            engine.setOnUtteranceProgressListener(buildUtteranceProgressListener())
                            ttsReady = true
                            ttsInitFailed = false
                            emitTtsStatus(true, "ready", currentLang)
                        } else {
                            ttsReady = false
                            ttsInitFailed = true
                            try {
                                engine?.shutdown()
                            } catch (_: Throwable) {
                                // Ignore
                            }
                            if (tts === engine) {
                                tts = null
                            }
                            emitTtsStatus(false, "init_failed", currentLang)
                        }
                        val tasks = pendingTtsTasks.toList()
                        pendingTtsTasks.clear()
                        for (task in tasks) {
                            task()
                        }
                    }
                }
                tts = created
            } catch (_: Throwable) {
                ttsReady = false
                ttsInitFailed = true
                tts = null
                emitTtsStatus(false, "init_failed", currentLang)
                val tasks = pendingTtsTasks.toList()
                pendingTtsTasks.clear()
                for (task in tasks) {
                    task()
                }
            }
        }
    }

    private fun configureTtsEngineAttributes(engine: TextToSpeech) {
        try {
            val attrs = PlatformAudioAttributes.Builder()
                .setUsage(PlatformAudioAttributes.USAGE_MEDIA)
                .setContentType(PlatformAudioAttributes.CONTENT_TYPE_SPEECH)
                .build()
            engine.setAudioAttributes(attrs)
        } catch (_: Throwable) {
            // Best-effort audio attributes
        }
    }

    private fun buildUtteranceProgressListener(): UtteranceProgressListener {
        return object : UtteranceProgressListener() {
            override fun onStart(utteranceId: String?) {
                // Position clock starts immediately on speak(); nothing required here.
            }

            override fun onDone(utteranceId: String?) {
                if (utteranceId.isNullOrBlank()) return
                mainHandler.post {
                    handleTtsUtteranceFinished(utteranceId)
                }
            }

            @Deprecated("Deprecated in Java")
            override fun onError(utteranceId: String?) {
                if (utteranceId.isNullOrBlank()) return
                mainHandler.post {
                    handleTtsUtteranceError(utteranceId)
                }
            }

            override fun onError(utteranceId: String?, errorCode: Int) {
                if (utteranceId.isNullOrBlank()) return
                mainHandler.post {
                    handleTtsUtteranceError(utteranceId)
                }
            }
        }
    }

    private fun handleTtsUtteranceFinished(utteranceId: String) {
        if (utteranceId == oneShotUtteranceId) {
            oneShotUtteranceId = null
            if (!ttsPlaying) {
                abandonTtsAudioFocus()
            }
            return
        }
        if (
            playbackEngine != PlaybackEngine.TTS ||
            !ttsPlaying ||
            utteranceId != activeSegmentUtteranceId
        ) {
            return
        }
        activeSegmentUtteranceId = null
        val finishedSeg = ttsSegments.getOrNull(ttsSegmentIndex)
        if (finishedSeg != null) {
            ttsPositionSec = max(ttsPositionSec, finishedSeg.endSec)
        }
        if (abLoopActive) {
            val loopStart = abLoopStartSec
            val loopEnd = abLoopEndSec
            if (loopStart != null && loopEnd != null && loopEnd > loopStart + AB_LOOP_EPSILON_SEC) {
                val nextSeg = ttsSegments.getOrNull(ttsSegmentIndex + 1)
                val reachedLoopEnd =
                    nextSeg == null ||
                    ttsPositionSec >= loopEnd - AB_LOOP_EPSILON_SEC ||
                    nextSeg.startSec >= loopEnd - AB_LOOP_EPSILON_SEC
                if (reachedLoopEnd) {
                    val loopIdx = findSegmentIndexForPosition(ttsSegments, "", loopStart)
                    val loopSeg = ttsSegments[loopIdx]
                    ttsSegmentIndex = loopIdx
                    ttsPositionSec = max(loopStart, loopSeg.startSec)
                    currentParagraphId = loopSeg.paragraphId.ifBlank { currentParagraphId }
                    currentSentenceId = loopSeg.sentenceId
                    updateSnapshotOnMain()
                    emitProgress()
                    speakCurrentTtsSegment()
                    return
                }
            }
        }
        val nextIndex = ttsSegmentIndex + 1
        if (nextIndex >= ttsSegments.size) {
            ttsPlaying = false
            stopProgressTicker()
            abandonTtsAudioFocus()
            cancelFallbackForegroundNotification()
            updateSnapshotOnMain()
            emitProgress()
            emitPlaybackComplete(currentArticleId)
            return
        }
        ttsSegmentIndex = nextIndex
        ttsPositionSec = ttsSegments[nextIndex].startSec
        speakCurrentTtsSegment()
    }

    private fun handleTtsUtteranceError(utteranceId: String) {
        if (utteranceId == oneShotUtteranceId) {
            oneShotUtteranceId = null
            if (!ttsPlaying) {
                abandonTtsAudioFocus()
            }
            return
        }
        if (
            playbackEngine != PlaybackEngine.TTS ||
            !ttsPlaying ||
            utteranceId != activeSegmentUtteranceId
        ) {
            return
        }
        activeSegmentUtteranceId = null
        val nextIndex = ttsSegmentIndex + 1
        if (nextIndex < ttsSegments.size) {
            ttsSegmentIndex = nextIndex
            ttsPositionSec = ttsSegments[nextIndex].startSec
            speakCurrentTtsSegment()
        } else {
            ttsPlaying = false
            stopProgressTicker()
            abandonTtsAudioFocus()
            cancelFallbackForegroundNotification()
            updateSnapshotOnMain()
            emitProgress()
            emitPlaybackComplete(currentArticleId)
        }
    }

    private fun shutdownTtsEngine() {
        ttsGeneration.incrementAndGet()
        activeSegmentUtteranceId = null
        oneShotUtteranceId = null
        ttsPlaying = false
        ttsReady = false
        pendingTtsTasks.clear()
        val engine = tts
        tts = null
        if (engine != null) {
            try {
                engine.stop()
            } catch (_: Throwable) {
                // Ignore
            }
            try {
                engine.shutdown()
            } catch (_: Throwable) {
                // Ignore
            }
        }
    }

    private fun requestTtsAudioFocus(): Boolean {
        val am = audioManager ?: return true
        if (hasTtsAudioFocus) return true
        return try {
            val result = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val attrs = PlatformAudioAttributes.Builder()
                    .setUsage(PlatformAudioAttributes.USAGE_MEDIA)
                    .setContentType(PlatformAudioAttributes.CONTENT_TYPE_SPEECH)
                    .build()
                val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                    .setAudioAttributes(attrs)
                    .setOnAudioFocusChangeListener(audioFocusChangeListener)
                    .build()
                audioFocusRequest = req
                am.requestAudioFocus(req)
            } else {
                @Suppress("DEPRECATION")
                am.requestAudioFocus(
                    audioFocusChangeListener,
                    AudioManager.STREAM_MUSIC,
                    AudioManager.AUDIOFOCUS_GAIN,
                )
            }
            hasTtsAudioFocus = result == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
            hasTtsAudioFocus
        } catch (_: Throwable) {
            true
        }
    }

    private fun abandonTtsAudioFocus() {
        val am = audioManager ?: return
        if (!hasTtsAudioFocus) return
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val req = audioFocusRequest as? AudioFocusRequest
                if (req != null) {
                    am.abandonAudioFocusRequest(req)
                }
                audioFocusRequest = null
            } else {
                @Suppress("DEPRECATION")
                am.abandonAudioFocus(audioFocusChangeListener)
            }
        } catch (_: Throwable) {
            // Ignore
        } finally {
            hasTtsAudioFocus = false
        }
    }

    private fun resolveLocaleCandidates(lang: String): List<Locale> {
        return when (lang.trim().lowercase(Locale.ROOT)) {
            "ja", "ja-jp", "jp" -> listOf(Locale.JAPAN, Locale.JAPANESE)
            "de", "de-de" -> listOf(Locale.GERMANY, Locale.GERMAN)
            "zh", "zh-cn", "zh-hans" -> listOf(Locale.SIMPLIFIED_CHINESE, Locale.CHINESE)
            else -> listOf(Locale.US, Locale.UK, Locale.ENGLISH)
        }
    }

    private fun configureTtsLanguage(engine: TextToSpeech, lang: String): String? {
        val normalizedLang = when (lang.trim().lowercase(Locale.ROOT)) {
            "ja", "ja-jp", "jp" -> "ja"
            "de", "de-de" -> "de"
            "zh", "zh-cn", "zh-hans" -> "zh"
            else -> "en"
        }
        val candidates = resolveLocaleCandidates(normalizedLang)
        for (locale in candidates) {
            val status = try {
                engine.setLanguage(locale)
            } catch (_: Throwable) {
                TextToSpeech.LANG_NOT_SUPPORTED
            }
            if (status >= TextToSpeech.LANG_AVAILABLE) {
                return null
            }
        }

        // Try matching any installed voice for the target language family
        val targetLangCode = candidates.first().language
        try {
            val voices = engine.voices
            if (voices != null) {
                val matched = voices.firstOrNull { v ->
                    v.locale?.language.equals(targetLangCode, ignoreCase = true) &&
                        !v.isNetworkConnectionRequired
                } ?: voices.firstOrNull { v ->
                    v.locale?.language.equals(targetLangCode, ignoreCase = true)
                }
                if (matched != null) {
                    engine.voice = matched
                    return null
                }
            }
        } catch (_: Throwable) {
            // Some OEM TTS engines throw on engine.voices
        }

        // Language pack missing on this device: notify UI cleanly while still attempting engine default
        emitTtsStatus(false, "missing_language_data", normalizedLang)
        try {
            engine.setLanguage(candidates.first())
        } catch (_: Throwable) {
            // Ignore
        }
        return "missing_language_data"
    }

    private fun buildTtsSpeakParams(): Bundle {
        return Bundle().apply {
            putInt(TextToSpeech.Engine.KEY_PARAM_STREAM, AudioManager.STREAM_MUSIC)
            putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, 1.0f)
        }
    }

    private fun clampSpeechText(raw: String): String {
        val trimmed = raw.trim()
        val maxLen = try {
            max(500, TextToSpeech.getMaxSpeechInputLength() - 64)
        } catch (_: Throwable) {
            3800
        }
        return if (trimmed.length > maxLen) trimmed.substring(0, maxLen) else trimmed
    }

    private fun findSegmentIndexForPosition(
        segments: List<TtsSegmentItem>,
        paragraphId: String,
        positionSec: Double,
    ): Int {
        if (segments.isEmpty()) return 0
        val exactTimeIdx = segments.indexOfFirst { seg ->
            positionSec >= seg.startSec && positionSec < seg.endSec
        }
        if (exactTimeIdx >= 0) return exactTimeIdx

        if (positionSec > 0.0) {
            var nearestIdx = 0
            for (i in segments.indices) {
                if (segments[i].startSec <= positionSec) {
                    nearestIdx = i
                } else {
                    break
                }
            }
            return nearestIdx
        }

        if (paragraphId.isNotBlank()) {
            val pidIdx = segments.indexOfFirst { it.paragraphId == paragraphId }
            if (pidIdx >= 0) return pidIdx
        }
        return 0
    }

    private fun advanceInterpolatedTtsPosition() {
        val seg = ttsSegments.getOrNull(ttsSegmentIndex) ?: return
        val elapsedSec = max(0.0, (SystemClock.elapsedRealtime() - ttsSegmentStartedAtMs) / 1000.0)
        val scaledElapsed = elapsedSec * currentPlaybackRate.toDouble()
        val segCeiling = if (seg.endSec > seg.startSec + 0.15) seg.endSec - 0.1 else seg.endSec
        val candidate = ttsSegmentStartOffsetSec + scaledElapsed
        ttsPositionSec = min(segCeiling, max(seg.startSec, candidate))
    }

    private fun startTtsPlayback(startParagraphId: String, startSec: Double) {
        if (ttsSegments.isEmpty()) {
            startSyntheticPlayback(startSec)
            return
        }
        playbackEngine = PlaybackEngine.TTS
        syntheticMode = false
        syntheticPlaying = false
        val exoPlayer = player
        exoPlayer?.stop()
        exoPlayer?.clearMediaItems()

        ttsSegmentIndex = findSegmentIndexForPosition(ttsSegments, startParagraphId, startSec)
        val initialSeg = ttsSegments[ttsSegmentIndex]
        currentParagraphId = initialSeg.paragraphId.ifBlank { currentParagraphId }
        currentSentenceId = initialSeg.sentenceId
        ttsPositionSec = max(initialSeg.startSec, startSec)
        ttsPlaying = true

        promoteFallbackForegroundIfIdle()
        updateSnapshotOnMain()
        emitProgress()
        scheduleProgressTicker()
        speakCurrentTtsSegment()
    }

    private fun startSyntheticPlayback(startSec: Double) {
        stopTtsPlaybackInternal(keepSegments = false)
        playbackEngine = PlaybackEngine.SYNTHETIC
        syntheticMode = true
        syntheticPositionSec = max(0.0, startSec)
        syntheticPlaying = true
        val exoPlayer = player
        exoPlayer?.stop()
        exoPlayer?.clearMediaItems()
        promoteFallbackForegroundIfIdle()
        updateSnapshotOnMain()
        emitProgress()
        scheduleProgressTicker()
    }

    private fun speakCurrentTtsSegment() {
        if (playbackEngine != PlaybackEngine.TTS || !ttsPlaying) return
        val seg = ttsSegments.getOrNull(ttsSegmentIndex)
        if (seg == null) {
            ttsPlaying = false
            stopProgressTicker()
            abandonTtsAudioFocus()
            cancelFallbackForegroundNotification()
            updateSnapshotOnMain()
            emitProgress()
            emitPlaybackComplete(currentArticleId)
            return
        }

        currentParagraphId = seg.paragraphId.ifBlank { currentParagraphId }
        currentSentenceId = seg.sentenceId
        ttsSegmentStartOffsetSec = max(seg.startSec, min(seg.endSec, ttsPositionSec))
        ttsSegmentStartedAtMs = SystemClock.elapsedRealtime()

        val gen = ttsGeneration.incrementAndGet()
        val utteranceId = "seg_${gen}_${ttsSegmentIndex}"
        activeSegmentUtteranceId = utteranceId
        val textToSpeak = clampSpeechText(seg.text)
        if (textToSpeak.isEmpty()) {
            handleTtsUtteranceFinished(utteranceId)
            return
        }

        ensureTtsInitialized { ready ->
            if (ttsGeneration.get() != gen || playbackEngine != PlaybackEngine.TTS || !ttsPlaying) {
                return@ensureTtsInitialized
            }
            val engine = tts
            if (!ready || engine == null) {
                // Fall back to synthetic clock if device truly has no working TTS engine
                startSyntheticPlayback(ttsPositionSec)
                return@ensureTtsInitialized
            }
            requestTtsAudioFocus()
            configureTtsLanguage(engine, seg.lang.ifBlank { currentLang })
            try {
                engine.setSpeechRate(currentPlaybackRate)
                val speakRes = engine.speak(
                    textToSpeak,
                    TextToSpeech.QUEUE_FLUSH,
                    buildTtsSpeakParams(),
                    utteranceId,
                )
                if (speakRes == TextToSpeech.ERROR) {
                    handleTtsUtteranceError(utteranceId)
                }
            } catch (_: Throwable) {
                handleTtsUtteranceError(utteranceId)
            }
        }
    }

    private fun stopTtsPlaybackInternal(keepSegments: Boolean) {
        ttsGeneration.incrementAndGet()
        activeSegmentUtteranceId = null
        ttsPlaying = false
        try {
            tts?.stop()
        } catch (_: Throwable) {
            // Ignore
        }
        if (!keepSegments) {
            ttsSegments = emptyList()
            ttsSegmentIndex = 0
        }
        abandonTtsAudioFocus()
    }

    private fun stopOneShotSpeechInternal() {
        if (oneShotUtteranceId == null) return
        oneShotUtteranceId = null
        ttsGeneration.incrementAndGet()
        try {
            tts?.stop()
        } catch (_: Throwable) {
            // Ignore
        }
        if (!ttsPlaying) {
            abandonTtsAudioFocus()
        }
    }

    private fun fallbackToTtsAfterPlayerError() {
        if (ttsSegments.isNotEmpty()) {
            val resumeSec = if (snapshotPositionSec > 0.0) snapshotPositionSec else requestedStartSec
            val startPid = currentParagraphId.ifBlank { initialParagraphId }
            startTtsPlayback(startPid, max(0.0, resumeSec))
        } else {
            playbackEngine = PlaybackEngine.IDLE
        }
    }

    fun loadAndPlay(
        articleId: String,
        paragraphId: String,
        filePath: String,
        startSec: Double,
        title: String,
        lang: String = "en",
        playbackRate: Float = currentPlaybackRate,
        segments: List<TtsSegmentItem> = emptyList(),
        cues: List<SentenceCueItem> = emptyList(),
    ) {
        runOnMain {
            val exoPlayer = player ?: return@runOnMain
            stopOneShotSpeechInternal()
            stopTtsPlaybackInternal(keepSegments = false)
            stopAbLoopGuard()

            // Automatically clear A-B loop when switching to a different article
            if (currentArticleId.isNotBlank() && currentArticleId != articleId) {
                clearAbLoopInternal(emit = false)
            }

            currentArticleId = articleId
            initialParagraphId = paragraphId.ifBlank { "p1" }
            currentParagraphId = initialParagraphId
            currentSentenceId = ""
            currentTitle = title.ifBlank { "Polyglot Intel" }
            currentLang = lang.ifBlank { "en" }
            currentPlaybackRate = clampPlaybackRate(playbackRate)
            ttsSegments = segments
            sentenceCues = cues.sortedBy { it.startSec }
            val clampedStartSec = max(0.0, startSec)
            requestedStartSec = clampedStartSec
            snapshotPositionSec = clampedStartSec

            val resolvedUri = resolveMediaUri(applicationContext, articleId, filePath)
            if (resolvedUri == null) {
                if (ttsSegments.isNotEmpty()) {
                    startTtsPlayback(initialParagraphId, clampedStartSec)
                } else {
                    startSyntheticPlayback(clampedStartSec)
                }
                return@runOnMain
            }

            playbackEngine = PlaybackEngine.EXOPLAYER
            syntheticMode = false
            syntheticPlaying = false
            if (sentenceCues.isEmpty()) {
                // Never emit stale initial "p1" when ExoPlayer has no cue table
                currentParagraphId = ""
                currentSentenceId = ""
            } else {
                val initialCue = resolveCueAtPosition(clampedStartSec)
                currentParagraphId = initialCue?.pid ?: ""
                currentSentenceId = initialCue?.sid ?: ""
            }
            val metadata = MediaMetadata.Builder()
                .setTitle(currentTitle)
                .setArtist("Polyglot Intel")
                .build()
            val mediaItem = MediaItem.Builder()
                .setUri(resolvedUri)
                .setMediaId(articleId)
                .setMediaMetadata(metadata)
                .build()

            exoPlayer.setMediaItem(mediaItem, (clampedStartSec * 1000.0).toLong())
            exoPlayer.setPlaybackSpeed(currentPlaybackRate)
            exoPlayer.prepare()
            exoPlayer.playWhenReady = true
            exoPlayer.play()
            cancelFallbackNotificationOnly()
            mainHandler.post { cancelFallbackNotificationOnly() }
            updateSnapshotOnMain()
            emitProgress()
            scheduleProgressTicker()
            if (abLoopActive) {
                scheduleAbLoopGuard()
            }
        }
    }

    fun pausePlayback() {
        runOnMain {
            when (playbackEngine) {
                PlaybackEngine.SYNTHETIC -> {
                    syntheticPlaying = false
                }
                PlaybackEngine.TTS -> {
                    stopTtsPlaybackInternal(keepSegments = true)
                }
                PlaybackEngine.EXOPLAYER -> {
                    player?.pause()
                }
                PlaybackEngine.IDLE -> {
                    player?.pause()
                }
            }
            stopProgressTicker()
            stopAbLoopGuard()
            updateSnapshotOnMain()
            emitProgress()
        }
    }

    fun stopPlayback() {
        runOnMain {
            clearAbLoopInternal(emit = false)
            stopOneShotSpeechInternal()
            stopTtsPlaybackInternal(keepSegments = false)
            syntheticMode = false
            syntheticPlaying = false
            syntheticPositionSec = 0.0
            player?.stop()
            player?.clearMediaItems()
            stopProgressTicker()
            stopAbLoopGuard()
            playbackEngine = PlaybackEngine.IDLE
            currentParagraphId = ""
            currentSentenceId = ""
            snapshotPositionSec = 0.0
            cancelFallbackForegroundNotification()
            updateSnapshotOnMain()
            emitProgress()
        }
    }

    fun resumePlayback() {
        runOnMain {
            stopOneShotSpeechInternal()
            if (abLoopActive) {
                val loopStart = abLoopStartSec
                val loopEnd = abLoopEndSec
                if (loopStart != null && loopEnd != null && loopEnd > loopStart + AB_LOOP_EPSILON_SEC) {
                    val cur = currentPositionSec()
                    if (cur < loopStart || cur >= loopEnd - AB_LOOP_EPSILON_SEC) {
                        seekActiveEngineOnMain(loopStart, restartTtsIfPlaying = false)
                    }
                }
            }
            when (playbackEngine) {
                PlaybackEngine.SYNTHETIC -> {
                    syntheticPlaying = true
                    scheduleProgressTicker()
                }
                PlaybackEngine.TTS -> {
                    if (ttsSegments.isNotEmpty()) {
                        if (ttsSegmentIndex >= ttsSegments.size) {
                            ttsSegmentIndex = 0
                            ttsPositionSec = ttsSegments[0].startSec
                        }
                        ttsPlaying = true
                        promoteFallbackForegroundIfIdle()
                        scheduleProgressTicker()
                        speakCurrentTtsSegment()
                    }
                }
                PlaybackEngine.EXOPLAYER -> {
                    player?.setPlaybackSpeed(currentPlaybackRate)
                    player?.play()
                    if (abLoopActive) {
                        scheduleAbLoopGuard()
                    }
                }
                PlaybackEngine.IDLE -> {
                    if (ttsSegments.isNotEmpty()) {
                        startTtsPlayback(currentParagraphId.ifBlank { initialParagraphId }, ttsPositionSec)
                        return@runOnMain
                    } else {
                        player?.play()
                    }
                }
            }
            updateSnapshotOnMain()
            emitProgress()
        }
    }

    fun setAbLoop(startSec: Double, endSec: Double) {
        runOnMain {
            if (!startSec.isFinite() || !endSec.isFinite()) {
                clearAbLoopInternal(emit = true)
                return@runOnMain
            }
            val clampedStart = max(0.0, startSec)
            if (endSec <= clampedStart + AB_LOOP_EPSILON_SEC) {
                clearAbLoopInternal(emit = true)
                return@runOnMain
            }
            abLoopActive = true
            abLoopStartSec = round(clampedStart * 1000.0) / 1000.0
            abLoopEndSec = round(endSec * 1000.0) / 1000.0
            lastAbLoopSeekAtMs = 0L

            val cur = currentPositionSec()
            if (cur < clampedStart || cur >= endSec - AB_LOOP_EPSILON_SEC) {
                seekActiveEngineOnMain(clampedStart, restartTtsIfPlaying = true)
            }
            if (isCurrentlyPlaying() && playbackEngine == PlaybackEngine.EXOPLAYER) {
                scheduleAbLoopGuard()
            }
            updateSnapshotOnMain()
            emitProgress()
        }
    }

    fun clearAbLoop() {
        runOnMain {
            clearAbLoopInternal(emit = true)
        }
    }

    private fun clearAbLoopInternal(emit: Boolean) {
        abLoopActive = false
        abLoopStartSec = null
        abLoopEndSec = null
        lastAbLoopSeekAtMs = 0L
        stopAbLoopGuard()
        if (emit) {
            updateSnapshotOnMain()
            emitProgress()
        }
    }

    private fun seekActiveEngineOnMain(clamped: Double, restartTtsIfPlaying: Boolean) {
        when (playbackEngine) {
            PlaybackEngine.SYNTHETIC -> {
                syntheticPositionSec = clamped
            }
            PlaybackEngine.TTS -> {
                if (ttsSegments.isNotEmpty()) {
                    val wasPlaying = ttsPlaying
                    val targetIdx = findSegmentIndexForPosition(ttsSegments, "", clamped)
                    ttsSegmentIndex = targetIdx
                    ttsPositionSec = clamped
                    currentParagraphId = ttsSegments[targetIdx].paragraphId.ifBlank { currentParagraphId }
                    currentSentenceId = ttsSegments[targetIdx].sentenceId
                    if (wasPlaying && restartTtsIfPlaying) {
                        ttsGeneration.incrementAndGet()
                        activeSegmentUtteranceId = null
                        try {
                            tts?.stop()
                        } catch (_: Throwable) {
                            // Ignore
                        }
                        speakCurrentTtsSegment()
                    }
                } else {
                    ttsPositionSec = clamped
                }
            }
            PlaybackEngine.EXOPLAYER, PlaybackEngine.IDLE -> {
                player?.seekTo((clamped * 1000.0).toLong())
            }
        }
    }

    fun seekToSec(positionSec: Double) {
        runOnMain {
            val clamped = max(0.0, positionSec)
            seekActiveEngineOnMain(clamped, restartTtsIfPlaying = true)
            updateSnapshotOnMain()
            emitProgress()
        }
    }

    fun setPlaybackRate(rate: Float) {
        runOnMain {
            currentPlaybackRate = clampPlaybackRate(rate)
            when (playbackEngine) {
                PlaybackEngine.EXOPLAYER -> {
                    player?.setPlaybackSpeed(currentPlaybackRate)
                }
                PlaybackEngine.TTS -> {
                    if (ttsPlaying) {
                        ttsGeneration.incrementAndGet()
                        activeSegmentUtteranceId = null
                        try {
                            tts?.stop()
                        } catch (_: Throwable) {
                            // Ignore
                        }
                        speakCurrentTtsSegment()
                    }
                }
                else -> Unit
            }
        }
    }

    fun speakOneShot(
        text: String,
        lang: String,
        rate: Float,
        onResult: (Boolean, String?) -> Unit,
    ) {
        runOnMain {
            val cleaned = clampSpeechText(text)
            if (cleaned.isEmpty()) {
                onResult(false, "empty")
                return@runOnMain
            }

            // Pause article playback so quick pronunciation never overlaps with narration
            if (isCurrentlyPlaying()) {
                pausePlayback()
            }

            val gen = ttsGeneration.incrementAndGet()
            val utteranceId = "oneshot_${gen}"
            oneShotUtteranceId = utteranceId
            val effectiveRate = clampPlaybackRate(rate)

            ensureTtsInitialized { ready ->
                if (ttsGeneration.get() != gen) {
                    onResult(false, "cancelled")
                    return@ensureTtsInitialized
                }
                val engine = tts
                if (!ready || engine == null) {
                    onResult(false, "init_failed")
                    return@ensureTtsInitialized
                }
                requestTtsAudioFocus()
                val langWarning = configureTtsLanguage(engine, lang)
                try {
                    engine.setSpeechRate(effectiveRate)
                    val res = engine.speak(
                        cleaned,
                        TextToSpeech.QUEUE_FLUSH,
                        buildTtsSpeakParams(),
                        utteranceId,
                    )
                    if (res == TextToSpeech.SUCCESS) {
                        onResult(true, langWarning)
                    } else {
                        oneShotUtteranceId = null
                        onResult(false, "speak_error")
                    }
                } catch (_: Throwable) {
                    oneShotUtteranceId = null
                    onResult(false, "speak_exception")
                }
            }
        }
    }

    fun stopOneShotSpeech() {
        runOnMain {
            stopOneShotSpeechInternal()
        }
    }

    fun getPlaybackSnapshot(): PlaybackSnapshot {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            updateSnapshotOnMain()
            return PlaybackSnapshot(
                articleId = snapshotArticleId,
                paragraphId = snapshotParagraphId,
                sentenceId = snapshotSentenceId,
                positionSec = snapshotPositionSec,
                isPlaying = snapshotIsPlaying,
                abLoopActive = snapshotAbLoopActive,
                abLoopStartSec = snapshotAbLoopStartSec,
                abLoopEndSec = snapshotAbLoopEndSec,
            )
        }
        val latch = CountDownLatch(1)
        mainHandler.post {
            try {
                updateSnapshotOnMain()
            } finally {
                latch.countDown()
            }
        }
        try {
            latch.await(100L, TimeUnit.MILLISECONDS)
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
        }
        return PlaybackSnapshot(
            articleId = snapshotArticleId,
            paragraphId = snapshotParagraphId,
            sentenceId = snapshotSentenceId,
            positionSec = snapshotPositionSec,
            isPlaying = snapshotIsPlaying,
            abLoopActive = snapshotAbLoopActive,
            abLoopStartSec = snapshotAbLoopStartSec,
            abLoopEndSec = snapshotAbLoopEndSec,
        )
    }

    private fun resolveCueAtPosition(positionSec: Double): SentenceCueItem? {
        if (sentenceCues.isEmpty()) return null
        // 1. Half-open interval [startSec, endSec) for crisp boundary transitions
        for (cue in sentenceCues) {
            if (positionSec >= cue.startSec && positionSec < cue.endSec) {
                return cue
            }
        }
        // 2. Inclusive endSec boundary (e.g. final sentence end)
        for (cue in sentenceCues) {
            if (positionSec >= cue.startSec && positionSec <= cue.endSec) {
                return cue
            }
        }
        // 3. Inter-sentence gap or tail silence: keep the latest cue that has started
        var latestStarted: SentenceCueItem? = null
        for (cue in sentenceCues) {
            if (cue.startSec <= positionSec) {
                latestStarted = cue
            } else {
                break
            }
        }
        return latestStarted ?: sentenceCues.first()
    }

    private fun resolveActiveIdsForPosition(positionSec: Double): Pair<String, String> {
        return when (playbackEngine) {
            PlaybackEngine.EXOPLAYER -> {
                val cue = resolveCueAtPosition(positionSec)
                if (cue != null) {
                    Pair(cue.pid, cue.sid)
                } else {
                    // Never emit stale initial "p1" when ExoPlayer has no sentenceCues
                    Pair("", "")
                }
            }
            PlaybackEngine.TTS -> {
                Pair(currentParagraphId, currentSentenceId)
            }
            PlaybackEngine.SYNTHETIC -> {
                val cue = resolveCueAtPosition(positionSec)
                if (cue != null) {
                    Pair(cue.pid, cue.sid)
                } else {
                    Pair(currentParagraphId, currentSentenceId)
                }
            }
            PlaybackEngine.IDLE -> {
                val cue = resolveCueAtPosition(positionSec)
                if (cue != null) {
                    Pair(cue.pid, cue.sid)
                } else {
                    Pair("", "")
                }
            }
        }
    }

    private fun enforceAbLoopIfNeededOnMain(): Boolean {
        if (!abLoopActive) return false
        val startSec = abLoopStartSec ?: return false
        val endSec = abLoopEndSec ?: return false
        if (endSec <= startSec + AB_LOOP_EPSILON_SEC) return false
        val triggerSec = endSec - AB_LOOP_EPSILON_SEC

        when (playbackEngine) {
            PlaybackEngine.EXOPLAYER -> {
                val exoPlayer = player ?: return false
                val posSec = exoPlayer.currentPosition / 1000.0
                val nowMs = SystemClock.elapsedRealtime()
                if (posSec >= triggerSec && (nowMs - lastAbLoopSeekAtMs) >= AB_LOOP_SEEK_DEBOUNCE_MS) {
                    lastAbLoopSeekAtMs = nowMs
                    exoPlayer.seekTo((startSec * 1000.0).toLong())
                    return true
                }
            }
            PlaybackEngine.SYNTHETIC -> {
                if (syntheticPlaying && syntheticPositionSec >= triggerSec) {
                    syntheticPositionSec = startSec
                    return true
                }
            }
            else -> Unit
        }
        return false
    }

    private fun updateSnapshotOnMain() {
        if (Looper.myLooper() != Looper.getMainLooper()) {
            return
        }
        val posSec = currentPositionSec()
        val (resolvedPid, resolvedSid) = resolveActiveIdsForPosition(posSec)
        if (playbackEngine == PlaybackEngine.EXOPLAYER || (playbackEngine == PlaybackEngine.SYNTHETIC && sentenceCues.isNotEmpty())) {
            currentParagraphId = resolvedPid
            currentSentenceId = resolvedSid
        }
        snapshotArticleId = currentArticleId
        snapshotParagraphId = resolvedPid
        snapshotSentenceId = resolvedSid
        snapshotPositionSec = posSec
        snapshotIsPlaying = isCurrentlyPlaying()
        snapshotEngine = when (playbackEngine) {
            PlaybackEngine.TTS -> "tts"
            PlaybackEngine.SYNTHETIC -> "synthetic"
            else -> "media"
        }
        snapshotAbLoopActive = abLoopActive
        snapshotAbLoopStartSec = abLoopStartSec
        snapshotAbLoopEndSec = abLoopEndSec
    }

    private fun isCurrentlyPlaying(): Boolean {
        return when (playbackEngine) {
            PlaybackEngine.SYNTHETIC -> syntheticPlaying
            PlaybackEngine.TTS -> ttsPlaying
            PlaybackEngine.EXOPLAYER -> player?.isPlaying == true
            PlaybackEngine.IDLE -> false
        }
    }

    private fun currentPositionSec(): Double {
        val raw = when (playbackEngine) {
            PlaybackEngine.SYNTHETIC -> syntheticPositionSec
            PlaybackEngine.TTS -> ttsPositionSec
            PlaybackEngine.EXOPLAYER -> {
                val ms = player?.currentPosition ?: 0L
                ms / 1000.0
            }
            PlaybackEngine.IDLE -> snapshotPositionSec
        }
        return round(max(0.0, raw) * 100.0) / 100.0
    }

    private fun scheduleProgressTicker() {
        stopProgressTicker()
        mainHandler.postDelayed(progressTicker, PROGRESS_INTERVAL_MS)
    }

    private fun stopProgressTicker() {
        mainHandler.removeCallbacks(progressTicker)
    }

    private fun scheduleAbLoopGuard() {
        stopAbLoopGuard()
        if (abLoopActive && playbackEngine == PlaybackEngine.EXOPLAYER) {
            mainHandler.postDelayed(abLoopGuard, AB_LOOP_GUARD_INTERVAL_MS)
        }
    }

    private fun stopAbLoopGuard() {
        mainHandler.removeCallbacks(abLoopGuard)
    }

    private fun emitProgress() {
        updateSnapshotOnMain()
        val pos = snapshotPositionSec
        val playing = snapshotIsPlaying
        val pid = snapshotParagraphId
        val sid = snapshotSentenceId
        val eng = snapshotEngine
        val loopActive = snapshotAbLoopActive
        val loopStart = snapshotAbLoopStartSec
        val loopEnd = snapshotAbLoopEndSec
        for (listener in listeners) {
            listener.onPlaybackProgress(
                articleId = snapshotArticleId,
                positionSec = pos,
                isPlaying = playing,
                paragraphId = pid,
                sentenceId = sid,
                engine = eng,
                abLoopActive = loopActive,
                abLoopStartSec = loopStart,
                abLoopEndSec = loopEnd,
            )
        }
    }

    private fun emitPlaybackComplete(articleId: String) {
        if (articleId.isBlank()) return
        for (listener in listeners) {
            listener.onPlaybackComplete(articleId)
        }
    }

    private fun emitTtsStatus(available: Boolean, reason: String, lang: String) {
        for (listener in listeners) {
            listener.onTtsStatus(available, reason, lang)
        }
    }

    private fun handleCommuteFlagCapture() {
        runOnMain {
            triggerShortTactileFeedback()
            val pos = currentPositionSec()
            val (resolvedPid, resolvedSid) = resolveActiveIdsForPosition(pos)
            if (playbackEngine == PlaybackEngine.EXOPLAYER || (playbackEngine == PlaybackEngine.SYNTHETIC && sentenceCues.isNotEmpty())) {
                currentParagraphId = resolvedPid
                currentSentenceId = resolvedSid
            }
            updateSnapshotOnMain()
            val nowMs = System.currentTimeMillis()
            for (listener in listeners) {
                listener.onDoubleTapFlag(
                    articleId = currentArticleId,
                    paragraphId = resolvedPid,
                    currentPositionSec = pos,
                    timestampMs = nowMs,
                    sentenceId = resolvedSid,
                )
            }
        }
    }

    private fun triggerShortTactileFeedback() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val manager = getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager
                manager?.defaultVibrator?.vibrate(
                    VibrationEffect.createOneShot(40L, VibrationEffect.DEFAULT_AMPLITUDE)
                )
            } else {
                @Suppress("DEPRECATION")
                val vibrator = getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    vibrator?.vibrate(
                        VibrationEffect.createOneShot(40L, VibrationEffect.DEFAULT_AMPLITUDE)
                    )
                } else {
                    @Suppress("DEPRECATION")
                    vibrator?.vibrate(40L)
                }
            }
        } catch (_: Throwable) {
            // Vibrator may be unavailable on some devices/emulators.
        }
    }

    private fun ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val manager = getSystemService(NotificationManager::class.java) ?: return
            if (manager.getNotificationChannel(CHANNEL_ID) == null) {
                val channel = NotificationChannel(
                    CHANNEL_ID,
                    "Commute Audio Playback",
                    NotificationManager.IMPORTANCE_LOW
                ).apply {
                    description = "Background Opus playback and lockscreen flagging"
                }
                manager.createNotificationChannel(channel)
            }
        }
    }

    private fun promoteFallbackForegroundIfIdle() {
        val exoPlayer = player
        if (playbackEngine == PlaybackEngine.EXOPLAYER && exoPlayer != null && exoPlayer.mediaItemCount > 0) {
            return
        }
        val statusText = if (playbackEngine == PlaybackEngine.TTS) {
            "正在朗读"
        } else {
            "Commute audio ready"
        }
        val notification: Notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_commute_flag)
            .setContentTitle(currentTitle)
            .setContentText(statusText)
            .setOngoing(true)
            .setSilent(true)
            .build()
        try {
            val fgsType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
            } else {
                0
            }
            ServiceCompat.startForeground(this, FALLBACK_NOTIFICATION_ID, notification, fgsType)
        } catch (_: Throwable) {
            // Ignore if foreground start is not permitted at this lifecycle point.
        }
    }

    private fun cancelFallbackNotificationOnly() {
        try {
            val manager = getSystemService(NotificationManager::class.java)
            manager?.cancel(FALLBACK_NOTIFICATION_ID)
        } catch (_: Throwable) {
            // Ignore
        }
    }

    private fun cancelFallbackForegroundNotification() {
        try {
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        } catch (_: Throwable) {
            // Ignore if not running in fallback foreground
        }
        cancelFallbackNotificationOnly()
    }

    private inner class CommuteMediaSessionCallback(
        private val flagCommand: SessionCommand,
        private val flagButton: CommandButton,
    ) : MediaSession.Callback {

        override fun onConnect(
            session: MediaSession,
            controller: MediaSession.ControllerInfo,
        ): MediaSession.ConnectionResult {
            val sessionCommands = MediaSession.ConnectionResult.DEFAULT_SESSION_COMMANDS
                .buildUpon()
                .add(flagCommand)
                .build()
            return MediaSession.ConnectionResult.AcceptedResultBuilder(session)
                .setAvailableSessionCommands(sessionCommands)
                .setMediaButtonPreferences(listOf(flagButton))
                .build()
        }

        override fun onCustomCommand(
            session: MediaSession,
            controller: MediaSession.ControllerInfo,
            customCommand: SessionCommand,
            args: Bundle,
        ): ListenableFuture<SessionResult> {
            if (customCommand.customAction == CUSTOM_ACTION_FLAG) {
                handleCommuteFlagCapture()
                return Futures.immediateFuture(SessionResult(SessionResult.RESULT_SUCCESS))
            }
            return super.onCustomCommand(session, controller, customCommand, args)
        }

        override fun onMediaButtonEvent(
            session: MediaSession,
            controllerInfo: MediaSession.ControllerInfo,
            intent: Intent,
        ): Boolean {
            val keyEvent = IntentCompat.getParcelableExtra(
                intent,
                Intent.EXTRA_KEY_EVENT,
                KeyEvent::class.java
            ) ?: return super.onMediaButtonEvent(session, controllerInfo, intent)

            val isToggleKey = when (keyEvent.keyCode) {
                KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE,
                KeyEvent.KEYCODE_HEADSETHOOK,
                KeyEvent.KEYCODE_MEDIA_PLAY,
                KeyEvent.KEYCODE_MEDIA_PAUSE -> true
                else -> false
            }

            if (!isToggleKey) {
                return super.onMediaButtonEvent(session, controllerInfo, intent)
            }

            if (keyEvent.action == KeyEvent.ACTION_UP) {
                return true
            }

            if (keyEvent.action == KeyEvent.ACTION_DOWN && keyEvent.repeatCount == 0) {
                val nowMs = SystemClock.elapsedRealtime()
                val delta = nowMs - lastMediaTapMs
                if (lastMediaTapMs > 0L && delta in 0L..DOUBLE_TAP_WINDOW_MS) {
                    pendingSingleTapRunnable?.let { mainHandler.removeCallbacks(it) }
                    pendingSingleTapRunnable = null
                    lastMediaTapMs = 0L
                    handleCommuteFlagCapture()
                    return true
                }

                lastMediaTapMs = nowMs
                val singleTapAction = Runnable {
                    lastMediaTapMs = 0L
                    when (playbackEngine) {
                        PlaybackEngine.EXOPLAYER -> {
                            val exoPlayer = player
                            if (exoPlayer != null) {
                                if (exoPlayer.isPlaying) {
                                    exoPlayer.pause()
                                } else {
                                    exoPlayer.play()
                                }
                            }
                        }
                        PlaybackEngine.TTS -> {
                            if (ttsPlaying) {
                                pausePlayback()
                            } else {
                                resumePlayback()
                            }
                        }
                        PlaybackEngine.SYNTHETIC -> {
                            syntheticPlaying = !syntheticPlaying
                            if (syntheticPlaying) {
                                scheduleProgressTicker()
                            } else {
                                stopProgressTicker()
                            }
                            emitProgress()
                        }
                        PlaybackEngine.IDLE -> {
                            if (ttsSegments.isNotEmpty()) {
                                resumePlayback()
                            }
                        }
                    }
                }
                pendingSingleTapRunnable?.let { mainHandler.removeCallbacks(it) }
                pendingSingleTapRunnable = singleTapAction
                mainHandler.postDelayed(singleTapAction, DOUBLE_TAP_WINDOW_MS)
                return true
            }

            return super.onMediaButtonEvent(session, controllerInfo, intent)
        }
    }

    companion object {
        const val CUSTOM_ACTION_FLAG = "com.polyglot.intel.ACTION_COMMUTE_FLAG"
        const val ACTION_PREPARE_FOREGROUND = "com.polyglot.intel.ACTION_PREPARE_FOREGROUND"
        private const val CHANNEL_ID = "commute_media_channel"
        private const val FALLBACK_NOTIFICATION_ID = 4201
        private const val DOUBLE_TAP_WINDOW_MS = 500L
        private const val PROGRESS_INTERVAL_MS = 250L
        private const val AB_LOOP_EPSILON_SEC = 0.05
        private const val AB_LOOP_GUARD_INTERVAL_MS = 50L
        private const val AB_LOOP_SEEK_DEBOUNCE_MS = 120L

        @Volatile
        private var instanceRef: WeakReference<CommuteMediaService>? = null

        private val listeners = CopyOnWriteArraySet<CommuteBridgeListener>()

        fun currentInstance(): CommuteMediaService? = instanceRef?.get()

        fun addBridgeListener(listener: CommuteBridgeListener) {
            listeners.add(listener)
        }

        fun removeBridgeListener(listener: CommuteBridgeListener) {
            listeners.remove(listener)
        }

        fun clampPlaybackRate(rate: Float): Float {
            return if (rate.isFinite()) min(2.0f, max(0.5f, rate)) else 1.0f
        }

        fun sanitizePathSegment(raw: String): String {
            return raw.replace(Regex("[^A-Za-z0-9._-]"), "_").trim('.')
        }

        fun resolveMediaUri(context: Context, articleId: String, filePath: String): Uri? {
            val safeArticleId = sanitizePathSegment(articleId)
            if (safeArticleId.isNotEmpty()) {
                val offlineOpus = File(context.filesDir, "magazine/$safeArticleId/narration.opus")
                if (offlineOpus.isFile && offlineOpus.length() > 0L) {
                    return Uri.fromFile(offlineOpus)
                }
            }

            val trimmed = filePath.trim()
            if (trimmed.isEmpty() || trimmed.startsWith("seed://")) {
                return null
            }

            if (
                trimmed.startsWith("http://") ||
                trimmed.startsWith("https://") ||
                trimmed.startsWith("file://") ||
                trimmed.startsWith("content://")
            ) {
                return Uri.parse(trimmed)
            }

            val baseDir = context.filesDir.canonicalFile
            val candidate = File(baseDir, trimmed).canonicalFile
            val insideFilesDir = candidate.path == baseDir.path ||
                candidate.path.startsWith(baseDir.path + File.separator)
            if (insideFilesDir && candidate.isFile && candidate.length() > 0L) {
                return Uri.fromFile(candidate)
            }
            return null
        }
    }
}
