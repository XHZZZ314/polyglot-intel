package com.polyglot.intel

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.view.KeyEvent
import androidx.annotation.OptIn
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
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
import java.util.concurrent.CopyOnWriteArraySet
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.math.max
import kotlin.math.round

data class PlaybackSnapshot(
    val articleId: String,
    val paragraphId: String,
    val positionSec: Double,
    val isPlaying: Boolean,
)

interface CommuteBridgeListener {
    fun onDoubleTapFlag(
        articleId: String,
        paragraphId: String,
        currentPositionSec: Double,
        timestampMs: Long,
    )

    fun onPlaybackProgress(
        articleId: String,
        positionSec: Double,
        isPlaying: Boolean,
    )
}

@OptIn(UnstableApi::class)
class CommuteMediaService : MediaSessionService() {

    private var player: ExoPlayer? = null
    private var mediaSession: MediaSession? = null

    private val mainHandler = Handler(Looper.getMainLooper())
    private var lastMediaTapMs: Long = 0L
    private var pendingSingleTapRunnable: Runnable? = null

    private var currentArticleId: String = ""
    private var currentParagraphId: String = "p1"
    private var currentTitle: String = "Polyglot Intel"
    private var syntheticMode: Boolean = false
    private var syntheticPlaying: Boolean = false
    private var syntheticPositionSec: Double = 0.0

    @Volatile
    private var snapshotArticleId: String = ""
    @Volatile
    private var snapshotParagraphId: String = "p1"
    @Volatile
    private var snapshotPositionSec: Double = 0.0
    @Volatile
    private var snapshotIsPlaying: Boolean = false

    private val progressTicker = object : Runnable {
        override fun run() {
            val active = isCurrentlyPlaying()
            if (syntheticMode && syntheticPlaying) {
                syntheticPositionSec += 0.25
            }
            updateSnapshotOnMain()
            emitProgress()
            if (active) {
                mainHandler.postDelayed(this, PROGRESS_INTERVAL_MS)
            }
        }
    }

    override fun onCreate() {
        super.onCreate()
        instanceRef = WeakReference(this)
        ensureNotificationChannel()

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
                if (isPlaying && !syntheticMode) {
                    cancelFallbackNotificationOnly()
                }
                if (isPlaying) {
                    scheduleProgressTicker()
                }
                updateSnapshotOnMain()
                emitProgress()
            }

            override fun onPlaybackStateChanged(playbackState: Int) {
                if (playbackState == Player.STATE_ENDED) {
                    stopProgressTicker()
                }
                updateSnapshotOnMain()
                emitProgress()
            }

            override fun onPositionDiscontinuity(
                oldPosition: Player.PositionInfo,
                newPosition: Player.PositionInfo,
                reason: Int,
            ) {
                updateSnapshotOnMain()
            }

            override fun onPlayerError(error: PlaybackException) {
                stopProgressTicker()
                syntheticMode = false
                syntheticPlaying = false
                snapshotIsPlaying = false
                cancelFallbackForegroundNotification()
                updateSnapshotOnMain()
                emitProgress()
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
        if (exoPlayer == null || (!exoPlayer.playWhenReady && !syntheticPlaying) || exoPlayer.mediaItemCount == 0) {
            stopSelf()
        }
    }

