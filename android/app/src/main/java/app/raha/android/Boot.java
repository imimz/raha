package app.raha.android;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.net.VpnService;

import org.json.JSONException;
import org.json.JSONObject;

/** After the phone starts, or after an update, the VPN comes back if the user asked for that. */
public final class Boot extends BroadcastReceiver {
    @Override public void onReceive(Context c, Intent i) {
        boolean boot = Intent.ACTION_BOOT_COMPLETED.equals(i.getAction());
        if (!boot && !Intent.ACTION_MY_PACKAGE_REPLACED.equals(i.getAction())) return;
        try {
            JSONObject run = new JSONObject(Files.text(Files.run(c)));
            boolean want = boot ? run.optBoolean("boot") : c.getSharedPreferences("vpn", Context.MODE_PRIVATE).getBoolean("wanted", false);
            if (want && VpnService.prepare(c) == null) RahaService.start(c);
        } catch (JSONException nothingToStart) { /* never set up */ }
    }
}
