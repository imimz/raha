package app.raha.android;

import android.app.PendingIntent;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.net.VpnService;
import android.os.Build;
import android.service.quicksettings.TileService;

/** The switch in the phone's quick settings. */
public final class Tile extends TileService {
    static void refresh(Context c) {
        try { requestListeningState(c, new ComponentName(c, Tile.class)); } catch (Exception ignored) { /* the tile is not in use */ }
    }

    @Override public void onStartListening() {
        android.service.quicksettings.Tile t = getQsTile();
        if (t == null) return;
        t.setState(State.active() ? android.service.quicksettings.Tile.STATE_ACTIVE : android.service.quicksettings.Tile.STATE_INACTIVE);
        if (Build.VERSION.SDK_INT >= 29) t.setSubtitle(State.active() ? State.name : "خاموش");
        t.updateTile();
    }

    @Override public void onClick() {
        if (State.active()) { RahaService.stop(this); return; }
        // Without the permission or a server only the window can help.
        if (VpnService.prepare(this) == null && Files.run(this).length() > 0) { RahaService.start(this); return; }
        Intent i = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        if (Build.VERSION.SDK_INT >= 34) startActivityAndCollapse(PendingIntent.getActivity(this, 2, i, PendingIntent.FLAG_IMMUTABLE));
        else startActivityAndCollapse(i);
    }
}