    override fun onDestroy() {
        stopProgressTicker()
        pendingSingleTapRunnable?.let { mainHandler.removeCallbacks(it) }
        pendingSingleTapRunnable = null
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

    fun loadAndPlay(
        articleId: String,
        paragraphId: String,
        filePath: String,
        startSec: Double,
        title: String,
    ) {
        runOnMain {
            val exoPlayer = player ?: return@runOnMain
            currentArticleId = articleId
            currentParagraphId = paragraphId.ifBlank { "p1" }
            currentTitle = title.ifBlank { "Polyglot Intel" }
            val clampedStartSec = max(0.0, startSec)

            val resolvedUri = resolveMediaUri(applicationContext, articleId, filePath)
            if (resolvedUri == null) {
                syntheticMode = true
                syntheticPositionSec = clampedStartSec
                syntheticPlaying = true
                exoPlayer.stop()
                exoPlayer.clearMediaItems()
                promoteFallbackForegroundIfIdle()
                updateSnapshotOnMain()
                emitProgress()
                scheduleProgressTicker()
                return@runOnMain
            }

            syntheticMode = false
            syntheticPlaying = false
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
            exoPlayer.prepare()
            exoPlayer.playWhenReady = true
            exoPlayer.play()
            cancelFallbackNotificationOnly()
            mainHandler.post { cancelFallbackNotificationOnly() }
            updateSnapshotOnMain()
            emitProgress()
            scheduleProgressTicker()
        }
    }

    fun pausePlayback() {
        runOnMain {
            if (syntheticMode) {
                syntheticPlaying = false
            } else {
                player?.pause()
            }
            stopProgressTicker()
            updateSnapshotOnMain()
            emitProgress()
        }
    }

    fun resumePlayback() {
        runOnMain {
            if (syntheticMode) {
                syntheticPlaying = true
                scheduleProgressTicker()
            } else {
                player?.play()
            }
            updateSnapshotOnMain()
            emitProgress()
        }
    }

    fun seekToSec(positionSec: Double) {
        runOnMain {
            val clamped = max(0.0, positionSec)
            if (syntheticMode) {
                syntheticPositionSec = clamped
            } else {
                player?.seekTo((clamped * 1000.0).toLong())
            }
            updateSnapshotOnMain()
            emitProgress()
        }
    }

    fun getPlaybackSnapshot(): PlaybackSnapshot {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            updateSnapshotOnMain()
            return PlaybackSnapshot(
                articleId = snapshotArticleId,
                paragraphId = snapshotParagraphId,
                positionSec = snapshotPositionSec,
                isPlaying = snapshotIsPlaying,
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
            positionSec = snapshotPositionSec,
            isPlaying = snapshotIsPlaying,
        )
    }

    private fun updateSnapshotOnMain() {
        if (Looper.myLooper() != Looper.getMainLooper()) {
            return
        }
        snapshotArticleId = currentArticleId
        snapshotParagraphId = currentParagraphId
        snapshotPositionSec = currentPositionSec()
        snapshotIsPlaying = isCurrentlyPlaying()
    }

    private fun isCurrentlyPlaying(): Boolean {
        return if (syntheticMode) {
            syntheticPlaying
        } else {
            player?.isPlaying == true
        }
    }

    private fun currentPositionSec(): Double {
        val raw = if (syntheticMode) {
            syntheticPositionSec
        } else {
            val ms = player?.currentPosition ?: 0L
            ms / 1000.0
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

    private fun emitProgress() {
        updateSnapshotOnMain()
        val pos = snapshotPositionSec
        val playing = snapshotIsPlaying
        for (listener in listeners) {
            listener.onPlaybackProgress(snapshotArticleId, pos, playing)
        }
    }

    private fun handleCommuteFlagCapture() {
        triggerShortTactileFeedback()
        val pos = currentPositionSec()
        val nowMs = System.currentTimeMillis()
        for (listener in listeners) {
            listener.onDoubleTapFlag(
                articleId = currentArticleId,
                paragraphId = currentParagraphId,
                currentPositionSec = pos,
                timestampMs = nowMs,
            )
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
        if (exoPlayer != null && exoPlayer.mediaItemCount > 0) {
            return
        }
        val notification: Notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_commute_flag)
            .setContentTitle(currentTitle)
            .setContentText("Commute audio ready")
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
                    val exoPlayer = player
                    if (exoPlayer != null && !syntheticMode) {
                        if (exoPlayer.isPlaying) {
                            exoPlayer.pause()
                        } else {
                            exoPlayer.play()
                        }
                    } else if (syntheticMode) {
                        syntheticPlaying = !syntheticPlaying
                        if (syntheticPlaying) {
                            scheduleProgressTicker()
                        } else {
                            stopProgressTicker()
                        }
                        emitProgress()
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
