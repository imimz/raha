package app.raha.android;

import android.content.ContentProviderClient;
import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Process;
import android.os.RemoteException;
import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyFactory;
import java.security.MessageDigest;
import java.security.Signature;
import java.security.spec.X509EncodedKeySpec;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.TimeUnit;
import java.util.zip.GZIPInputStream;

import app.raha.core.Core;

/**
 * Newer cores without a new Raha. GitHub builds and tests them (.github/workflows/cores.yml) and leaves them in the branch
 * "cores" with a signed list. One is used only if the list carries the signature, the file has the checksum of the list, and it
 * passed a trial on this very phone. The cores inside the APK always stay, to go back to.
 */
final class Cores {
    static final String BOX = "sing-box", XRAY = "xray";
    private static final String[] ALL = {XRAY, BOX};
    private static final String VERSION = "\\d+(\\.\\d+){1,3}";
    private static final long LARGEST = 200L << 20;

    private static volatile boolean stop;
    /** Whether sing-box in this process is a downloaded one. A library cannot be exchanged while the process lives. */
    private static volatile boolean boxIsOwn;
    /** The process still has a sing-box that is not to be used any more. */
    static volatile boolean stale;

    private static SharedPreferences prefs(Context c) { return c.getSharedPreferences("cores", Context.MODE_PRIVATE); }
    static File dir(Context c) { return new File(c.getFilesDir(), "cores"); }
    static String builtIn(String name) { return name.equals(XRAY) ? BuildConfig.XRAY : BuildConfig.SING_BOX; }

    /** The kind of this process; a phone with 64 bits can still run the app with 32. */
    static String abi() {
        String[] l = Process.is64Bit() ? Build.SUPPORTED_64_BIT_ABIS : Build.SUPPORTED_32_BIT_ABIS;
        return l.length > 0 ? l[0] : Build.SUPPORTED_ABIS[0];
    }
    private static String fileName(String name, String version) { return name + "-" + version + "-" + abi() + ".so"; }

    static boolean newer(String a, String b) {
        String[] x = a.split("\\."), y = b.split("\\.");
        for (int i = 0; i < Math.max(x.length, y.length); i++) {
            int d = (i < x.length ? Integer.parseInt(x[i]) : 0) - (i < y.length ? Integer.parseInt(y[i]) : 0);
            if (d != 0) return d > 0;
        }
        return false;
    }

    // --- which one is used ---

    /** The downloaded core, or null for the one in the APK, which wins as soon as an update of Raha brings the same or a newer one. */
    static synchronized File own(Context c, String name) {
        String v = prefs(c).getString(name, "");
        if (v.isEmpty()) return null;
        File f = new File(dir(c), fileName(name, v));
        if (prefs(c).getInt("api", 0) == BuildConfig.CORE_API && newer(v, builtIn(name)) && f.isFile()) return f;
        drop(c, name, false);
        return null;
    }

    private static String version(Context c, String name) { return own(c, name) == null ? builtIn(name) : prefs(c).getString(name, ""); }

    /** Back to the core in the APK. @param bad it did not work here, so this version is not offered again */
    static synchronized void drop(Context c, String name, boolean bad) {
        String v = prefs(c).getString(name, "");
        SharedPreferences.Editor e = prefs(c).edit().remove(name);
        if (bad && !v.isEmpty()) e.putString(name + ".bad", v);
        if (name.equals(BOX)) e.remove("proven").remove("risk");
        e.commit();
        if (!v.isEmpty()) new File(dir(c), fileName(name, v)).delete();
        if (name.equals(BOX) && boxIsOwn) stale = true;
    }

    /** How to start an Xray. From Android 10 on, a downloaded program may not be started by itself, but the system's own loader may read it. */
    static List<String> command(File own, Context c, String... args) {
        List<String> l = new ArrayList<>();
        if (own != null && Build.VERSION.SDK_INT >= 29) l.add(Process.is64Bit() ? "/system/bin/linker64" : "/system/bin/linker");
        l.add(own != null ? own.getPath() : new File(c.getApplicationInfo().nativeLibraryDir, "libxray.so").getPath());
        for (String a : args) l.add(a);
        return l;
    }

    // A bad library can end the whole process, so what is about to happen is written down first. Twice without an end, and it is dropped.
    private static void risk(Context c, int step) { prefs(c).edit().putInt("risk", Math.max(0, prefs(c).getInt("risk", 0) + step)).commit(); }

