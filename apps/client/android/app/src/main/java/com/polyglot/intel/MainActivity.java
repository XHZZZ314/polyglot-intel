package com.polyglot.intel;

import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.Window;
import android.webkit.WebSettings;
import android.webkit.WebView;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private static final String PREFS_NAME = "yudu_app_meta";
    private static final String KEY_APP_VERSION_CODE = "last_version_code";
    private static final int WARM_PAPER_BG = Color.parseColor("#FAF8F5");

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(NativeAudioBridgePlugin.class);
        super.onCreate(savedInstanceState);

        configureSystemBarsAndInsets();
        configureWebViewCachePolicy();
    }

    private void configureWebViewCachePolicy() {
        if (getBridge() == null || getBridge().getWebView() == null) {
            return;
        }

        WebView webView = getBridge().getWebView();
        webView.getSettings().setCacheMode(WebSettings.LOAD_NO_CACHE);
        webView.setBackgroundColor(WARM_PAPER_BG);

        long currentVersion = getCurrentVersionCode();
        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        long storedVersion = prefs.getLong(KEY_APP_VERSION_CODE, -1L);
        if (currentVersion > 0L && storedVersion != currentVersion) {
            // Clear HTTP/resource cache on binary upgrade while preserving localStorage/WebStorage.
            webView.clearCache(true);
            prefs.edit().putLong(KEY_APP_VERSION_CODE, currentVersion).apply();
            getBridge().reload();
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

    private void configureSystemBarsAndInsets() {
        Window window = getWindow();
        if (window != null) {
            WindowCompat.setDecorFitsSystemWindows(window, false);
            View decorView = window.getDecorView();
            decorView.setBackgroundColor(WARM_PAPER_BG);

            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.VANILLA_ICE_CREAM) {
                applyLegacySystemBarColors(window);
            }

            WindowInsetsControllerCompat controller =
                WindowCompat.getInsetsController(window, decorView);
            if (controller != null) {
                controller.setAppearanceLightStatusBars(true);
                controller.setAppearanceLightNavigationBars(true);
            }
        }

        View contentView = findViewById(android.R.id.content);
        if (contentView != null) {
            contentView.setBackgroundColor(WARM_PAPER_BG);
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

    @SuppressWarnings("deprecation")
    private void applyLegacySystemBarColors(Window window) {
        window.setStatusBarColor(WARM_PAPER_BG);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            window.setNavigationBarColor(WARM_PAPER_BG);
        }
    }
}
