package app.raha.android;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import android.os.Process;

/** Ends the app and opens it again, for a new sing-box. Runs in the process ":side", because the one it ends is the app's. */
public final class Restart extends Activity {
    /** @param connect whether to connect again afterwards; not in the intent of the window, which any app could send */
    static void go(Context c, boolean connect) {
        c.getSharedPreferences("cores", MODE_PRIVATE).edit().putLong("connect", connect ? System.currentTimeMillis() : 0).commit();
        c.startActivity(new Intent(c, Restart.class).putExtra("pid", Process.myPid()).addFlags(Intent.FLAG_ACTIVITY_NO_ANIMATION));
    }

    /** Once, and only right after. */
    static boolean wantsConnection(Context c) {
        long at = c.getSharedPreferences("cores", MODE_PRIVATE).getLong("connect", 0);
        if (at == 0) return false;
        c.getSharedPreferences("cores", MODE_PRIVATE).edit().remove("connect").commit();
        return Math.abs(System.currentTimeMillis() - at) < 60_000;
    }

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        int pid = getIntent().getIntExtra("pid", 0);
        if (pid > 0 && saved == null) {
            Process.killProcess(pid);
            startActivity(new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK | Intent.FLAG_ACTIVITY_NO_ANIMATION));
        }
        finish();
    }
}
