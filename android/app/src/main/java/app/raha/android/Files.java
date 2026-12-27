package app.raha.android;

import android.content.Context;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;

/** The app's own folder: data.json (written by the window), run.json (what to start), and the rule files. */
final class Files {
    static File data(Context c) { return new File(c.getFilesDir(), "data.json"); }
    /** Ready for the service, so that it can start without the window: from the tile, at boot, as always-on VPN. */
    static File run(Context c) { return new File(c.getFilesDir(), "run.json"); }
    static File rules(Context c) { return new File(c.getFilesDir(), "rules"); }
    static File work(Context c) { return new File(c.getFilesDir(), "work"); }

    static byte[] read(InputStream in, long max) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] b = new byte[65536];
        for (int n; (n = in.read(b)) > 0; ) {
            if (out.size() + n > max) throw new IOException(Lang.t("پاسخ سرور بیش از اندازه بزرگ است", "The server’s answer is too large"));
            out.write(b, 0, n);
        }
        return out.toByteArray();
    }

    static String text(File f) {
        try (InputStream in = new FileInputStream(f)) {
            return new String(read(in, 64 << 20), StandardCharsets.UTF_8);
        } catch (IOException e) { return ""; }
    }

    /** Never leaves half a file behind, even if the phone turns off in the middle. */
    static synchronized void write(File f, byte[] content) throws IOException {
        File parent = f.getParentFile();
        if (parent != null) parent.mkdirs();
        File next = new File(f.getPath() + ".new");
        try (FileOutputStream out = new FileOutputStream(next)) {
            out.write(content);
            out.getFD().sync();
        }
        if (!next.renameTo(f)) throw new IOException(Lang.t("نوشتن فایل ممکن نشد", "The file could not be written"));
    }

    static void write(File f, String s) throws IOException { write(f, s.getBytes(StandardCharsets.UTF_8)); }
}
