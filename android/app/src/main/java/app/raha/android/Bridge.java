package app.raha.android;

import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.drawable.Drawable;
import android.net.Uri;
import android.os.Build;
import android.util.Base64;
import android.webkit.JavascriptInterface;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.InetSocketAddress;
import java.net.Proxy;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import app.raha.core.Box;
import app.raha.core.Core;

/** What the page (web/logic.js) can ask of the phone. Only the app's own page is ever loaded, see MainActivity. */
final class Bridge {
    private final MainActivity activity;
    private final ExecutorService pool = Executors.newCachedThreadPool();
    private volatile Runner test;

    Bridge(MainActivity a) { activity = a; }

    @JavascriptInterface public void call(int id, String name, String args) {
        pool.execute(() -> {
            try {
                Object v = answer(id, name, new JSONArray(args));
                if (v != LATER) activity.reply(id, null, v);
            } catch (Throwable e) { activity.reply(id, e.getMessage() == null ? e.toString() : e.getMessage(), null); }
        });
    }

    /** The answer comes from somewhere else, such as a dialog of Android. */
    static final Object LATER = new Object();

    private Object answer(int id, String name, JSONArray a) throws Exception {
        Context c = activity;
        switch (name) {
            case "load": if (RahaService.running() == null) Disguise.clean(c); return new JSONObject().put("data", Files.text(Files.data(c))).put("state", State.json()).put("version", version(c)).put("abi", Build.SUPPORTED_ABIS[0])
                    .put("sdk", Build.VERSION.SDK_INT).put("rules", rules(c)).put("rulesDir", Files.rules(c).getPath()).put("core", core(c)).put("cores", Cores.json(c)).put("disguise", Disguise.info(c)).put("pkg", c.getPackageName()).put("connect", MainActivity.takeWish());
            case "save": Files.write(Files.data(c), a.getString(0)); return null;
            case "saveRun": Files.write(Files.run(c), a.getString(0)); RahaService.disguise(c); return null;
            case "connect": activity.connect(id); return LATER;
            case "disconnect": RahaService.stop(c); return null;
            case "state": return State.json();
            case "logs": return State.logs();
            case "check": Runner.setup(c); try { Core.check(a.getString(0)); return ""; } catch (Exception e) { return String.valueOf(e.getMessage()); }
            case "test": test(a.getJSONObject(0), a.getInt(1)); return null;
            case "speed": speed(a.getJSONObject(0), a.getInt(1)); return null;
            case "stopTest": { Runner t = test; if (t != null) t.stop(); return null; }
            case "get": { Runner r = RahaService.running(); if (r == null || r.core() == null) throw new IOException(Lang.t("وصل نیست", "Not connected")); return r.core().get(a.getString(0), Runner.USER, a.getString(1), 10000); }
            case "http": return http(a.getJSONObject(0));
            case "rules": rule(c, a.getString(0), a.getString(1)); return rules(c);
            case "apps": return apps(c);
            case "icon": return icon(c, a.getString(0));
            case "copy": c.getSystemService(ClipboardManager.class).setPrimaryClip(ClipData.newPlainText("Raha", a.getString(0))); return null;
            case "paste": activity.paste(id); return LATER;
            case "openFile": activity.openFile(id); return LATER;
            case "saveFile": activity.saveFile(id, a.getString(0), a.getString(1)); return LATER;
            case "open": activity.startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(a.getString(0)))); return null;
            case "vpnSettings": activity.startActivity(new Intent("android.settings.VPN_SETTINGS")); return null;
            case "disguise": return Disguise.info(c);
            case "mockSettings": activity.startActivity(Disguise.settings(c)); return null;
            case "clockSettings": activity.startActivity(Disguise.clock(c)); return null;
            case "wgKeys": return new JSONObject(Core.wgKeys());
            case "wgPing": return Core.wgPing(a.getString(0));
            case "install": Installer.run(c, a.getString(0), a.getLong(1), a.getString(2)); return null;
            case "cancelInstall": Installer.cancel(); return null;
            case "cores": return Cores.json(c);
            case "coresCheck": return Cores.check(c);
            case "coreInstall": return Cores.install(c, a.getString(0));
            case "coreCancel": Cores.cancel(); return null;
            case "coresBack": Cores.drop(c, Cores.XRAY, false); Cores.drop(c, Cores.BOX, false); return new JSONObject().put("cores", Cores.json(c)).put("restart", Cores.stale);
            case "restart": restart(a.getBoolean(0)); return LATER;
            case "tile": activity.offerTile(id, a.getBoolean(0)); return LATER;
            case "language": Lang.set(c, a.getString(0)); RahaService.renew(); Tile.refresh(c); activity.home("settings"); return null;
            case "bars": activity.bars(a.getBoolean(0)); return null;
            default: throw new IOException("unknown call " + name);
        }
    }

    /** For another sing-box. The VPN is put down in an orderly way first; the window brings it back. */
    private void restart(boolean connect) throws InterruptedException {
        RahaService.stop(activity);
        for (int i = 0; i < 100 && RahaService.running() != null; i++) Thread.sleep(50);
        activity.runOnUiThread(() -> Restart.go(activity, connect));
    }

    private static String version(Context c) throws PackageManager.NameNotFoundException { return c.getPackageManager().getPackageInfo(c.getPackageName(), 0).versionName; }
    private static String core(Context c) throws Exception { Runner.setup(c); return Core.version(); }

    private static JSONObject rules(Context c) throws JSONException {
        JSONObject out = new JSONObject();
        File[] l = Files.rules(c).listFiles();
        if (l != null) for (File f : l) if (f.getName().endsWith(".srs")) out.put(f.getName().substring(0, f.getName().length() - 4), f.lastModified());
        return out;
    }

    /** The app's own requests go through the server as well; with the proxy alone they have to be sent there. */
    static HttpURLConnection open(URL u) throws IOException {
        boolean proxy = State.status.equals("on") && State.mode.equals("proxy") && State.delay > 0;
        return (HttpURLConnection) (proxy ? u.openConnection(new Proxy(Proxy.Type.HTTP, new InetSocketAddress("127.0.0.1", State.proxyPort))) : u.openConnection());
    }

    private static HttpURLConnection connect(JSONObject o) throws Exception {
        URL u = new URL(o.getString("url"));
        if (!u.getProtocol().equals("https") && !u.getProtocol().equals("http")) throw new IOException(Lang.t("نشانی نامعتبر است", "The address is not valid"));
        HttpURLConnection h = open(u);
        h.setConnectTimeout(12000);
        h.setReadTimeout(20000);
        h.setUseCaches(false);
        h.setRequestMethod(o.optString("method", "GET"));
        JSONObject headers = o.optJSONObject("headers");
        if (headers != null) for (Iterator<String> i = headers.keys(); i.hasNext(); ) { String k = i.next(); h.setRequestProperty(k, headers.getString(k)); }
        String body = o.optString("body", "");
        if (!body.isEmpty()) {
            h.setDoOutput(true);
            h.getOutputStream().write(body.getBytes(StandardCharsets.UTF_8));
        }
        return h;
    }

    /** In place of fetch(), which a page may not use for other sites. */
    private static JSONObject http(JSONObject o) throws Exception {
        HttpURLConnection h = connect(o);
        try {
            int status = h.getResponseCode();
            JSONObject headers = new JSONObject();
            for (Map.Entry<String, List<String>> e : h.getHeaderFields().entrySet()) if (e.getKey() != null) headers.put(e.getKey().toLowerCase(Locale.ROOT), e.getValue().get(0));
            String body = "";
            try (InputStream in = status >= 400 ? h.getErrorStream() : h.getInputStream()) {
                if (in != null) body = new String(Files.read(in, 12_000_000), StandardCharsets.UTF_8);
            }
            return new JSONObject().put("status", status).put("headers", headers).put("body", body);
        } finally { h.disconnect(); }
    }

    /** One file of the site lists; the core has to be able to read it before it replaces the old one. */
    private static void rule(Context c, String tag, String url) throws Exception {
        if (!tag.matches("[a-z-]+")) throw new IOException(Lang.t("نام نامعتبر", "Invalid name"));
        HttpURLConnection h = connect(new JSONObject().put("url", url));
        byte[] b;
        try {
            if (h.getResponseCode() != 200) throw new IOException(Lang.t("دانلود ناموفق بود (کد ", "The download failed (code ") + h.getResponseCode() + ")");
            try (InputStream in = h.getInputStream()) { b = Files.read(in, 50_000_000); }
        } finally { h.disconnect(); }
        if (b.length < 4 || b[0] != 'S' || b[1] != 'R' || b[2] != 'S') throw new IOException(Lang.t("فایل قوانین دریافتی سالم نیست", "The rules file that arrived is damaged"));
        File trial = new File(c.getCacheDir(), tag + ".srs");
        try {
            Files.write(trial, b);
            Runner.setup(c);
            Core.check(new JSONObject().put("outbounds", new JSONArray().put(new JSONObject().put("type", "direct")))
                    .put("route", new JSONObject().put("rule_set", new JSONArray().put(new JSONObject().put("type", "local").put("tag", tag).put("format", "binary").put("path", trial.getPath())))
                            .put("rules", new JSONArray().put(new JSONObject().put("rule_set", tag).put("action", "reject")))).toString());
        } finally { trial.delete(); }
        Files.write(new File(Files.rules(c), tag + ".srs"), b);
    }

    /** Asks every server of this configuration once; results come one by one as "delay" messages. */
    private void test(JSONObject run, int count) throws Exception {
        Context c = activity.getApplicationContext();
        Runner r = new Runner(c, run);
        test = r;
        try {
            r.start(new Outside(c));
            JSONArray where = run.optJSONArray("where");
            AtomicInteger next = new AtomicInteger();
            Thread[] all = new Thread[Math.min(12, count)];
            for (int t = 0; t < all.length; t++) {
                all[t] = new Thread(() -> {
                    for (int i; (i = next.getAndIncrement()) < count; ) {
                        if (r.core() == null) return;
                        int ms = r.delay("test-in", "t" + i, 7000);
                        if (r.core() == null) return;
                        try {
                            State.push("delay", new JSONObject().put("i", i).put("ms", ms));
                            if (ms > 0 && where != null && where.optBoolean(i)) State.push("place", new JSONObject().put("i", i).put("country", country(r, "t" + i, run.getJSONArray("places"))));
                        } catch (JSONException ignored) { /* cannot happen */ }
                    }
                }, "test");
                all[t].start();
            }
            for (Thread t : all) t.join();
        } finally { r.stop(); if (test == r) test = null; }
    }

    /**
     * How fast each server downloads, after a ping of them all ("delay" messages): the ones with the lowest ping, one by
     * one, as two at a time would only share the phone's own line. "speeding" names the next one, "speed" is bytes a second.
     * The core's Delay takes the best of three downloads on one connection, so the slow start of a connection hardly counts.
     */
    private void speed(JSONObject run, int count) throws Exception {
        Context c = activity.getApplicationContext();
        Runner r = new Runner(c, run);
        test = r;
        try {
            r.start(new Outside(c));
            int[] ms = new int[count];
            AtomicInteger next = new AtomicInteger();
            Thread[] all = new Thread[Math.min(12, count)];
            for (int t = 0; t < all.length; t++) {
                all[t] = new Thread(() -> {
                    for (int i; (i = next.getAndIncrement()) < count && r.core() != null; ) {
                        ms[i] = r.delay("test-in", "t" + i, 7000);
                        if (r.core() == null) return;
                        try { State.push("delay", new JSONObject().put("i", i).put("ms", ms[i])); } catch (JSONException ignored) { /* cannot happen */ }
                    }
                }, "test");
                all[t].start();
            }
            for (Thread t : all) t.join();
            List<Integer> order = new ArrayList<>();
            for (int i = 0; i < count; i++) if (ms[i] > 0) order.add(i);
            Collections.sort(order, (a, b) -> Integer.compare(ms[a], ms[b]));
            int most = Math.min(order.size(), run.getInt("most"));
            JSONArray files = run.getJSONArray("files");
            for (int k = 0; k < most && r.core() != null; k++) {
                int i = order.get(k);
                State.push("speeding", new JSONObject().put("i", i).put("done", k).put("total", most));
                long rate = 0;
                for (int f = 0; f < files.length() && rate == 0; f++) {
                    Box b = r.core();
                    if (b == null) return;
                    JSONObject file = files.getJSONObject(f);
                    long start = System.currentTimeMillis();
                    int took = b.delay("test-in", "t" + i, file.getString("url"), 12000);
                    // One round trip of it is only the asking.
                    if (took > 0) rate = file.getLong("bytes") * 1000 / Math.max(took - ms[i], Math.max(1, took / 4));
                    else if (System.currentTimeMillis() - start > 11000) break; // it did begin, but far too slowly
                }
                if (r.core() != null) State.push("speed", new JSONObject().put("i", i).put("speed", rate));
            }
        } finally { r.stop(); if (test == r) test = null; }
    }

    /** The country the server is in, asked through it; the same as in src/lib/place.js. */
    private static final Pattern COUNTRY = Pattern.compile("(?m)^(?:loc=)?([A-Z]{2})$");
    private static String country(Runner r, String user, JSONArray sites) {
        for (int i = 0; i < sites.length(); i++) {
            Box c = r.core();
            if (c == null) break;
            try {
                Matcher m = COUNTRY.matcher(c.get("test-in", user, sites.getString(i), 8000));
                if (m.find() && !m.group(1).equals("XX")) return m.group(1);
            } catch (Exception e) { /* the next one */ }
        }
        return "";
    }

    /** Apps with an icon in the launcher first; the others only as "system". */
    private static JSONArray apps(Context c) throws JSONException {
        PackageManager pm = c.getPackageManager();
        Set<String> shown = new HashSet<>();
        pm.queryIntentActivities(new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), 0).forEach(r -> shown.add(r.activityInfo.packageName));
        JSONArray out = new JSONArray();
        for (PackageInfo p : pm.getInstalledPackages(PackageManager.GET_PERMISSIONS)) {
            ApplicationInfo i = p.applicationInfo;
            if (i == null || p.packageName.equals(c.getPackageName())) continue;
            boolean net = false;
            if (p.requestedPermissions != null) for (String s : p.requestedPermissions) if (s.equals("android.permission.INTERNET")) { net = true; break; }
            if (!net) continue;
            out.put(new JSONObject().put("pkg", p.packageName).put("name", i.loadLabel(pm).toString()).put("system", !shown.contains(p.packageName)));
        }
        return out;
    }

    private static String icon(Context c, String pkg) {
        try {
            Drawable d = c.getPackageManager().getApplicationIcon(pkg);
            Bitmap b = Bitmap.createBitmap(96, 96, Bitmap.Config.ARGB_8888);
            d.setBounds(0, 0, 96, 96);
            d.draw(new Canvas(b));
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            b.compress(Bitmap.CompressFormat.PNG, 100, out);
            return "data:image/png;base64," + Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP);
        } catch (Exception e) { return ""; }
    }

    void close() {
        Runner t = test;
        if (t != null) pool.execute(t::stop);
        pool.shutdown();
    }
}