    /** Before the first use of sing-box in this process. */
    static synchronized void load(Context c) {
        File f = own(c, BOX);
        if (f != null && prefs(c).getInt("risk", 0) >= 2) { drop(c, BOX, true); f = null; }
        if (f == null) return;
        risk(c, 1);
        System.setProperty("raha.box", f.getPath()); // read by go.Seq, see android/scripts/core.sh
        boxIsOwn = true;
        try {
            Core.version();
        } catch (LinkageError e) {
            drop(c, BOX, true);
            throw new IllegalStateException(Lang.t("هسته‌ی تازه با این گوشی جور نبود؛ رها را کامل ببند و دوباره باز کن.", "The new core did not suit this phone; close Raha completely and open it again."));
        }
        risk(c, -1);
    }

    private static boolean unproven(Context c) { return boxIsOwn && !stale && !prefs(c).getBoolean("proven", false); }
    interface Work { void run() throws Exception; }
    /** The first starts of a new sing-box. */
    static void carefully(Context c, Work w) throws Exception {
        if (!unproven(c)) { w.run(); return; }
        risk(c, 1);
        try { w.run(); } finally { risk(c, -1); }
    }
    /** It carried something, so from now on what goes wrong is not blamed on it. */
    static void proven(Context c) { if (unproven(c)) prefs(c).edit().putBoolean("proven", true).apply(); }
    /** @return whether a failed start is the fault of a sing-box that never worked here; it is dropped then, but this process has to end */
    static boolean blame(Context c, String error) {
        if (!unproven(c) || error.contains("address already in use") || error.contains("VPN")) return false;
        drop(c, BOX, true);
        return true;
    }

    // --- the list ---

    private static JSONObject test(Context c) {
        // Only a build for tests can be pointed at another list and key.
        if (!BuildConfig.DEBUG) return new JSONObject();
        try { return new JSONObject(Files.text(new File(dir(c), "test.json"))); } catch (JSONException none) { return new JSONObject(); }
    }
    private static String home(Context c) { return test(c).optString("home", "https://raw.githubusercontent.com/imimz/raha/cores/"); }

    /** One line of JSON and, on the next, its signature. */
    private static JSONObject read(Context c, String text) throws IOException {
        String[] l = text.trim().split("\n");
        try {
            Signature s = Signature.getInstance("SHA256withECDSA");
            s.initVerify(KeyFactory.getInstance("EC").generatePublic(new X509EncodedKeySpec(Base64.decode(test(c).optString("key", BuildConfig.CORES_KEY), Base64.DEFAULT))));
            s.update(l[0].getBytes(StandardCharsets.UTF_8));
            if (l.length != 2 || !s.verify(Base64.decode(l[1], Base64.DEFAULT))) throw new IOException(Lang.t("فهرست هسته‌ها امضای رها را ندارد", "The list of cores does not have Raha’s signature"));
            JSONObject o = new JSONObject(l[0]);
            if (o.getInt("api") != BuildConfig.CORE_API) throw new IOException(Lang.t("این هسته‌ها برای نسخه‌ی دیگری از رها هستند", "These cores are for another version of Raha"));
            return o.getJSONObject("cores");
        } catch (GeneralSecurityException | JSONException | IllegalArgumentException e) { throw new IOException(Lang.t("فهرست هسته‌ها سالم نیست", "The list of cores is damaged")); }
    }

    private static File saved(Context c) { return new File(dir(c), "list.txt"); }

    static JSONObject check(Context c) throws Exception {
        HttpURLConnection h = open(home(c) + "list-" + BuildConfig.CORE_API + ".txt");
        try (InputStream in = h.getInputStream()) {
            String text = new String(Files.read(in, 200_000), StandardCharsets.UTF_8);
            read(c, text);
            Files.write(saved(c), text);
        } finally { h.disconnect(); }
        return json(c);
    }

    private static HttpURLConnection open(String url) throws IOException {
        HttpURLConnection h = Bridge.open(new URL(url));
        h.setConnectTimeout(20000);
        h.setReadTimeout(30000);
        h.setUseCaches(false);
        int code = h.getResponseCode();
        if (code != 200) { h.disconnect(); throw new IOException(Lang.t("دانلود ناموفق بود (کد ", "The download failed (code ") + code + ")"); }
        return h;
    }

