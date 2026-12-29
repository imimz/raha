package app.raha.android;

import android.app.AlarmManager;
import android.app.AppOpsManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.location.Location;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.PowerManager;
import android.os.Process;
import android.os.SystemClock;
import android.provider.Settings;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.HashSet;
import java.util.Set;
import java.util.TimeZone;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * "Incognito": while the VPN is on, the phone says it is where the server is. The user has to choose Raha as the app for mock
 * locations once, in the developer options. The clock is beyond an app's reach; its settings are only opened for the user.
 * On Windows this is src/lib/disguise.js.
 */
final class Disguise implements Runnable {
    private static final String[] PROVIDERS = Build.VERSION.SDK_INT >= 31
            ? new String[]{LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER, LocationManager.FUSED_PROVIDER}
            : new String[]{LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER};
    private static final int LOW_POWER = 1, FINE = 1; // of Criteria, and of ProviderProperties later on
    private static final Pattern IP = Pattern.compile("(?m)^ip=(\\S+)$"), LOC = Pattern.compile("(?m)^loc=([A-Z]{2})$");

    private static final Set<String> added = new HashSet<>();
    private static volatile Disguise now;
    private static volatile JSONObject place; // {country, city, zone, lat, lon}
    private static volatile boolean shown;    // whether the phone is told so
    private static String placeIp = "";

    private final Context context;
    private final Runner runner;
    private final JSONObject wish; // {trace, sites, countries}, see web/logic.js

    private Disguise(Context c, Runner r, JSONObject wish) { context = c.getApplicationContext(); runner = r; this.wish = wish; }

    private static SharedPreferences memory(Context c) { return c.getSharedPreferences("disguise", Context.MODE_PRIVATE); }

    /** @param wish null = the user does not want it. An earlier place stays until the new one is known, so that a reconnect does not show the real one. */
    static synchronized void follow(Context c, Runner r, JSONObject wish) {
        if (wish == null) { stop(c); return; }
        if (now != null && now.runner == r) return;
        now = new Disguise(c, r, wish);
        new Thread(now, "disguise").start();
    }

    static synchronized void stop(Context c) {
        boolean was = now != null || place != null;
        now = null;
        place = null;
        placeIp = "";
        remove(c);
        if (was) State.push("disguise", info(c));
    }

    /** What a process that was killed left behind; Android keeps it up otherwise. */
    static synchronized void clean(Context c) { if (now == null && memory(c).getBoolean("mocking", false)) remove(c); }

