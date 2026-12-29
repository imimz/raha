package app.raha.android;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.net.Network;
import android.net.VpnService;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.ParcelFileDescriptor;
import android.os.PowerManager;
import android.os.Process;
import android.system.OsConstants;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;

import app.raha.core.Box;
import app.raha.core.Host;

/** The VPN itself. Everything it needs is in run.json, so it also works while the window is closed. */
public final class RahaService extends VpnService {
    static final String STOP = "app.raha.android.STOP";
    private static final String CHANNEL = "vpn";
    private static final int RUNNING = 1, ENDED = 2; // notifications
    private static final int[] WAITS = {1, 2, 4, 8, 15};

    private static volatile RahaService alive;

    private final ExecutorService work = Executors.newSingleThreadExecutor();
    private final ScheduledExecutorService clock = Executors.newSingleThreadScheduledExecutor();
    private volatile int ticket;     // each new wish (start, stop) makes older ones void
    private volatile Runner runner;
    private volatile ParcelFileDescriptor tun;
    private ScheduledFuture<?> watch, ticker;
    private int retries;
    private long lastUp, lastDown, lastAt;
    private BroadcastReceiver doze;

    static void start(Context c) {
        Intent i = new Intent(c, RahaService.class);
        if (Build.VERSION.SDK_INT >= 26) c.startForegroundService(i); else c.startService(i);
    }

    /** The proxy alone is no VPN to Android and needs no permission. */
    static boolean allowed(Context c) { return proxyOnly(c) || VpnService.prepare(c) == null; }
    static boolean proxyOnly(Context c) {
        try { return "proxy".equals(new JSONObject(Files.text(Files.run(c))).optString("mode")); } catch (JSONException nothingYet) { return false; }
    }

    static void stop(Context c) {
        RahaService s = alive;
        if (s != null) s.halt("");
        else { State.status = "off"; State.push("state", State.json()); }
    }

    /** Keeps a socket out of the tunnel; for the test cores, which run beside it. */
    static void keepOut(int fd) throws IOException {
        RahaService s = alive;
        if (s != null && s.tun != null && !s.protect(fd)) throw new IOException("protect failed");
    }

    /** After a change of language; the channel keeps its old name until the next start. */
    static void renew() { RahaService s = alive; if (s != null) s.refresh(); }

    /** A change of "incognito" counts at once; it needs no new connection. */
    static void disguise(Context c) {
        RahaService s = alive;
        Runner r = s == null ? null : s.runner;
        if (r == null || !State.status.equals("on") || !State.mode.equals("tun")) return;
        try {
            JSONObject run = new JSONObject(Files.text(Files.run(c)));
            // Another way of connecting was chosen, but this one goes on until the user connects again.
            if (run.optString("mode").equals("tun")) Disguise.follow(c, r, run.optJSONObject("disguise"));
        } catch (JSONException nothing) { /* no server chosen */ }
    }

    static Runner running() {
        RahaService s = alive;
        return s == null ? null : s.runner;
    }