    /** What is used now, and what the last list has that is newer. */
    static JSONObject json(Context c) throws JSONException {
        JSONObject out = new JSONObject();
        JSONArray offers = new JSONArray();
        JSONObject list = new JSONObject();
        String text = Files.text(saved(c));
        if (!text.isEmpty()) try { list = read(c, text); } catch (IOException old) { /* of another version of Raha */ }
        boolean own = false;
        for (String name : ALL) {
            String now = version(c, name);
            out.put(name, now);
            own |= own(c, name) != null;
            JSONObject o = list.optJSONObject(name);
            JSONObject f = o == null ? null : file(o);
            if (f == null || !o.optString("version").matches(VERSION)) continue;
            String v = o.getString("version");
            if (newer(v, now) && !v.equals(prefs(c).getString(name + ".bad", ""))) offers.put(new JSONObject().put("name", name).put("version", v).put("size", f.getLong("gz")));
        }
        return out.put("own", own).put("offers", offers);
    }
    private static JSONObject file(JSONObject core) { JSONObject f = core.optJSONObject("files"); return f == null ? null : f.optJSONObject(abi()); }

    // --- putting one in place ---

    static void cancel() { stop = true; }

    /** Downloads the newest one of this name, tries it, and only then makes it the one to use. sing-box needs a new process after it. */
    static JSONObject install(Context c, String name) throws Exception {
        stop = false;
        JSONObject core = read(c, Files.text(saved(c))).getJSONObject(name);
        JSONObject f = file(core);
        String v = core.getString("version");
        if (f == null || !v.matches(VERSION) || !newer(v, version(c, name))) throw new IOException(Lang.t("هسته‌ی تازه‌تری نیست", "There is no newer core"));
        File to = new File(dir(c), fileName(name, v)), part = new File(to.getPath() + ".part");
        try {
            download(home(c) + to.getName() + ".gz", part, f.getLong("size"), f.getLong("gz"), f.getString("sha256"));
            // Android wants code that is loaded later to be unchangeable.
            if (!part.setReadOnly() || !part.setExecutable(true, true) || !part.renameTo(to)) throw new IOException(Lang.t("نوشتن فایل ممکن نشد", "The file could not be written"));
            State.push("coreDownload", new JSONObject().put("trial", true));
            String wrong = name.equals(XRAY) ? tryXray(c, to, v) : tryBox(c, to, v);
            if (!wrong.isEmpty()) {
                State.log("core " + name + " " + v + ": " + wrong);
                prefs(c).edit().putString(name + ".bad", v).commit();
                to.delete();
                throw new IOException((name.equals(XRAY) ? "Xray " : "sing-box ") + v + Lang.t(" روی این گوشی درست کار نکرد؛ هسته‌ی قبلی سر جایش است", " did not work properly on this phone; the previous core is still in place"));
            }
        } catch (Exception e) { part.delete(); throw e; }
        synchronized (Cores.class) {
            String old = prefs(c).getString(name, "");
            SharedPreferences.Editor e = prefs(c).edit().putString(name, v).putInt("api", BuildConfig.CORE_API);
            if (name.equals(BOX)) e.remove("proven").remove("risk");
            e.commit();
            if (!old.isEmpty() && !old.equals(v)) new File(dir(c), fileName(name, old)).delete();
            if (name.equals(BOX)) stale = true;
        }
        return json(c);
    }

    private static void download(String url, File to, long size, long gz, String sha256) throws Exception {
        if (size > LARGEST) throw new IOException(Lang.t("فایل بیش از اندازه بزرگ است", "The file is too large"));
        dir(to).mkdirs();
        MessageDigest hash = MessageDigest.getInstance("SHA-256");
        HttpURLConnection h = open(url);
        long[] seen = {0, 0};
        try (FileOutputStream out = new FileOutputStream(to);
             InputStream in = new GZIPInputStream(new FilterInputStream(h.getInputStream()) {
                 @Override public int read(byte[] b, int off, int n) throws IOException { int r = super.read(b, off, n); if (r > 0) seen[0] += r; return r; }
             }, 65536)) {
            byte[] b = new byte[65536];
            long got = 0;
            for (int n; (n = in.read(b)) > 0; ) {
                if (stop) throw new IOException(Lang.t("لغو شد", "Cancelled"));
                got += n;
                if (got > size) throw new IOException(Lang.t("فایل دانلودشده سالم نیست", "The downloaded file is damaged"));
                out.write(b, 0, n);
                hash.update(b, 0, n);
                if (System.currentTimeMillis() - seen[1] > 300) {
                    seen[1] = System.currentTimeMillis();
                    State.push("coreDownload", new JSONObject().put("got", seen[0]).put("size", gz));
                }
            }
            out.getFD().sync();
        } finally { h.disconnect(); }
        StringBuilder hex = new StringBuilder();
        for (byte x : hash.digest()) hex.append(String.format("%02x", x));
        if (!hex.toString().equalsIgnoreCase(sha256)) throw new IOException(Lang.t("فایل دانلودشده سالم نیست", "The downloaded file is damaged"));
    }
    private static File dir(File f) { return f.getParentFile(); }

