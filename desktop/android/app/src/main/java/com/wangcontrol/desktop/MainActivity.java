package com.wangcontrol.desktop;

import android.graphics.Color;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.Window;
import android.webkit.HttpAuthHandler;
import android.webkit.SslErrorHandler;
import android.webkit.WebSettings;
import android.webkit.WebView;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;
import java.util.regex.Pattern;

public class MainActivity extends BridgeActivity {

    private static final Pattern LOOPBACK_HTTPS = Pattern.compile("^https://127\\.0\\.0\\.1:\\d+(/|$)", Pattern.CASE_INSENSITIVE);

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // Register our custom native plugin BEFORE super.onCreate initializes Capacitor Bridge.
        registerPlugin(WangControlNativePlugin.class);
        super.onCreate(savedInstanceState);

        // Apply dark system bars matching WANG Control's #0b1120 shell.
        try {
            Window window = getWindow();
            int bg = Color.parseColor("#0b1120");
            window.setStatusBarColor(bg);
            window.setNavigationBarColor(bg);
            WindowInsetsControllerCompat ctrl = WindowCompat.getInsetsController(window, window.getDecorView());
            if (ctrl != null) {
                ctrl.setAppearanceLightStatusBars(false);
                ctrl.setAppearanceLightNavigationBars(false);
            }
        } catch (Exception ignored) {}

        // Android 11-15 (especially API 35 enforced edge-to-edge & immersive fullscreen):
        // apply exact IME bottom inset to the root content view and consume IME + bottom nav inset while
        // the soft keyboard is visible, so our 40px mobile input bar sits flush above the keyboard without
        // double-resizing or getting buried behind the keyboard.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            try {
                final View contentView = findViewById(android.R.id.content);
                if (contentView != null) {
                    ViewCompat.setOnApplyWindowInsetsListener(contentView, (v, windowInsets) -> {
                        Insets ime = windowInsets.getInsets(WindowInsetsCompat.Type.ime());
                        int imeBottom = ime.bottom;
                        if (v.getPaddingBottom() != imeBottom) {
                            v.setPadding(0, 0, 0, imeBottom);
                        }
                        if (imeBottom > 0) {
                            Insets sys = windowInsets.getInsets(WindowInsetsCompat.Type.systemBars());
                            Insets nav = windowInsets.getInsets(WindowInsetsCompat.Type.navigationBars());
                            return new WindowInsetsCompat.Builder(windowInsets)
                                .setInsets(WindowInsetsCompat.Type.ime(), Insets.NONE)
                                .setInsets(
                                    WindowInsetsCompat.Type.systemBars(),
                                    Insets.of(sys.left, sys.top, sys.right, 0)
                                )
                                .setInsets(
                                    WindowInsetsCompat.Type.navigationBars(),
                                    Insets.of(nav.left, nav.top, nav.right, 0)
                                )
                                .build();
                        }
                        return windowInsets;
                    });
                    ViewCompat.requestApplyInsets(contentView);
                }
            } catch (Exception ignored) {}
        }

        // Configure WebView for smooth remote desktop video/audio + local E2EE loopback tunnel iframes.
        if (getBridge() != null && getBridge().getWebView() != null) {
            WebView webView = getBridge().getWebView();
            webView.setBackgroundColor(Color.parseColor("#0b1120"));
            WebSettings settings = webView.getSettings();
            settings.setMediaPlaybackRequiresUserGesture(false);
            settings.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
            settings.setDomStorageEnabled(true);

            // Allow self-signed TLS certificates STRICTLY for local 127.0.0.1 E2EE tunnel ports
            // (so UNRAID HTTPS / OpenWrt / iKuai LAN WebUIs work seamlessly inside embedded tunnel iframes).
            webView.setWebViewClient(
                new BridgeWebViewClient(getBridge()) {
                    @Override
                    public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
                        String url = error != null ? error.getUrl() : null;
                        if (url != null && LOOPBACK_HTTPS.matcher(url).find()) {
                            handler.proceed();
                            return;
                        }
                        handler.cancel();
                    }

                    @Override
                    public void onReceivedHttpAuthRequest(
                        WebView view,
                        HttpAuthHandler handler,
                        String host,
                        String realm
                    ) {
                        if (host != null && (host.equals("127.0.0.1") || host.startsWith("127.0.0.1:"))) {
                            if (WangControlNativePlugin.handleWebViewHttpAuth(handler, host, realm)) {
                                return;
                            }
                        }
                        handler.cancel();
                    }
                }
            );
        }
    }
}
