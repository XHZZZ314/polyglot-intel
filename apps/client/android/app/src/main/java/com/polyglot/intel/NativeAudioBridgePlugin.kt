package com.polyglot.intel

import android.Manifest
import android.content.ComponentName
import android.content.Intent
import android.media.MediaRecorder
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.content.pm.PackageManager
import androidx.annotation.OptIn
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.util.UnstableApi
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import com.getcapacitor.JSArray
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
    private var activeMemoMimeType: String = "audio/ogg"
    private var activeMemoMaxSec: Int = 10
    private var memoStartedAtMs: Long = 0L
    private var notificationPermissionRequested: Boolean = false
    private var memoAutoStopRunnable: Runnable? = null

    @Volatile
    private var lastArticleId: String = ""
    @Volatile
    private var lastParagraphId: String = ""
    @Volatile
    private var lastSentenceId: String = ""
    @Volatile
    private var lastPositionSec: Double = 0.0
    @Volatile
    private var lastIsPlaying: Boolean = false
    @Volatile
    private var lastPlaybackRate: Float = 1.0f
    @Volatile
    private var lastAbLoopActive: Boolean = false
    @Volatile
    private var lastAbLoopStartSec: Double? = null
    @Volatile
    private var lastAbLoopEndSec: Double? = null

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
        activeMemoMimeType = "audio/ogg"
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

    private fun parseTtsSegments(rawArray: JSArray?, defaultLang: String): List<TtsSegmentItem> {
        if (rawArray == null) return emptyList()
        val out = mutableListOf<TtsSegmentItem>()
        for (idx in 0 until rawArray.length()) {
            val item = rawArray.optJSONObject(idx) ?: continue
            val text = item.optString("text", "").trim()
            if (text.isEmpty()) continue
            val paragraphId = item.optString("paragraphId", "p1").ifBlank { "p1" }
            val sentenceId = item.optString("sentenceId", "")
            val lang = item.optString("lang", defaultLang).ifBlank { defaultLang }
            val startSec = item.optDouble("startSec", 0.0).let { if (it.isFinite()) max(0.0, it) else 0.0 }
            val rawEndSec = item.optDouble("endSec", startSec + 5.0)
            val endSec = if (rawEndSec.isFinite() && rawEndSec > startSec) rawEndSec else startSec + 5.0
            out.add(
                TtsSegmentItem(
                    paragraphId = paragraphId,
                    sentenceId = sentenceId,
                    text = text,
                    lang = lang,
                    startSec = startSec,
                    endSec = endSec,
                )
            )
        }
        return out
    }

    private fun parseSentenceCues(rawArray: JSArray?): List<SentenceCueItem> {
        if (rawArray == null) return emptyList()
        val out = mutableListOf<SentenceCueItem>()
        for (idx in 0 until rawArray.length()) {
            val item = rawArray.optJSONObject(idx) ?: continue
            val sid = item.optString("sid", "").ifBlank { item.optString("sentenceId", "") }.trim()
            val pid = item.optString("pid", "").ifBlank { item.optString("paragraphId", "") }.trim()
            if (sid.isEmpty() && pid.isEmpty()) continue
            val rawStart = item.optDouble("startSec", Double.NaN)
            val rawEnd = item.optDouble("endSec", Double.NaN)
            if (!rawStart.isFinite()) continue
            val startSec = max(0.0, rawStart)
            val endSec = if (rawEnd.isFinite() && rawEnd > startSec) rawEnd else startSec + 0.5
            out.add(
                SentenceCueItem(
                    sid = sid,
                    pid = pid,
                    startSec = startSec,
                    endSec = endSec,
                )
            )
        }
        return out.sortedBy { it.startSec }
    }

    @PluginMethod
    fun loadAndPlay(call: PluginCall) {
        val articleId = call.getString("articleId") ?: ""
        val paragraphId = call.getString("paragraphId") ?: "p1"
        val filePath = call.getString("filePath") ?: ""
        val startSec = call.getDouble("startSec") ?: 0.0
        val title = call.getString("title") ?: "Polyglot Intel"
        val lang = call.getString("lang") ?: "en"
        val rate = CommuteMediaService.clampPlaybackRate((call.getDouble("playbackRate") ?: lastPlaybackRate.toDouble()).toFloat())
        val ttsSegments = parseTtsSegments(call.getArray("ttsSegments"), lang)
        val sentenceCues = parseSentenceCues(call.getArray("sentenceCues"))

        if (articleId.isBlank()) {
            call.reject("articleId is required")
            return
        }

        if (lastArticleId.isNotBlank() && lastArticleId != articleId) {
            lastAbLoopActive = false
            lastAbLoopStartSec = null
            lastAbLoopEndSec = null
        }

        lastArticleId = articleId
        lastParagraphId = if (sentenceCues.isEmpty()) "" else paragraphId
        lastSentenceId = ""
        lastPositionSec = max(0.0, startSec)
        lastIsPlaying = true
        lastPlaybackRate = rate

        requestPostNotificationsIfNeeded()

        ensureServiceAndController { service, controller ->
            if (service != null) {
                service.loadAndPlay(
                    articleId = articleId,
                    paragraphId = paragraphId,
                    filePath = filePath,
                    startSec = startSec,
                    title = title,
                    lang = lang,
                    playbackRate = rate,
                    segments = ttsSegments,
                    cues = sentenceCues,
                )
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
                    controller.setPlaybackSpeed(rate)
                    controller.prepare()
                    controller.play()
                }
            }
            call.resolve()
        }
    }

    @PluginMethod
    fun stop(call: PluginCall) {
        lastIsPlaying = false
        lastAbLoopActive = false
        lastAbLoopStartSec = null
        lastAbLoopEndSec = null
        lastParagraphId = ""
        lastSentenceId = ""
        CommuteMediaService.currentInstance()?.stopPlayback()
        call.resolve()
    }

    @PluginMethod
    fun setAbLoop(call: PluginCall) {
        val rawStart = call.getDouble("startSec")
        val rawEnd = call.getDouble("endSec")
        if (rawStart == null || rawEnd == null || !rawStart.isFinite() || !rawEnd.isFinite()) {
            call.reject("startSec and endSec must be finite numbers")
            return
        }
        val startSec = max(0.0, rawStart)
        if (rawEnd <= startSec + 0.05) {
            call.reject("endSec must be greater than startSec by more than 0.05s")
            return
        }
        lastAbLoopActive = true
        lastAbLoopStartSec = startSec
        lastAbLoopEndSec = rawEnd
        ensureServiceAndController { service, _ ->
            service?.setAbLoop(startSec, rawEnd)
            call.resolve()
        }
    }

    @PluginMethod
    fun clearAbLoop(call: PluginCall) {
        lastAbLoopActive = false
        lastAbLoopStartSec = null
        lastAbLoopEndSec = null
        CommuteMediaService.currentInstance()?.clearAbLoop()
        call.resolve()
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
    fun setPlaybackRate(call: PluginCall) {
        val rate = CommuteMediaService.clampPlaybackRate((call.getDouble("rate") ?: 1.0).toFloat())
        lastPlaybackRate = rate
        ensureServiceAndController { service, controller ->
            if (service != null) {
                service.setPlaybackRate(rate)
            } else {
                controller?.setPlaybackSpeed(rate)
            }
            call.resolve()
        }
    }

    @PluginMethod
    fun speakText(call: PluginCall) {
        val text = call.getString("text")?.trim() ?: ""
        val lang = call.getString("lang") ?: "en"
        val rate = CommuteMediaService.clampPlaybackRate(
            (call.getDouble("rate") ?: lastPlaybackRate.toDouble()).toFloat()
        )
        if (text.isEmpty()) {
            call.resolve(JSObject().put("spoken", false).put("reason", "empty"))
            return
        }

        ensureServiceAndController { service, _ ->
            if (service != null) {
                service.speakOneShot(text, lang, rate) { spoken, reason ->
                    val payload = JSObject().put("spoken", spoken)
                    if (!reason.isNullOrBlank()) {
                        payload.put("reason", reason)
                    }
                    call.resolve(payload)
                }
            } else {
                call.resolve(JSObject().put("spoken", false).put("reason", "service_unavailable"))
            }
        }
    }

    private fun requestPostNotificationsIfNeeded() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
        if (notificationPermissionRequested) return
        val act = activity ?: return
        val granted = ContextCompat.checkSelfPermission(
            act,
            Manifest.permission.POST_NOTIFICATIONS
        ) == PackageManager.PERMISSION_GRANTED
        if (granted) return
        notificationPermissionRequested = true
        runOnMain {
            try {
                ActivityCompat.requestPermissions(
                    act,
                    arrayOf(Manifest.permission.POST_NOTIFICATIONS),
                    4209
                )
            } catch (_: Throwable) {
                // Non-fatal: audio playback still proceeds even if permission dialog cannot show
            }
        }
    }

    @PluginMethod
    fun setSystemBarTheme(call: PluginCall) {
        val theme = call.getString("theme") ?: "paper"
        val mainActivity = activity as? MainActivity
        mainActivity?.applySystemBarTheme(theme)
        call.resolve()
    }

    @PluginMethod
    fun moveTaskToBack(call: PluginCall) {
        runOnMain {
            activity?.moveTaskToBack(true)
        }
        call.resolve()
    }

    @PluginMethod
    fun stopSpeech(call: PluginCall) {
        CommuteMediaService.currentInstance()?.stopOneShotSpeech()
        call.resolve()
    }

    @PluginMethod
    fun getPosition(call: PluginCall) {
        val snapshot = CommuteMediaService.currentInstance()?.getPlaybackSnapshot()
        val positionSec = snapshot?.positionSec ?: lastPositionSec
        val isPlaying = snapshot?.isPlaying ?: lastIsPlaying
        val paragraphId = snapshot?.paragraphId ?: lastParagraphId
        val sentenceId = snapshot?.sentenceId ?: lastSentenceId
        val abLoopActive = snapshot?.abLoopActive ?: lastAbLoopActive
        val abLoopStartSec = snapshot?.abLoopStartSec ?: lastAbLoopStartSec
        val abLoopEndSec = snapshot?.abLoopEndSec ?: lastAbLoopEndSec
        val result = JSObject()
            .put("positionSec", positionSec)
            .put("isPlaying", isPlaying)
            .put("paragraphId", paragraphId)
            .put("sentenceId", sentenceId)
            .put("abLoopActive", abLoopActive)
        if (abLoopActive && abLoopStartSec != null && abLoopEndSec != null) {
            result.put("abLoopStartSec", abLoopStartSec)
            result.put("abLoopEndSec", abLoopEndSec)
        }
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
            call.resolve(
                JSObject()
                    .put("started", false)
                    .put("error", "需要麦克风权限才能录制语音笔记。")
            )
        }
    }

    private fun createAndStartRecorder(
        outFile: File,
        useOpus: Boolean,
        maxSec: Int,
        sampleRateHz: Int,
    ): MediaRecorder {
        if (outFile.exists()) {
            outFile.delete()
        }
        val recorder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            MediaRecorder(context)
        } else {
            @Suppress("DEPRECATION")
            MediaRecorder()
        }
        try {
            recorder.setAudioSource(MediaRecorder.AudioSource.MIC)
            if (useOpus && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                recorder.setOutputFormat(MediaRecorder.OutputFormat.OGG)
                recorder.setAudioEncoder(MediaRecorder.AudioEncoder.OPUS)
                recorder.setAudioEncodingBitRate(28000)
                recorder.setAudioSamplingRate(sampleRateHz)
            } else {
                recorder.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
                recorder.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
                recorder.setAudioEncodingBitRate(32000)
                recorder.setAudioSamplingRate(sampleRateHz)
            }
            recorder.setMaxDuration(maxSec * 1000)
            recorder.setOutputFile(outFile.absolutePath)
            recorder.prepare()
            recorder.start()
            return recorder
        } catch (err: Exception) {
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
            if (outFile.exists()) {
                try {
                    outFile.delete()
                } catch (_: Throwable) {
                    // Ignore
                }
            }
            throw err
        }
    }

    private fun beginVoiceMemoRecording(call: PluginCall) {
        val rawFlagId = call.getString("flagId") ?: "memo-${System.currentTimeMillis()}"
        val safeFlagId = CommuteMediaService.sanitizePathSegment(rawFlagId)
            .ifEmpty { "memo-${System.currentTimeMillis()}" }
        val requestedMax = call.getInt("maxDurationSec") ?: 10
        val maxSec = min(10, max(1, requestedMax))

        // Pause active narration or TTS so microphone captures clean user voice
        CommuteMediaService.currentInstance()?.let { service ->
            service.pausePlayback()
            service.stopOneShotSpeech()
        }

        releaseRecorderSafely()
        memoAutoStopRunnable?.let { mainHandler.removeCallbacks(it) }
        memoAutoStopRunnable = null

        val memosDir = File(context.filesDir, "memos")
        if (!memosDir.exists()) {
            memosDir.mkdirs()
        }

        val preferOpus = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
        var startedRecorder: MediaRecorder? = null
        var startedFile: File? = null
        var startedMimeType = "audio/mp4"
        var lastError: Exception? = null

        if (preferOpus) {
            // Try OGG/OPUS at native 48kHz first (best OEM compatibility), then 16kHz, then AAC fallback
            val opusFile = File(memosDir, "$safeFlagId.opus")
            for (rateHz in intArrayOf(48000, 16000)) {
                try {
                    startedRecorder = createAndStartRecorder(opusFile, true, maxSec, rateHz)
                    startedFile = opusFile
                    startedMimeType = "audio/ogg"
                    break
                } catch (err: Exception) {
                    lastError = err
                }
            }
        }

        if (startedRecorder == null) {
            val m4aFile = File(memosDir, "$safeFlagId.m4a")
            try {
                startedRecorder = createAndStartRecorder(m4aFile, false, maxSec, 16000)
                startedFile = m4aFile
                startedMimeType = "audio/mp4"
            } catch (err: Exception) {
                lastError = err
            }
        }

        if (startedRecorder == null || startedFile == null) {
            releaseRecorderSafely()
            call.resolve(
                JSObject()
                    .put("started", false)
                    .put("error", "无法启动录音：${lastError?.message ?: "麦克风不可用"}")
            )
            return
        }

        mediaRecorder = startedRecorder
        activeMemoFile = startedFile
        activeMemoFlagId = safeFlagId
        activeMemoMimeType = startedMimeType
        activeMemoMaxSec = maxSec
        memoStartedAtMs = System.currentTimeMillis()

        val autoStop = Runnable {
            stopRecorderInternal()
        }
        memoAutoStopRunnable = autoStop
        mainHandler.postDelayed(autoStop, maxSec * 1000L)

        call.resolve(JSObject().put("started", true))
    }

    @PluginMethod
    fun stopVoiceMemo(call: PluginCall) {
        memoAutoStopRunnable?.let { mainHandler.removeCallbacks(it) }
        memoAutoStopRunnable = null

        val rawElapsedMs = if (memoStartedAtMs > 0L) {
            System.currentTimeMillis() - memoStartedAtMs
        } else {
            1000L
        }

        stopRecorderInternal()

        val outFile = activeMemoFile
        activeMemoFile = null
        val mimeType = activeMemoMimeType
        val elapsedSec = if (memoStartedAtMs > 0L) {
            val rawSec = rawElapsedMs / 1000.0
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
            .put("mimeType", mimeType)
        call.resolve(result)
    }

    private fun stopRecorderInternal() {
        val recorder = mediaRecorder ?: return
        mediaRecorder = null
        try {
            recorder.stop()
        } catch (_: Throwable) {
            // Stop can throw if called immediately after start (<350ms) or after maxDuration auto-stop.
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
        sentenceId: String,
    ) {
        val payload = JSObject()
            .put("articleId", articleId)
            .put("paragraphId", paragraphId)
            .put("sentenceId", sentenceId)
            .put("currentPositionSec", currentPositionSec)
            .put("timestampMs", timestampMs)
        notifyListeners("onDoubleTapFlag", payload)
    }

    override fun onPlaybackProgress(
        articleId: String,
        positionSec: Double,
        isPlaying: Boolean,
        paragraphId: String,
        sentenceId: String,
        engine: String,
        abLoopActive: Boolean,
        abLoopStartSec: Double?,
        abLoopEndSec: Double?,
    ) {
        lastArticleId = articleId
        lastParagraphId = paragraphId
        lastSentenceId = sentenceId
        lastPositionSec = positionSec
        lastIsPlaying = isPlaying
        lastAbLoopActive = abLoopActive
        lastAbLoopStartSec = abLoopStartSec
        lastAbLoopEndSec = abLoopEndSec
        val payload = JSObject()
            .put("articleId", articleId)
            .put("positionSec", positionSec)
            .put("isPlaying", isPlaying)
            .put("engine", engine)
            .put("paragraphId", paragraphId)
            .put("sentenceId", sentenceId)
            .put("abLoopActive", abLoopActive)
        if (abLoopActive && abLoopStartSec != null && abLoopEndSec != null) {
            payload.put("abLoopStartSec", abLoopStartSec)
            payload.put("abLoopEndSec", abLoopEndSec)
        }
        notifyListeners("onPlaybackProgress", payload)
    }

    override fun onPlaybackComplete(articleId: String) {
        val payload = JSObject().put("articleId", articleId)
        notifyListeners("onPlaybackComplete", payload)
    }

    override fun onTtsStatus(available: Boolean, reason: String, lang: String) {
        val payload = JSObject()
            .put("available", available)
            .put("reason", reason)
            .put("lang", lang)
        notifyListeners("onTtsStatus", payload)
    }
}
