package com.polyglot.intel

import android.Manifest
import android.content.ComponentName
import android.content.Intent
import android.media.MediaRecorder
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Base64
import androidx.annotation.OptIn
import androidx.core.content.ContextCompat
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.util.UnstableApi
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import com.google.common.util.concurrent.ListenableFuture
import java.io.File
import java.util.concurrent.Executor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.round

@OptIn(UnstableApi::class)
@CapacitorPlugin(
    name = "NativeAudioBridge",
    permissions = [
        Permission(
            strings = [Manifest.permission.RECORD_AUDIO],
            alias = "microphone"
        )
    ]
)
class NativeAudioBridgePlugin : Plugin(), CommuteBridgeListener {

    private val mainHandler = Handler(Looper.getMainLooper())
    private var controllerFuture: ListenableFuture<MediaController>? = null
    private var mediaController: MediaController? = null
    private val pendingActions = mutableListOf<(CommuteMediaService?, MediaController?) -> Unit>()

    private var mediaRecorder: MediaRecorder? = null
    private var activeMemoFile: File? = null
    private var activeMemoFlagId: String = ""
    private var activeMemoMaxSec: Int = 10
    private var memoStartedAtMs: Long = 0L
    private var memoAutoStopRunnable: Runnable? = null

    @Volatile
    private var lastArticleId: String = ""
    @Volatile
    private var lastParagraphId: String = "p1"
    @Volatile
    private var lastPositionSec: Double = 0.0
    @Volatile
    private var lastIsPlaying: Boolean = false

    override fun load() {
        super.load()
        CommuteMediaService.addBridgeListener(this)
    }

    override fun handleOnDestroy() {
        CommuteMediaService.removeBridgeListener(this)
        memoAutoStopRunnable?.let { mainHandler.removeCallbacks(it) }
        memoAutoStopRunnable = null
        releaseRecorderSafely()
        activeMemoFile?.let { file ->
            if (file.exists()) {
                try {
                    file.delete()
                } catch (_: Throwable) {
                    // Best-effort cleanup
                }
            }
        }
        activeMemoFile = null
        activeMemoFlagId = ""
        runOnMain {
            pendingActions.clear()
            controllerFuture?.let { MediaController.releaseFuture(it) }
            controllerFuture = null
            mediaController = null
        }
        super.handleOnDestroy()
    }

