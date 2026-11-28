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
    private static final int WARM_PAPER_BG = Color.parseColor("#F7F4EE");
    private static final int PURE_INK_BG = Color.parseColor("#FFFFFF");
    private static final int NIGHT_BG = Color.parseColor("#121316");

    /**
     * Multi-level Android hardware / edge-swipe back dispatcher:
     * 1. LIFO overlay stack (`window.__yuduBackHandlers`) if registered by modals/bottom sheets.
     * 2. Cancelable pre-shell overlay event (`yudu:android-back-overlay`) so nested sheets beat App shell regardless of mount order.
     * 3. Topmost visible `role="dialog" aria-modal="true"` dismissal (explicit close trigger or single bubbling Escape keydown).
     * 4. Standard `yudu:android-back` event for App shell hierarchy (reader -> feed -> read tab -> double-back exit).
     * Returns true iff JS handled the back press.
     */
    private static final String BACK_DISPATCH_JS =
        "(function(){"
            + "try{"
            + "var stack=window.__yuduBackHandlers;"
            + "if(Array.isArray(stack)&&stack.length>0){"
            + "for(var i=stack.length-1;i>=0;i--){"
            + "if(typeof stack[i]==='function'&&stack[i]()===true){return true;}"
            + "}"
            + "}"
            + "var overlayEvt=new CustomEvent('yudu:android-back-overlay',{cancelable:true});"
            + "window.dispatchEvent(overlayEvt);"
            + "if(overlayEvt.defaultPrevented){return true;}"
            + "var dialogs=document.querySelectorAll('[role=\"dialog\"][aria-modal=\"true\"]');"
            + "if(dialogs&&dialogs.length>0){"
            + "var topDialog=null;"
            + "for(var j=dialogs.length-1;j>=0;j--){"
            + "var el=dialogs[j];"
            + "var st=window.getComputedStyle?window.getComputedStyle(el):null;"
            + "if(!st||(st.display!=='none'&&st.visibility!=='hidden')){topDialog=el;break;}"
            + "}"
            + "if(topDialog){"
            + "var explicitClose=topDialog.querySelector('[data-back-close],[data-testid=\"blind-close-btn\"]');"
            + "if(explicitClose&&typeof explicitClose.click==='function'){explicitClose.click();return true;}"
            + "var escEvt=new KeyboardEvent('keydown',{key:'Escape',code:'Escape',keyCode:27,which:27,bubbles:true,cancelable:true});"
            + "document.dispatchEvent(escEvt);"
            + "return true;"
            + "}"
            + "}"
            + "var backEvt=new CustomEvent('yudu:android-back',{cancelable:true});"
            + "window.dispatchEvent(backEvt);"
            + "return backEvt.defaultPrevented===true;"
            + "}catch(_e){return false;}"
            + "})();";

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
                WebView webView = getBridge() != null ? getBridge().getWebView() : null;
                if (webView == null) {
                    moveTaskToBack(true);
                    return;
                }
                webView.evaluateJavascript(BACK_DISPATCH_JS, value -> {
                    if (isFinishing() || isDestroyed()) {
                        return;
                    }
                    if (!"true".equals(value)) {
                        if (webView.canGoBack()) {
                            webView.goBack();
                        } else {
                            moveTaskToBack(true);
                        }
                    }
                });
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

    /**
     * Native safe-area inset ownership:
     * - `android.R.id.content` pads all 4 sides for systemBars | displayCutout | ime and returns
     *   `WindowInsetsCompat.CONSUMED`.
     * - The child Capacitor WebView also explicitly consumes insets and keeps zero MarginLayoutParams
     *   so neither Capacitor's edge-to-edge margin helper nor WebView's `env(safe-area-inset-*)`
     *   receives duplicate system-bar/cutout insets on Android API 23-35.
     */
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

        if (getBridge() != null && getBridge().getWebView() != null) {
            WebView webView = getBridge().getWebView();
            android.view.ViewGroup.LayoutParams lp = webView.getLayoutParams();
            if (lp instanceof android.view.ViewGroup.MarginLayoutParams) {
                android.view.ViewGroup.MarginLayoutParams mlp =
                    (android.view.ViewGroup.MarginLayoutParams) lp;
                if (mlp.leftMargin != 0 || mlp.topMargin != 0
                    || mlp.rightMargin != 0 || mlp.bottomMargin != 0) {
                    mlp.setMargins(0, 0, 0, 0);
                    webView.setLayoutParams(mlp);
                }
            }
            ViewCompat.setOnApplyWindowInsetsListener(webView, (view, windowInsets) ->
                WindowInsetsCompat.CONSUMED
            );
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
