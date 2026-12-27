package app.raha.android;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.StatusBarManager;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ComponentName;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.graphics.drawable.Icon;
import android.net.Uri;
import android.net.VpnService;
import android.os.Build;
import android.os.Bundle;
import android.util.Base64;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Collections;

/** The window: one page out of the app's own files, and the few dialogs of Android it needs. */
public final class MainActivity extends Activity implements State.Listener {
    /** Not a real site: requests for it never leave the app, they are answered from its files below. */
    private static final String HOME = "https://raha.invalid/";
    private static final int VPN = 1, OPEN = 2, SAVE = 3, CAMERA = 4;
    private static final String[] ONLY_VIDEO = {PermissionRequest.RESOURCE_VIDEO_CAPTURE};
    private PermissionRequest wantsCamera;

    /** The button above was pressed, but only the window can ask for the permission. Not an extra of the intent, which any app could send. */
    static volatile boolean wish;
    static boolean takeWish() { boolean w = wish; wish = false; return w; }

    private WebView web;
    private FrameLayout root;
    private Bridge bridge;
    private int waiting = -1;      // the page's call that a dialog of Android will answer
    private String toSave;
    private String incoming = "";
    private boolean loaded;

    @SuppressLint("SetJavaScriptEnabled")
    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        if (Restart.wantsConnection(this)) wish = true;
        WebView.setWebContentsDebuggingEnabled((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0);
        web = new WebView(this);
        web.setBackgroundColor(getColor(R.color.ground));
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setTextZoom(100);
        bridge = new Bridge(this);
        web.addJavascriptInterface(bridge, "RahaPhone");
        web.setWebViewClient(new WebViewClient() {
            @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) { return own(r.getUrl()); }
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) { return true; }
            @Override public void onPageFinished(WebView v, String url) { loaded = true; give(); }
            @Override public boolean onRenderProcessGone(WebView v, android.webkit.RenderProcessGoneDetail d) { recreate(); return true; }
        });
        web.setWebChromeClient(new WebChromeClient() {
            // Only the page's own QR scanner asks, and only for the camera.
            @Override public void onPermissionRequest(PermissionRequest r) { runOnUiThread(() -> camera(r)); }
        });
        root = new FrameLayout(this);
        root.addView(web);
        setContentView(root);
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            root.setOnApplyWindowInsetsListener((v, i) -> {
                android.graphics.Insets b = i.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                v.setPadding(b.left, b.top, b.right, b.bottom);
                return WindowInsets.CONSUMED;
            });
        }
        bars(true);
        take(getIntent());
        home("");
    }

    /** Opens the page in the language of the user. */
    void home(String page) {
        String l = Lang.load(this);
        runOnUiThread(() -> { loaded = false; if (web != null) web.loadUrl(HOME + "index.html?lang=" + l + (page.isEmpty() ? "" : "&page=" + page)); });
    }

    /** The page's files; whatever else it might ask for gets nothing. */
    private WebResourceResponse own(Uri u) {
        String path = u.getPath() == null ? "" : u.getPath().substring(1);
        if (u.toString().startsWith(HOME) && path.matches("[\\w.-]+(/[\\w.-]+)?") && !path.contains("..")) {
            try {
                String type = path.endsWith(".html") ? "text/html" : path.endsWith(".js") ? "text/javascript" : path.endsWith(".css") ? "text/css"
                        : path.endsWith(".svg") ? "image/svg+xml" : path.endsWith(".png") ? "image/png" : "font/woff2";
                return new WebResourceResponse(type, type.startsWith("text") ? "utf-8" : null, getAssets().open("web/" + path));
            } catch (IOException e) { /* not there */ }
        }
        return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", Collections.emptyMap(), null);
    }

    void reply(int id, String error, Object value) {
        Object v = value == null ? JSONObject.NULL : value;
        script("RahaReply(" + id + "," + (error == null ? "null" : JSONObject.quote(error)) + "," + (v instanceof String ? JSONObject.quote((String) v) : v) + ")");
    }

    private void script(String s) { runOnUiThread(() -> { if (web != null) web.evaluateJavascript(s, null); }); }

    @Override public void on(String type, Object value) {
        script("window.RahaPush&&RahaPush(" + JSONObject.quote(type) + "," + (value instanceof String ? JSONObject.quote((String) value) : value) + ")");
    }

    @Override protected void onStart() {
        super.onStart();
        State.listeners.add(this);
        on("state", State.json());
    }
    @Override protected void onStop() { State.listeners.remove(this); super.onStop(); }
    @Override protected void onDestroy() {
        bridge.close();
        root.removeAllViews();
        web.destroy();
        web = null;
        super.onDestroy();
    }

    @Override public void onConfigurationChanged(Configuration c) { super.onConfigurationChanged(c); on("system", dark() ? "dark" : "light"); }
    private boolean dark() { return (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES; }

    /** Colours of the status and navigation bars follow the page. */
    void bars(boolean dark) {
        runOnUiThread(() -> {
            int ground = dark ? getColor(R.color.ground) : Color.rgb(0xf2, 0xf5, 0xf5);
            root.setBackgroundColor(ground);
            getWindow().setStatusBarColor(Build.VERSION.SDK_INT >= 23 ? ground : Color.BLACK);
            getWindow().setNavigationBarColor(dark || Build.VERSION.SDK_INT >= 26 ? ground : Color.BLACK);
            if (Build.VERSION.SDK_INT >= 30) {
                WindowInsetsController w = getWindow().getInsetsController();
                int light = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                if (w != null) w.setSystemBarsAppearance(dark ? 0 : light, light);
            } else {
                int light = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | (Build.VERSION.SDK_INT >= 26 ? View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR : 0);
                getWindow().getDecorView().setSystemUiVisibility(dark ? 0 : light);
            }
        });
    }

    // --- links and texts from other apps ---

    @Override protected void onNewIntent(Intent i) { super.onNewIntent(i); take(i); give(); if (loaded && takeWish()) on("connect", true); }

    private void take(Intent i) {
        if (i == null || (i.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return;
        String t = Intent.ACTION_VIEW.equals(i.getAction()) ? i.getDataString() : Intent.ACTION_SEND.equals(i.getAction()) ? i.getStringExtra(Intent.EXTRA_TEXT) : null;
        if (t != null && t.length() < 2_000_000) incoming = t;
    }
    private void give() {
        if (!loaded || incoming.isEmpty()) return;
        on("incoming", incoming);
        incoming = "";
    }

    // --- dialogs of Android ---

    /** First, once, whether it may show its notification; then, until it is given, the permission for the VPN. */
    void connect(int id) {
        runOnUiThread(() -> {
            waiting = id;
            if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
                    && !getPreferences(MODE_PRIVATE).getBoolean("asked", false)) {
                getPreferences(MODE_PRIVATE).edit().putBoolean("asked", true).apply();
                requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, VPN);
            } else askVpn();
        });
    }

    @Override public void onRequestPermissionsResult(int code, String[] names, int[] results) {
        if (code == VPN) askVpn();
        if (code == CAMERA && wantsCamera != null) {
            if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) wantsCamera.grant(ONLY_VIDEO); else wantsCamera.deny();
            wantsCamera = null;
        }
    }

    private void camera(PermissionRequest r) {
        if (!HOME.equals(r.getOrigin() + (r.getOrigin().toString().endsWith("/") ? "" : "/")) || !Arrays.asList(r.getResources()).contains(ONLY_VIDEO[0])) { r.deny(); return; }
        if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) { r.grant(ONLY_VIDEO); return; }
        wantsCamera = r;
        requestPermissions(new String[]{Manifest.permission.CAMERA}, CAMERA);
    }

    private void askVpn() {
        int id = waiting;
        // Asking would also end another VPN app, which the proxy alone can live beside.
        Intent ask = RahaService.proxyOnly(this) ? null : VpnService.prepare(this);
        if (ask == null) { waiting = -1; RahaService.start(this); reply(id, null, true); return; }
        try { startActivityForResult(ask, VPN); } catch (Exception e) { waiting = -1; reply(id, Lang.t("این گوشی اجازه‌ی VPN نمی‌دهد", "This phone does not allow a VPN"), null); }
    }

    /**
     * Android's own question whether the button may be put into the quick settings, from Android 13 on.
     * By itself (not asked for by the user) only once. Answers: added, declined, manual (an older phone) or "" (not now).
     */
    void offerTile(int id, boolean asked) {
        runOnUiThread(() -> {
            if (!asked && (Tile.isAdded(this) || Tile.wasOffered(this))) { reply(id, null, ""); return; }
            if (Build.VERSION.SDK_INT < 33) { Tile.offered(this); reply(id, null, "manual"); return; }
            getSystemService(StatusBarManager.class).requestAddTileService(new ComponentName(this, Tile.class), getString(R.string.app_name),
                    Icon.createWithResource(this, R.drawable.ic_stat), getMainExecutor(), r -> {
                        boolean in = r == StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_ADDED || r == StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_ALREADY_ADDED;
                        if (in) Tile.added(this, true);
                        if (in || r == StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_NOT_ADDED) Tile.offered(this);
                        reply(id, null, in ? "added" : r == StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_NOT_ADDED ? "declined" : asked ? "manual" : "");
                    });
        });
    }

    void paste(int id) {
        runOnUiThread(() -> {
            ClipData d = getSystemService(ClipboardManager.class).getPrimaryClip();
            Uri u = d == null || d.getItemCount() == 0 ? null : d.getItemAt(0).getUri();
            String type = u == null ? null : getContentResolver().getType(u);
            if (type != null && type.startsWith("image/")) { new Thread(() -> picture(id, u)).start(); return; }
            CharSequence t = d == null || d.getItemCount() == 0 ? null : d.getItemAt(0).coerceToText(this);
            reply(id, null, t == null ? "" : t.toString());
        });
    }

    void openFile(int id) {
        runOnUiThread(() -> pick(id, new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*"), OPEN));
    }

    void saveFile(int id, String name, String text) {
        runOnUiThread(() -> {
            toSave = text;
            pick(id, new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("application/json").putExtra(Intent.EXTRA_TITLE, name), SAVE);
        });
    }

    private void pick(int id, Intent i, int code) {
        waiting = id;
        try { startActivityForResult(i, code); } catch (Exception e) { waiting = -1; reply(id, Lang.t("برنامه‌ای برای انتخاب فایل روی گوشی نیست", "There is no app on this phone for choosing a file"), null); }
    }

    @Override protected void onActivityResult(int code, int result, Intent i) {
        int id = waiting;
        waiting = -1;
        if (id < 0) return;
        Uri u = i == null ? null : i.getData();
        if (code == VPN) {
            if (result == RESULT_OK) { RahaService.start(this); reply(id, null, true); } else reply(id, Lang.t("برای وصل شدن باید اجازه‌ی VPN را بدهی", "To connect, you have to allow the VPN"), null);
        } else if (result != RESULT_OK || u == null) reply(id, null, null);
        else if (code == OPEN) {
            String type = getContentResolver().getType(u);
            if (type != null && type.startsWith("image/")) { new Thread(() -> picture(id, u)).start(); return; }
            try (InputStream in = getContentResolver().openInputStream(u)) {
                reply(id, null, new JSONObject().put("text", new String(Files.read(in, 12_000_000), StandardCharsets.UTF_8)));
            } catch (Exception e) { reply(id, Lang.t("این فایل باز نشد", "This file could not be opened"), null); }
        } else {
            try (OutputStream out = getContentResolver().openOutputStream(u)) {
                out.write(toSave.getBytes(StandardCharsets.UTF_8));
                reply(id, null, true);
            } catch (Exception e) { reply(id, Lang.t("فایل ذخیره نشد", "The file was not saved"), null); }
            toSave = null;
        }
    }

    /** A picture to look for a QR code in, no larger than needed for that. */
    private void picture(int id, Uri u) {
        try {
            BitmapFactory.Options o = new BitmapFactory.Options();
            o.inJustDecodeBounds = true;
            try (InputStream in = getContentResolver().openInputStream(u)) { BitmapFactory.decodeStream(in, null, o); }
            if (o.outWidth <= 0) throw new IOException("no picture");
            o.inSampleSize = 1;
            while (Math.max(o.outWidth, o.outHeight) / o.inSampleSize > 3000) o.inSampleSize *= 2;
            o.inJustDecodeBounds = false;
            Bitmap b;
            try (InputStream in = getContentResolver().openInputStream(u)) { b = BitmapFactory.decodeStream(in, null, o); }
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            b.compress(Bitmap.CompressFormat.JPEG, 92, out);
            b.recycle();
            reply(id, null, new JSONObject().put("picture", "data:image/jpeg;base64," + Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)));
        } catch (Exception | OutOfMemoryError e) { reply(id, Lang.t("این فایل باز نشد", "This file could not be opened"), null); }
    }

    /** The page closes its own dialog or goes home first; only then the window closes. */
    @Override public void onBackPressed() {
        web.evaluateJavascript("window.RahaBack?RahaBack():false", v -> { if (!"true".equals(v)) moveTaskToBack(true); });
    }
}