    private fun runOnMain(block: () -> Unit) {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            block()
        } else {
            mainHandler.post(block)
        }
    }

    private fun flushPendingActions() {
        val service = CommuteMediaService.currentInstance()
        val controller = mediaController
        val actions = pendingActions.toList()
        pendingActions.clear()
        for (action in actions) {
            action(service, controller)
        }
    }

    private fun ensureServiceAndController(onReady: (CommuteMediaService?, MediaController?) -> Unit) {
        runOnMain {
            val existingService = CommuteMediaService.currentInstance()
            val existingController = mediaController
            if ((existingService != null || existingController != null) && pendingActions.isEmpty()) {
                onReady(existingService, existingController)
                return@runOnMain
            }

            pendingActions.add(onReady)

            if (existingService != null || existingController != null) {
                flushPendingActions()
                return@runOnMain
            }

            if (controllerFuture == null) {
                val intent = Intent(context, CommuteMediaService::class.java).apply {
                    action = CommuteMediaService.ACTION_PREPARE_FOREGROUND
                }
                try {
                    ContextCompat.startForegroundService(context, intent)
                } catch (_: Throwable) {
                    context.startService(intent)
                }

                val token = SessionToken(context, ComponentName(context, CommuteMediaService::class.java))
                val future = MediaController.Builder(context, token)
                    .setApplicationLooper(Looper.getMainLooper())
                    .buildAsync()
                controllerFuture = future
                val mainExecutor: Executor = ContextCompat.getMainExecutor(context)
                future.addListener({
                    if (controllerFuture === future) {
                        mediaController = try {
                            future.get()
                        } catch (_: Throwable) {
                            null
                        }
                        if (mediaController == null) {
                            controllerFuture = null
                        }
                        flushPendingActions()
                    }
                }, mainExecutor)
            }
        }
    }

    @PluginMethod
    fun loadAndPlay(call: PluginCall) {
        val articleId = call.getString("articleId") ?: ""
        val paragraphId = call.getString("paragraphId") ?: "p1"
        val filePath = call.getString("filePath") ?: ""
        val startSec = call.getDouble("startSec") ?: 0.0
        val title = call.getString("title") ?: "Polyglot Intel"

        if (articleId.isBlank()) {
            call.reject("articleId is required")
            return
        }

        lastArticleId = articleId
        lastParagraphId = paragraphId
        lastPositionSec = max(0.0, startSec)
        lastIsPlaying = true

        ensureServiceAndController { service, controller ->
            if (service != null) {
                service.loadAndPlay(articleId, paragraphId, filePath, startSec, title)
            } else if (controller != null) {
                val resolvedUri = CommuteMediaService.resolveMediaUri(context, articleId, filePath)
                if (resolvedUri != null) {
                    val metadata = MediaMetadata.Builder()
                        .setTitle(title.ifBlank { "Polyglot Intel" })
                        .setArtist("Polyglot Intel")
                        .build()
                    val item = MediaItem.Builder()
                        .setUri(resolvedUri)
                        .setMediaId(articleId)
                        .setMediaMetadata(metadata)
                        .build()
                    controller.setMediaItem(item, (max(0.0, startSec) * 1000.0).toLong())
                    controller.prepare()
                    controller.play()
                }
            }
            call.resolve()
        }
    }

    @PluginMethod
    fun pause(call: PluginCall) {
        lastIsPlaying = false
        ensureServiceAndController { service, controller ->
            if (service != null) {
                service.pausePlayback()
            } else {
                controller?.pause()
            }
            call.resolve()
        }
    }

    @PluginMethod
    fun resume(call: PluginCall) {
        lastIsPlaying = true
        ensureServiceAndController { service, controller ->
            if (service != null) {
                service.resumePlayback()
            } else {
                controller?.play()
            }
            call.resolve()
        }
    }

    @PluginMethod
    fun seekTo(call: PluginCall) {
        val positionSec = max(0.0, call.getDouble("positionSec") ?: 0.0)
        lastPositionSec = positionSec
        ensureServiceAndController { service, controller ->
            if (service != null) {
                service.seekToSec(positionSec)
            } else {
                controller?.seekTo((positionSec * 1000.0).toLong())
            }
            call.resolve()
        }
    }

    @PluginMethod
    fun getPosition(call: PluginCall) {
        val snapshot = CommuteMediaService.currentInstance()?.getPlaybackSnapshot()
        val positionSec = snapshot?.positionSec ?: lastPositionSec
        val isPlaying = snapshot?.isPlaying ?: lastIsPlaying
        val result = JSObject()
            .put("positionSec", positionSec)
            .put("isPlaying", isPlaying)
        call.resolve(result)
    }

    @PluginMethod
    fun startVoiceMemo(call: PluginCall) {
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            requestPermissionForAlias("microphone", call, "handleMicPermission")
            return
        }
        beginVoiceMemoRecording(call)
    }

    @PermissionCallback
    private fun handleMicPermission(call: PluginCall) {
        if (getPermissionState("microphone") == PermissionState.GRANTED) {
            beginVoiceMemoRecording(call)
        } else {
            call.reject("Microphone permission is required for 10s voice memos.")
        }
    }

    private fun beginVoiceMemoRecording(call: PluginCall) {
        val rawFlagId = call.getString("flagId") ?: "memo-${System.currentTimeMillis()}"
        val safeFlagId = CommuteMediaService.sanitizePathSegment(rawFlagId)
            .ifEmpty { "memo-${System.currentTimeMillis()}" }
        val requestedMax = call.getInt("maxDurationSec") ?: 10
        val maxSec = min(10, max(1, requestedMax))

        releaseRecorderSafely()
        memoAutoStopRunnable?.let { mainHandler.removeCallbacks(it) }
        memoAutoStopRunnable = null

        val memosDir = File(context.filesDir, "memos")
        if (!memosDir.exists()) {
            memosDir.mkdirs()
        }

        val useOpus = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
        val extension = if (useOpus) "opus" else "m4a"
        val outFile = File(memosDir, "$safeFlagId.$extension")
        if (outFile.exists()) {
            outFile.delete()
        }

        try {
            val recorder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                MediaRecorder(context)
            } else {
                @Suppress("DEPRECATION")
                MediaRecorder()
            }

            recorder.setAudioSource(MediaRecorder.AudioSource.MIC)
            if (useOpus) {
                recorder.setOutputFormat(MediaRecorder.OutputFormat.OGG)
                recorder.setAudioEncoder(MediaRecorder.AudioEncoder.OPUS)
                recorder.setAudioEncodingBitRate(28000)
                recorder.setAudioSamplingRate(16000)
            } else {
                recorder.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
                recorder.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
                recorder.setAudioEncodingBitRate(32000)
                recorder.setAudioSamplingRate(16000)
            }
            recorder.setMaxDuration(maxSec * 1000)
            recorder.setOutputFile(outFile.absolutePath)
            recorder.prepare()
            recorder.start()

            mediaRecorder = recorder
            activeMemoFile = outFile
            activeMemoFlagId = safeFlagId
            activeMemoMaxSec = maxSec
            memoStartedAtMs = System.currentTimeMillis()

            val autoStop = Runnable {
                stopRecorderInternal()
            }
            memoAutoStopRunnable = autoStop
            mainHandler.postDelayed(autoStop, maxSec * 1000L)

            call.resolve(JSObject().put("started", true))
        } catch (err: Exception) {
            releaseRecorderSafely()
            call.reject("Failed to start voice memo recording: ${err.message}", err)
        }
    }

    @PluginMethod
    fun stopVoiceMemo(call: PluginCall) {
        memoAutoStopRunnable?.let { mainHandler.removeCallbacks(it) }
        memoAutoStopRunnable = null

        stopRecorderInternal()

        val outFile = activeMemoFile
        activeMemoFile = null
        val elapsedSec = if (memoStartedAtMs > 0L) {
            val rawSec = (System.currentTimeMillis() - memoStartedAtMs) / 1000.0
            val bounded = min(activeMemoMaxSec.toDouble(), max(0.5, rawSec))
            round(bounded * 100.0) / 100.0
        } else {
            1.0
        }
        memoStartedAtMs = 0L

        val relativePath = if (outFile != null) {
            "memos/${outFile.name}"
        } else {
            val fallbackId = activeMemoFlagId.ifEmpty { "memo-${System.currentTimeMillis()}" }
            "memos/$fallbackId.opus"
        }
        activeMemoFlagId = ""

        val base64Data = try {
            if (outFile != null && outFile.exists() && outFile.length() > 0L) {
                Base64.encodeToString(outFile.readBytes(), Base64.NO_WRAP)
            } else {
                ""
            }
        } finally {
            if (outFile != null && outFile.exists()) {
                try {
                    outFile.delete()
                } catch (_: Throwable) {
                    // Best-effort cleanup of temporary voice memo file
                }
            }
        }

        val result = JSObject()
            .put("filePath", relativePath)
            .put("base64Data", base64Data)
            .put("durationSec", elapsedSec)
        call.resolve(result)
    }

    private fun stopRecorderInternal() {
        val recorder = mediaRecorder ?: return
        mediaRecorder = null
        try {
            recorder.stop()
        } catch (_: Throwable) {
            // Stop can throw if called immediately after start or after maxDuration auto-stop.
        }
        try {
            recorder.reset()
        } catch (_: Throwable) {
            // Ignore
        }
        try {
            recorder.release()
        } catch (_: Throwable) {
            // Ignore
        }
    }

    private fun releaseRecorderSafely() {
        val recorder = mediaRecorder ?: return
        mediaRecorder = null
        try {
            recorder.reset()
        } catch (_: Throwable) {
            // Ignore
        }
        try {
            recorder.release()
        } catch (_: Throwable) {
            // Ignore
        }
    }

    override fun onDoubleTapFlag(
        articleId: String,
        paragraphId: String,
        currentPositionSec: Double,
        timestampMs: Long,
    ) {
        val payload = JSObject()
            .put("articleId", articleId)
            .put("paragraphId", paragraphId)
            .put("currentPositionSec", currentPositionSec)
            .put("timestampMs", timestampMs)
        notifyListeners("onDoubleTapFlag", payload)
    }

    override fun onPlaybackProgress(
        articleId: String,
        positionSec: Double,
        isPlaying: Boolean,
    ) {
        lastArticleId = articleId
        lastPositionSec = positionSec
        lastIsPlaying = isPlaying
        val payload = JSObject()
            .put("articleId", articleId)
            .put("positionSec", positionSec)
            .put("isPlaying", isPlaying)
        notifyListeners("onPlaybackProgress", payload)
    }
}
