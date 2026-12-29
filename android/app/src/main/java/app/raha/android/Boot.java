package app.raha.android;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

import org.json.JSONException;
import org.json.JSONObject;

/** After the phone starts, or after an update, the VPN comes back if the user asked for that. */
public final class Boot extends BroadcastReceiver {
    static final String LOOK = "app.raha.android.LOOK"; // see Disguise.alarm

    @Override public void onReceive(Context c, Intent i) {
        Disguise.clean(c);
        boolean boot = Intent.ACTION_BOOT_COMPLETED.equals(i.getAction());
        if (!boot && !Intent.ACTION_MY_PACKAGE_REPLACED.equals(i.getAction())) return;
        try {
            JSONObject run = new JSONObject(Files.text(Files.run(c)));
            boolean want = boot ? run.optBoolean("boot") : c.getSharedPreferences("vpn", Context.MODE_PRIVATE).getBoolean("wanted", false);
            if (want && RahaService.allowed(c)) RahaService.start(c);
        } catch (JSONException nothingToStart) { /* never set up */ }
    }
}
