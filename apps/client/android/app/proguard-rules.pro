# Polyglot Intel (语读) R8 / ProGuard keep rules

# Keep Capacitor framework, plugins, and bridge reflection targets
-keep class com.getcapacitor.** { *; }
-keep class com.capacitorjs.** { *; }
-keep class * extends com.getcapacitor.Plugin { *; }
-keepclassmembers class * extends com.getcapacitor.Plugin {
    @com.getcapacitor.PluginMethod <methods>;
    @com.getcapacitor.annotation.PermissionCallback <methods>;
    @com.getcapacitor.annotation.ActivityCallback <methods>;
}

# Keep app native activity, bridge plugin, and foreground media service
-keep class com.polyglot.intel.** { *; }

# Keep AndroidX Media3 / ExoPlayer classes instantiated via reflection or IPC
-keep class androidx.media3.** { *; }
-dontwarn androidx.media3.**

# Keep JavaScript interface methods for WebView bridge
-keepattributes *Annotation*,Signature,InnerClasses,EnclosingMethod
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