    @Override public void onCreate() {
        super.onCreate();
        Lang.load(this);
        alive = this;
        Disguise.clean(this);
        NotificationManager m = getSystemService(NotificationManager.class);
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, Lang.t("وضعیت VPN", "VPN status"), NotificationManager.IMPORTANCE_LOW);
            ch.setShowBadge(false);
            m.createNotificationChannel(ch);
        }
        Networks.get(this).onChange = () -> {
            Network n = Networks.get(this).current();
            if (tun != null) setUnderlyingNetworks(n == null ? null : new Network[]{n});
            Box c = runner == null ? null : runner.core();
            if (c != null) c.networkChanged();
            // Whether it still works is asked again now, not at the next regular check minutes later.
            if (c == null || !State.status.equals("on")) return;
            boolean asks = !State.mode.equals("dns"); // there no server is asked
            if (n == null) answer(-1, noNetwork()); else if (!asks) answer(-1, "");
            if (asks) check(ticket, n == null ? 20 : 2);
        };
        doze = new BroadcastReceiver() {
            @Override public void onReceive(Context c, Intent i) {
                Box core = runner == null ? null : runner.core();
                if (core == null) return;
                if (getSystemService(PowerManager.class).isDeviceIdleMode()) core.sleep(); else core.wake();
            }
        };
        registerReceiver(doze, new IntentFilter(PowerManager.ACTION_DEVICE_IDLE_MODE_CHANGED));
    }

    /** Also how Android starts it: as always-on VPN, or again after it had to be ended for lack of memory. */
    @Override public int onStartCommand(Intent intent, int flags, int id) {
        show();
        if (intent != null && STOP.equals(intent.getAction())) { halt(""); return START_NOT_STICKY; }
        retries = 0;
        wanted(true);
        begin(++ticket);
        return START_STICKY;
    }

    /** Another VPN app took over, or the permission was withdrawn. */
    @Override public void onRevoke() { if (!State.mode.equals("proxy")) halt(Lang.t("از بیرون رها قطع شد؛ شاید یک VPN دیگر روشن شده.", "Disconnected from outside Raha; another VPN may have been turned on.")); }

    @Override public void onDestroy() {
        ticket++;
        Networks.get(this).onChange = null;
        unregisterReceiver(doze);
        clock.shutdownNow();
        work.execute(() -> { teardown(); Disguise.stop(this); });
        work.shutdown();
        if (alive == this) alive = null;
        if (State.active()) set("off", "");
        super.onDestroy();
    }

    private void set(String status, String error) {
        State.status = status;
        State.error = error;
        if (!status.equals("on")) { State.warning = ""; State.delay = -1; State.since = 0; }
        State.push("state", State.json());
        Tile.refresh(this);
    }

    private void begin(int mine) {
        set("connecting", "");
        show();
        work.execute(() -> {
            if (mine != ticket) return;
            try {
                String text = Files.text(Files.run(this));
                if (text.isEmpty()) throw new IOException(Lang.t("اول برنامه را باز کن و یک سرور انتخاب کن.", "Open the app first and choose a server."));
                JSONObject run = new JSONObject(text);
                teardown();
                if (run.optJSONObject("disguise") == null) Disguise.stop(this);
                State.name = run.optString("name");
                State.mode = run.optString("mode", "tun");
                State.proxyPort = run.optInt("proxyPort");
                Runner r = new Runner(this, run);
                r.onDeath = () -> retry(mine, Lang.t("هسته‌ی Xray بسته شد.", "The Xray core stopped."));
                runner = r;
                r.start(new Phone());
                if (mine != ticket) { teardown(); return; }
                lastAt = lastUp = lastDown = 0;
                speedUp = speedDown = 0;
                State.since = System.currentTimeMillis();
                set("on", "");
                show();
                ticker = clock.scheduleWithFixedDelay(this::tick, 0, 1, TimeUnit.SECONDS);
                Disguise.follow(this, r, run.optJSONObject("disguise"));
                if (run.optBoolean("probe", true)) check(mine, 0); else Cores.proven(this);
            } catch (Throwable e) {
                State.log("start: " + e.getMessage());
                if (mine != ticket) return;
                teardown();
                if (Cores.blame(this, String.valueOf(e.getMessage()))) { halt(Lang.t("هسته‌ی تازه‌ی sing-box روی این گوشی بالا نیامد؛ هسته‌ی قبلی برگشت.", "The new sing-box core did not start on this phone; the previous one is back.")); State.push("coreBack", "sing-box"); return; }
                if (retries > 0) retry(mine, message(e)); else halt(message(e));
            }
        });
    }

    private static String message(Throwable e) {
        String s = e.getMessage() == null ? e.toString() : e.getMessage();
        return s.contains("address already in use") ? Lang.t("پورت " + State.proxyPort + " را برنامه‌ی دیگری گرفته؛ در تنظیمات، بخش پروکسی، عددش را عوض کن.", "Another app is using port " + State.proxyPort + "; change the number in Settings, under Proxy.") : s;
    }

    private void retry(int mine, String why) {
        if (mine != ticket) return;
        if (State.since > 0 && System.currentTimeMillis() - State.since > 60_000) retries = 0;
        if (retries >= WAITS.length) { halt(why); return; }
        int wait = WAITS[retries++];
        set("connecting", "");
        refresh();
        try { clock.schedule(() -> { if (mine == ticket) begin(mine); }, wait, TimeUnit.SECONDS); } catch (Exception ended) { /* closing */ }
    }

    private static String noNetwork() { return Lang.t("گوشی به اینترنت وصل نیست.", "The phone is not connected to the internet."); }
    private volatile int asked; // only the newest row of checks goes on

    /** A connection that carries nothing is no success, so the server is asked, at once and then now and again. */
    private synchronized void check(int mine, int wait) {
        int turn = ++asked;
        ScheduledFuture<?> old = watch;
        if (old != null) old.cancel(false);
        try {
            watch = clock.schedule(() -> new Thread(() -> {
                Runner r = runner;
                if (mine != ticket || turn != asked || r == null) return;
                int ms = r.delay("probe-in", Runner.USER, 8000);
                if (ms < 0 && mine == ticket && turn == asked) ms = r.delay("probe-in", Runner.USER, 8000);
                if (mine != ticket || turn != asked || !State.status.equals("on")) return;
                String warning = ms > 0 ? "" : Networks.get(this).current() == null ? noNetwork() : r.run.optString("noAnswer");
                answer(ms, warning);
                check(mine, warning.isEmpty() ? 300 : 20);
            }, "check").start(), wait, TimeUnit.SECONDS);
        } catch (Exception ended) { /* closing */ }
    }

    private void answer(int ms, String warning) {
        State.delay = ms;
        State.warning = warning;
        if (ms > 0) Cores.proven(this);
        State.push("state", State.json());
        refresh();
    }

    private void tick() {
        try {
            Runner r = runner;
            // The notification can only be seen while the screen is on; with nobody looking, once a minute is enough to keep the day's total.
            long now = System.currentTimeMillis();
            boolean seen = getSystemService(PowerManager.class).isInteractive();
            if (r == null || r.core() == null || (State.listeners.isEmpty() && now - lastAt < (seen ? 1_900 : 60_000))) return;
            JSONObject t = r.traffic();
            long up = t.optLong("up"), down = t.optLong("down");
            long grownUp = lastAt == 0 ? 0 : Math.max(0, up - lastUp), grownDown = lastAt == 0 ? 0 : Math.max(0, down - lastDown);
            double seconds = lastAt == 0 ? 1 : Math.max(0.2, (now - lastAt) / 1000.0);
            lastUp = up; lastDown = down; lastAt = now;
            speedUp = grownUp / seconds; speedDown = grownDown / seconds;
            if (seen) refresh();
            State.push("traffic", new JSONObject().put("up", speedUp).put("down", speedDown).put("total", up + down)
                    .put("today", count(grownUp + grownDown)).put("active", r.core().activeServer("proxy")));
        } catch (Exception e) { State.log("traffic: " + e.getMessage()); }
    }

    private long unsaved, today, day;
    /** The day's total, kept in whole megabytes' steps so that it is not written every second. */
    private long count(long bytes) {
        SharedPreferences p = getSharedPreferences("usage", MODE_PRIVATE);
        long now = Long.parseLong(new SimpleDateFormat("yyyyMMdd", Locale.US).format(new Date()));
        if (now != day) { day = now; today = p.getLong("day", 0) == now ? p.getLong("bytes", 0) : 0; }
        today += bytes;
        unsaved += bytes;
        if (unsaved > 1 << 20) { unsaved = 0; p.edit().putLong("day", now).putLong("bytes", today).apply(); }
        return today;
    }

    private void teardown() {
        if (watch != null) watch.cancel(false);
        if (ticker != null) ticker.cancel(false);
        Runner r = runner;
        runner = null;
        if (r != null) r.stop();
        ParcelFileDescriptor t = tun;
        tun = null;
        if (t != null) try { t.close(); } catch (IOException ignored) { /* already gone */ }
    }

    /** Whether to come back after the app itself was replaced by a newer one, see Boot. */
    private void wanted(boolean on) { getSharedPreferences("vpn", MODE_PRIVATE).edit().putBoolean("wanted", on).apply(); }

    private void halt(String error) {
        ticket++;
        wanted(false);
        work.execute(() -> {
            teardown();
            Disguise.stop(this);
            set(error.isEmpty() ? "off" : "error", error);
            synchronized (bell) { shown = false; stopForeground(STOP_FOREGROUND_REMOVE); }
            if (!error.isEmpty()) ended(error);
            stopSelf();
            // The next start needs a process without the sing-box that was dropped; an open window sees to that itself.
            if (Cores.stale && State.listeners.isEmpty()) new Handler(Looper.getMainLooper()).postDelayed(() -> { if (State.listeners.isEmpty()) Process.killProcess(Process.myPid()); }, 1000);
        });
    }

    // --- notification ---

    private final Object bell = new Object();
    private boolean shown;    // whether the notification may be there; guards against one that comes after the end
    private String last = "";
    private double speedUp, speedDown;

    /** From here on the service is in the foreground, with its notification. */
    private void show() {
        synchronized (bell) {
            shown = true;
            getSystemService(NotificationManager.class).cancel(ENDED);
            Notification n = notification();
            if (Build.VERSION.SDK_INT >= 34) startForeground(RUNNING, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
            else startForeground(RUNNING, n);
        }
    }

    /** New numbers; nothing is sent to Android when they would look the same. */
    private void refresh() {
        synchronized (bell) {
            if (!shown || (title() + details()).equals(last)) return;
            getSystemService(NotificationManager.class).notify(RUNNING, notification());
        }
    }

    private String title() {
        String name = State.name.isEmpty() ? "" : " · " + State.name;
        if (!State.status.equals("on")) return (retries > 0 ? Lang.t("قطع شد، در حال اتصال دوباره…", "Connection lost, connecting again…") : Lang.t("در حال اتصال…", "Connecting…")) + name;
        String what = State.mode.equals("proxy") ? Lang.t("پروکسی وصل است", "The proxy is connected") : Lang.t("وصل است", "Connected");
        return (State.warning.isEmpty() ? what : Lang.t("وصل است، ولی جواب نمی‌آید", "Connected, but there is no answer")) + name;
    }

    /** One line while folded: how fast it is right now. */
    private String details() {
        if (!State.status.equals("on")) return "";
        if (!State.warning.isEmpty()) return State.warning;
        if (State.mode.equals("dns")) return Lang.t("IP عوض نمی‌شود؛ فقط DNS از رها می‌گذرد.", "Your IP stays the same; only DNS goes through Raha.");
        return "↓ " + size(speedDown) + "/s   ↑ " + size(speedUp) + "/s" + (State.delay > 0 ? "   " + State.delay + " ms" : "");
    }

    /** Unfolded there is one line more: what this connection has used. The marks keep the numbers in order inside a Persian line. */
    private String more() {
        if (!State.status.equals("on") || State.mode.equals("dns")) return details();
        return details() + "\n" + Lang.t("مصرف", "Used") + ": \u2066↓ " + size(lastDown) + "   ↑ " + size(lastUp) + "\u2069";
    }

    static String size(double n) {
        String[] units = {"B", "KB", "MB", "GB", "TB"};
        int i = 0;
        while (n >= 1000 && i < 4) { n /= 1024; i++; }
        return String.format(Locale.US, i > 1 && n < 100 ? "%.1f %s" : "%.0f %s", n, units[i]);
    }

    private Notification.Builder builder() {
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, CHANNEL) : new Notification.Builder(this);
        return b.setSmallIcon(R.drawable.ic_stat).setColor(0xff10796d).setContentIntent(open).setOnlyAlertOnce(true);
    }

    private Notification notification() {
        PendingIntent stop = PendingIntent.getService(this, 1, new Intent(this, RahaService.class).setAction(STOP), PendingIntent.FLAG_IMMUTABLE);
        String title = title(), details = details();
        last = title + details;
        Notification.Builder b = builder().setOngoing(true).setContentTitle(title).setContentText(details)
                .setStyle(new Notification.BigTextStyle().bigText(more()))
                .addAction(new Notification.Action.Builder(null, Lang.t("قطع", "Disconnect"), stop).build());
        // How long it has been on; Android counts this by itself.
        boolean on = State.status.equals("on") && State.since > 0;
        b.setShowWhen(on).setUsesChronometer(on);
        if (on) b.setWhen(State.since);
        if (Build.VERSION.SDK_INT >= 31) b.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
        return b.build();
    }

    /** It ended, and not because the user wanted it to. Said only when the window, which says so itself, is not open. */
    private void ended(String why) {
        if (!State.listeners.isEmpty()) return;
        Intent i = new Intent(this, RahaService.class);
        PendingIntent again = Build.VERSION.SDK_INT >= 26 ? PendingIntent.getForegroundService(this, 3, i, PendingIntent.FLAG_IMMUTABLE) : PendingIntent.getService(this, 3, i, PendingIntent.FLAG_IMMUTABLE);
        getSystemService(NotificationManager.class).notify(ENDED, builder().setAutoCancel(true).setContentTitle(Lang.t("قطع شد", "Disconnected") + (State.name.isEmpty() ? "" : " · " + State.name)).setContentText(why)
                .setStyle(new Notification.BigTextStyle().bigText(why)).addAction(new Notification.Action.Builder(null, Lang.t("اتصال دوباره", "Connect again"), again).build()).build());
    }

    // --- what the core asks of the phone ---

    private final class Phone implements Host {
        @Override public int openTun(String options) throws Exception {
            JSONObject o = new JSONObject(options);
            Builder b = new Builder().setSession(Lang.t("رها", "Raha")).setMtu(o.getInt("mtu")).setBlocking(false);
            if (Build.VERSION.SDK_INT >= 29) b.setMetered(false);
            each(o, "address", a -> b.addAddress(a.substring(0, a.indexOf('/')), Integer.parseInt(a.substring(a.indexOf('/') + 1))));
            each(o, "routes", a -> b.addRoute(a.substring(0, a.indexOf('/')), Integer.parseInt(a.substring(a.indexOf('/') + 1))));
            each(o, "dns", b::addDnsServer);
            // An app that was removed in the meantime must not stop the others.
            each(o, "include", p -> { try { b.addAllowedApplication(p); } catch (PackageManager.NameNotFoundException gone) { State.log("not installed: " + p); } });
            each(o, "exclude", p -> { try { b.addDisallowedApplication(p); } catch (PackageManager.NameNotFoundException gone) { State.log("not installed: " + p); } });
            // The rest of the traffic goes on as before, IPv6 too, which Android would block otherwise.
            if ("dns".equals(State.mode)) { b.allowFamily(OsConstants.AF_INET); b.allowFamily(OsConstants.AF_INET6); }
            Network n = Networks.get(RahaService.this).current();
            if (n != null) b.setUnderlyingNetworks(new Network[]{n});
            b.setConfigureIntent(PendingIntent.getActivity(RahaService.this, 0, new Intent(RahaService.this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE));
            ParcelFileDescriptor fd = b.establish();
            if (fd == null) throw new IOException(Lang.t("اجازه‌ی VPN داده نشده؛ برنامه را باز کن و دوباره وصل شو.", "The VPN is not allowed yet; open the app and connect again."));
            tun = fd;
            return fd.getFd();
        }
        // Without a tunnel of its own there is nothing to keep out of, and Android would refuse.
        @Override public void protect(int fd) throws Exception { if (!State.mode.equals("proxy") && !RahaService.this.protect(fd)) throw new IOException("protect failed"); }
        @Override public String networks() throws Exception { return Networks.get(RahaService.this).json(); }
        @Override public String lookup(String network, String name) throws Exception { return Networks.get(RahaService.this).lookup("ip4".equals(network), name); }
        @Override public void log(String line) { State.log(line); }
    }

    private interface Each { void of(String s) throws Exception; }
    private static void each(JSONObject o, String key, Each f) throws Exception {
        JSONArray a = o.optJSONArray(key);
        for (int i = 0; a != null && i < a.length(); i++) f.of(a.getString(i));
    }
}
