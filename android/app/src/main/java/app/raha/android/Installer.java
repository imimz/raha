package app.raha.android;

import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInstaller;
import android.os.Build;

import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;

/** Brings a new version of Raha from its release page: download, compare the checksum, hand it to Android's installer. */
final class Installer {
    private static volatile boolean stop;

    static void cancel() { stop = true; }

    /** @param sha256 as published beside the file; anything else is thrown away */
    static void run(Context c, String url, long size, String sha256) throws Exception {
        // A test build may also take its update from the computer the emulator runs on.
        boolean test = (c.getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0 && url.startsWith("http://10.0.2.2:");
        if (!test && !url.startsWith("https://github.com/imimz/raha/releases/")) throw new IOException(Lang.t("نشانی نامعتبر", "The address is not valid"));
        stop = false;
        File f = new File(c.getCacheDir(), "update.apk");
        MessageDigest hash = MessageDigest.getInstance("SHA-256");
        HttpURLConnection h = Bridge.open(new URL(url));
        try {
            h.setConnectTimeout(20000);
            h.setReadTimeout(30000);
            if (h.getResponseCode() != 200) throw new IOException(Lang.t("دانلود ناموفق بود (کد ", "The download failed (code ") + h.getResponseCode() + ")");
            try (InputStream in = h.getInputStream(); OutputStream out = new FileOutputStream(f)) {
                byte[] b = new byte[65536];
                long got = 0, told = 0;
                for (int n; (n = in.read(b)) > 0; ) {
                    if (stop) throw new IOException(Lang.t("لغو شد", "Cancelled"));
                    out.write(b, 0, n);
                    hash.update(b, 0, n);
                    got += n;
                    if (got > 400L << 20) throw new IOException(Lang.t("فایل بیش از اندازه بزرگ است", "The file is too large"));
                    if (System.currentTimeMillis() - told > 300) {
                        told = System.currentTimeMillis();
                        State.push("download", new JSONObject().put("got", got).put("size", size > 0 ? size : h.getContentLengthLong()));
                    }
                }
            }
            StringBuilder hex = new StringBuilder();
            for (byte x : hash.digest()) hex.append(String.format("%02x", x));
            if (!hex.toString().equalsIgnoreCase(sha256)) throw new IOException(Lang.t("فایل دانلودشده سالم نیست؛ نصب نشد", "The downloaded file is damaged; it was not installed"));
            install(c, f); // the app is ended while it is replaced; Boot brings the VPN back if it was on
        } finally {
            h.disconnect();
            f.delete();
        }
    }

    private static void install(Context c, File f) throws IOException {
        PackageInstaller pi = c.getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams p = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        p.setAppPackageName(c.getPackageName());
        int id = pi.createSession(p);
        try (PackageInstaller.Session s = pi.openSession(id)) {
            try (InputStream in = new FileInputStream(f); OutputStream out = s.openWrite("raha", 0, f.length())) {
                byte[] b = new byte[65536];
                for (int n; (n = in.read(b)) > 0; ) out.write(b, 0, n);
                s.fsync(out);
            }
            Intent i = new Intent(c, Result.class);
            int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
            s.commit(PendingIntent.getBroadcast(c, id, i, flags).getIntentSender());
        }
    }

    public static final class Result extends BroadcastReceiver {
        @Override public void onReceive(Context c, Intent i) {
            int status = i.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
            if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
                Intent ask = i.getParcelableExtra(Intent.EXTRA_INTENT);
                if (ask != null) c.startActivity(ask.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            } else if (status != PackageInstaller.STATUS_SUCCESS) {
                State.push("installFailed", status == PackageInstaller.STATUS_FAILURE_ABORTED ? "" : String.valueOf(i.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)));
            }
        }
    }
}
