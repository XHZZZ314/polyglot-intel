package com.polyglot.intel;

import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.Window;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private static final String PREFS_NAME = "yudu_app_meta";
    private static final String KEY_APP_VERSION_CODE = "last_version_code";
    private static final String KEY_THEME = "last_theme";
    private static final int WARM_PAPER_BG = Color.parseColor("#FAF8F5");
    private static final int PURE_INK_BG = Color.parseColor("#FFFFFF");
    private static final int NIGHT_BG = Color.parseColor("#121316");

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(NativeAudioBridgePlugin.class);
        super.onCreate(savedInstanceState);
        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        String savedTheme = prefs.getString(KEY_THEME, "paper");
        configureSystemBarsAndInsets(savedTheme);
        configureWebViewCachePolicy(prefs);
        registerBackNavigationHandler();
    }

    public void applySystemBarTheme(String themeName) {
        final String normalized =
            "night".equals(themeName) ? "night" : ("ink".equals(themeName) ? "ink" : "paper");
        getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
            .edit()
            .putString(KEY_THEME, normalized)
            .apply();
        runOnUiThread(() -> updateSystemBarColors(normalized));
    }

    private void registerBackNavigationHandler() {
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (getBridge() != null && getBridge().getWebView() != null) {
                    getBridge().getWebView().evaluateJavascript(
                        "window.dispatchEvent(new CustomEvent('yudu:android-back', { cancelable: true }));",
                        null
                    );
                } else {
                    moveTaskToBack(true);
                }
            }
        });
    }

    private void configureWebViewCachePolicy(SharedPreferences prefs) {
        if (getBridge() == null || getBridge().getWebView() == null) {
            return;
        }
        WebView webView = getBridge().getWebView();
        long currentVersion = getCurrentVersionCode();
        long storedVersion = prefs.getLong(KEY_APP_VERSION_CODE, -1L);
        if (currentVersion > 0L && storedVersion != currentVersion) {
            // Clear stale HTTP/resource cache once on binary upgrade while preserving localStorage/IndexedDB.
            webView.clearCache(true);
            prefs.edit().putLong(KEY_APP_VERSION_CODE, currentVersion).apply();
        }
    }

    @SuppressWarnings("deprecation")
    private long getCurrentVersionCode() {
        try {
            PackageInfo packageInfo = getPackageManager().getPackageInfo(getPackageName(), 0);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                return packageInfo.getLongVersionCode();
            }
            return packageInfo.versionCode;
        } catch (Exception ignored) {
            return -1L;
        }
    }

    private void configureSystemBarsAndInsets(String initialTheme) {
        Window window = getWindow();
        if (window != null) {
            WindowCompat.setDecorFitsSystemWindows(window, false);
        }
        updateSystemBarColors(initialTheme);

        View contentView = findViewById(android.R.id.content);
        if (contentView != null) {
            ViewCompat.setOnApplyWindowInsetsListener(contentView, (view, windowInsets) -> {
                Insets insets = windowInsets.getInsets(
                    WindowInsetsCompat.Type.systemBars()
                        | WindowInsetsCompat.Type.displayCutout()
                        | WindowInsetsCompat.Type.ime()
                );
                view.setPadding(insets.left, insets.top, insets.right, insets.bottom);
                return WindowInsetsCompat.CONSUMED;
            });
            ViewCompat.requestApplyInsets(contentView);
        }
    }

    private void updateSystemBarColors(String themeName) {
        boolean isNight = "night".equals(themeName);
        int bgColor = isNight ? NIGHT_BG : ("ink".equals(themeName) ? PURE_INK_BG : WARM_PAPER_BG);

        Window window = getWindow();
        if (window != null) {
            View decorView = window.getDecorView();
            decorView.setBackgroundColor(bgColor);
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.VANILLA_ICE_CREAM) {
                applyLegacySystemBarColors(window, bgColor);
            }
            WindowInsetsControllerCompat controller =
                WindowCompat.getInsetsController(window, decorView);
            if (controller != null) {
                controller.setAppearanceLightStatusBars(!isNight);
                controller.setAppearanceLightNavigationBars(!isNight);
            }
        }
        View contentView = findViewById(android.R.id.content);
        if (contentView != null) {
            contentView.setBackgroundColor(bgColor);
        }
        if (getBridge() != null && getBridge().getWebView() != null) {
            getBridge().getWebView().setBackgroundColor(bgColor);
        }
    }

    @SuppressWarnings("deprecation")
    private void applyLegacySystemBarColors(Window window, int bgColor) {
        window.setStatusBarColor(bgColor);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            window.setNavigationBarColor(bgColor);
        }
    }
}
