package app.raha.android;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.LocaleList;

import java.util.Locale;
import java.util.TimeZone;

/** The language of Raha, for the page and for what Android shows: the notification, the button and errors. The page's texts are in src/lib/lang. */
final class Lang {
    private static volatile boolean english;

    private static SharedPreferences kept(Context c) { return c.getSharedPreferences("lang", Context.MODE_PRIVATE); }

    /** Until 1.14 there was only Persian; whoever comes from there keeps it. Otherwise the phone tells, once. */
    static String load(Context c) {
        String l = kept(c).getString("lang", null);
        if (l == null) { l = Files.text(Files.data(c)).isEmpty() ? guess() : "fa"; set(c, l); }
        english = !l.equals("fa");
        return l;
    }

    static void set(Context c, String l) {
        kept(c).edit().putString("lang", l).apply();
        english = !l.equals("fa");
    }

    private static String guess() {
        if (TimeZone.getDefault().getID().equals("Asia/Tehran")) return "fa";
        LocaleList all = LocaleList.getDefault();
        for (int i = 0; i < all.size(); i++) {
            Locale l = all.get(i);
            if (l.getLanguage().equals("fa") || l.getCountry().equals("IR")) return "fa";
        }
        return "en";
    }

    static String t(String persian, String other) { return english ? other : persian; }
}