    // --- the trial ---

    /** What the user connects with at the moment, with its blanks filled in; empty if there is nothing. */
    static String current(Context c, String key) {
        try { return Runner.sample(new JSONObject(Files.text(Files.run(c))).optString(key)); } catch (JSONException nothingYet) { return ""; }
    }

    private static String tryXray(Context c, File f, String version) throws Exception {
        String said = output(command(f, c, "version"), c, "");
        if (!said.startsWith("0 Xray " + version + " ")) return said;
        String config = current(c, "xray");
        if (config.isEmpty()) return "";
        said = output(command(f, c, "run", "-test", "-c", "stdin:"), c, config);
        // A configuration that the present one does not take either says nothing about the new one.
        return said.startsWith("0 ") || !output(command(own(c, XRAY), c, "run", "-test", "-c", "stdin:"), c, config).startsWith("0 ") ? "" : said;
    }

    /** Its exit code and the first of what it says. */
    private static String output(List<String> command, Context c, String input) throws Exception {
        java.lang.Process p = new ProcessBuilder(command).directory(Files.work(c)).redirectErrorStream(true).start();
        StringBuilder s = new StringBuilder();
        Thread t = new Thread(() -> {
            try (BufferedReader r = new BufferedReader(new InputStreamReader(p.getInputStream(), StandardCharsets.UTF_8))) {
                for (String l; (l = r.readLine()) != null; ) synchronized (s) { if (s.length() < 4000) s.append(l).append('\n'); }
            } catch (IOException ended) { /* fine */ }
        }, "trial");
        t.start();
        try {
            try { p.getOutputStream().write(input.getBytes(StandardCharsets.UTF_8)); p.getOutputStream().close(); } catch (IOException ended) { /* its exit code says more */ }
            long until = System.currentTimeMillis() + 20_000;
            while (true) {
                try { int code = p.exitValue(); t.join(1000); synchronized (s) { return code + " " + s; } } catch (IllegalThreadStateException running) { /* wait on */ }
                if (System.currentTimeMillis() > until) return "no answer in time";
                Thread.sleep(50);
            }
        } finally { p.destroy(); }
    }

    /** In a process of its own (Trial.java), which may fall over without taking the VPN along. */
    private static String tryBox(Context c, File f, String version) {
        Uri at = Uri.parse("content://" + c.getPackageName() + ".trial");
        ContentProviderClient p = c.getContentResolver().acquireUnstableContentProviderClient(at);
        if (p == null) return "no trial";
        int pid = 0;
        try {
            Bundle hello = p.call("pid", null, null);
            int id = pid = hello == null ? 0 : hello.getInt("pid");
            Thread clock = new Thread(() -> { try { TimeUnit.SECONDS.sleep(45); Process.killProcess(id); } catch (InterruptedException inTime) { /* good */ } }, "trial");
            clock.start();
            try {
                Bundle r = p.call("box", f.getPath(), null);
                if (r == null) return "no answer";
                if (!version.equals(r.getString("version"))) return "version " + r.getString("version") + " " + r.getString("error");
                String config = r.getString("config", "");
                if (!config.isEmpty()) try { Runner.setup(c); Core.check(current(c, "config")); return "config: " + config; } catch (Exception neither) { /* as above */ }
                return r.getString("error", "");
            } finally { clock.interrupt(); }
        } catch (RemoteException e) { return "it ended the process"; } finally {
            p.close();
            if (pid > 0) Process.killProcess(pid);
        }
    }
}