    /** An alarm that finds the location still changed though the process was killed; the VPN is gone then, and nobody else would put it back. */
    private static PendingIntent alarm(Context c) {
        return PendingIntent.getBroadcast(c, 4, new Intent(c, Boot.class).setAction(Boot.LOOK), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    private static void remove(Context c) {
        shown = false;
        if (!memory(c).getBoolean("mocking", false)) return;
        LocationManager m = c.getSystemService(LocationManager.class);
        for (String p : PROVIDERS) try { m.removeTestProvider(p); } catch (SecurityException | IllegalArgumentException gone) { /* no longer ours */ }
        added.clear();
        memory(c).edit().remove("mocking").apply();
        c.getSystemService(AlarmManager.class).cancel(alarm(c));
    }

    static boolean allowed(Context c) {
        AppOpsManager m = c.getSystemService(AppOpsManager.class);
        int is = Build.VERSION.SDK_INT >= 29 ? m.unsafeCheckOpNoThrow(AppOpsManager.OPSTR_MOCK_LOCATION, Process.myUid(), c.getPackageName())
                : m.checkOpNoThrow(AppOpsManager.OPSTR_MOCK_LOCATION, Process.myUid(), c.getPackageName());
        return is == AppOpsManager.MODE_ALLOWED;
    }

    /** For the window: allowed, dev (the developer options are there), on, country, city, zone, clock (as at the server), away (still set to a server's zone: the zone from before). */
    static JSONObject info(Context c) {
        JSONObject p = place;
        TimeZone here = TimeZone.getDefault();
        long t = System.currentTimeMillis();
        try {
            JSONObject out = new JSONObject().put("allowed", allowed(c)).put("dev", Settings.Global.getInt(c.getContentResolver(), Settings.Global.DEVELOPMENT_SETTINGS_ENABLED, 0) == 1).put("on", p != null && shown);
            if (p != null) return out.put("country", p.getString("country")).put("city", p.getString("city")).put("zone", p.getString("zone")).put("clock", TimeZone.getTimeZone(p.getString("zone")).getOffset(t) == here.getOffset(t));
            String before = memory(c).getString("zone", "");
            if (now != null || before.isEmpty()) return out;
            if (TimeZone.getTimeZone(before).getOffset(t) == here.getOffset(t)) memory(c).edit().remove("zone").apply(); else out.put("away", before);
            return out;
        } catch (JSONException e) { throw new IllegalStateException(e); }
    }

    /** The developer options, at the line in question; where they are hidden still, the page with the build number. */
    static Intent settings(Context c) {
        if (Settings.Global.getInt(c.getContentResolver(), Settings.Global.DEVELOPMENT_SETTINGS_ENABLED, 0) != 1) return new Intent(Settings.ACTION_DEVICE_INFO_SETTINGS);
        Bundle line = new Bundle();
        line.putString(":settings:fragment_args_key", "mock_location_app");
        return new Intent(Settings.ACTION_APPLICATION_DEVELOPMENT_SETTINGS).putExtra(":settings:fragment_args_key", "mock_location_app").putExtra(":settings:show_fragment_args", line);
    }

    /** Afterwards the zone is the user's own business again. */
    static Intent clock(Context c) {
        if (now == null) memory(c).edit().remove("zone").apply();
        return new Intent(Settings.ACTION_DATE_SETTINGS);
    }

    @Override public void run() {
        PowerManager power = context.getSystemService(PowerManager.class);
        long ask = 0;
        String said = "";
        try {
            while (now == this) {
                if (SystemClock.elapsedRealtime() >= ask) ask = SystemClock.elapsedRealtime() + (look() ? 180_000 : 20_000);
                String news = tell();
                if (now != this) return;
                if (!news.equals(said)) { said = news; State.push("disguise", info(context)); }
                // With the screen off few apps ask, and each time wakes the phone a little.
                Thread.sleep(power.isInteractive() ? 1000 : 5000);
            }
        } catch (InterruptedException ended) { /* never asked for */ }
    }

    /** Where the server is; again now and then, as "automatic" may have moved on to another one. */
    private boolean look() {
        String trace = ask(wish.optString("trace"));
        Matcher ip = IP.matcher(trace), loc = LOC.matcher(trace);
        String at = ip.find() ? ip.group(1) : "";
        if (place != null && !at.isEmpty() && at.equals(placeIp)) return true;
        JSONObject found = null;
        JSONArray sites = wish.optJSONArray("sites");
        for (int i = 0; found == null && sites != null && i < sites.length(); i++) found = read(ask(sites.optString(i)));
        if (found == null && loc.find()) found = byCountry(loc.group(1), "", "", Double.NaN, Double.NaN);
        if (found == null) return false;
        synchronized (Disguise.class) {
            if (now != this) return true;
            place = found;
            placeIp = at;
            if (!memory(context).contains("zone")) memory(context).edit().putString("zone", TimeZone.getDefault().getID()).apply();
        }
        return true;
    }

    private String ask(String url) {
        app.raha.core.Box c = runner.core();
        if (c == null || now != this) return "";
        try { return c.get("probe-in", Runner.USER, url, 8000); } catch (Exception noAnswer) { return ""; }
    }

    /** The two sites name things differently. */
    private JSONObject read(String text) {
        try {
            JSONObject j = new JSONObject(text);
            JSONObject zone = j.optJSONObject("timezone");
            String[] at = j.optString("loc").split(",");
            double lat = at.length == 2 ? Double.parseDouble(at[0]) : j.optDouble("latitude"), lon = at.length == 2 ? Double.parseDouble(at[1]) : j.optDouble("longitude");
            return byCountry(j.has("country_code") ? j.optString("country_code") : j.optString("country"), j.optString("city"), zone != null ? zone.optString("id") : j.optString("timezone"), lat, lon);
        } catch (JSONException | NumberFormatException other) { return null; }
    }

    /** Whatever is missing or makes no sense comes from the list: the country's main time zone and a place in it. */
    private JSONObject byCountry(String country, String city, String zone, double lat, double lon) {
        JSONObject all = wish.optJSONObject("countries");
        JSONArray main = all == null ? null : all.optJSONArray(country);
        if (main == null) return null;
        boolean real = Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && (lat != 0 || lon != 0);
        boolean known = zone.contains("/") && TimeZone.getTimeZone(zone).getID().equals(zone);
        try {
            return new JSONObject().put("country", country).put("city", city.length() > 60 ? "" : city).put("zone", known ? zone : main.getString(0))
                    .put("lat", real ? lat : main.getDouble(1)).put("lon", real ? lon : main.getDouble(2));
        } catch (JSONException e) { return null; }
    }

    /** Tells the phone where it is. @return changes when there is something new to show in the window */
    private String tell() {
        synchronized (Disguise.class) {
            JSONObject p = place;
            if (now != this || p == null) return "";
            boolean may = allowed(context);
            if (!may) { added.clear(); shown = false; }
            else {
                LocationManager m = context.getSystemService(LocationManager.class);
                if (added.isEmpty()) {
                    memory(context).edit().putBoolean("mocking", true).commit();
                    long quarter = AlarmManager.INTERVAL_FIFTEEN_MINUTES;
                    context.getSystemService(AlarmManager.class).setInexactRepeating(AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + quarter, quarter, alarm(context));
                }
                boolean any = false;
                for (String name : PROVIDERS) try {
                    if (!added.contains(name)) {
                        try { m.removeTestProvider(name); } catch (IllegalArgumentException none) { /* as it should be */ }
                        m.addTestProvider(name, false, false, false, false, true, true, true, LOW_POWER, FINE);
                        m.setTestProviderEnabled(name, true);
                        added.add(name);
                    }
                    Location l = new Location(name);
                    l.setLatitude(p.optDouble("lat"));
                    l.setLongitude(p.optDouble("lon"));
                    l.setAccuracy(15);
                    l.setAltitude(0);
                    l.setSpeed(0);
                    l.setBearing(0);
                    l.setTime(System.currentTimeMillis());
                    l.setElapsedRealtimeNanos(SystemClock.elapsedRealtimeNanos());
                    m.setTestProviderLocation(name, l);
                    any = true;
                } catch (SecurityException | IllegalArgumentException e) {
                    if (added.remove(name)) State.log("location " + name + ": " + e.getMessage());
                }
                shown = any;
            }
            return p + " " + may + shown + TimeZone.getDefault().getID();
        }
    }
}
