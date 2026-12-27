package app.raha.android;

import android.app.PendingIntent;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.service.quicksettings.TileService;

/** The switch in the phone's quick settings. */
public final class Tile extends TileService {
    static void refresh(Context c) {
        try { requestListeningState(c, new ComponentName(c, Tile.class)); } catch (Exception ignored) { /* the tile is not in use */ }
    }

    private static SharedPreferences kept(Context c) { return c.getSharedPreferences("tile", MODE_PRIVATE); }
    /** Whether the user has it among the buttons, as far as Android has told. */
    static boolean isAdded(Context c) { return kept(c).getBoolean("added", false); }
    static void added(Context c, boolean yes) { kept(c).edit().putBoolean("added", yes).apply(); }
    static boolean wasOffered(Context c) { return kept(c).getBoolean("offered", false); }
    static void offered(Context c) { kept(c).edit().putBoolean("offered", true).apply(); }

    @Override public void onTileAdded() { added(this, true); }
    @Override public void onTileRemoved() { added(this, false); }

    @Override public void onStartListening() {
        android.service.quicksettings.Tile t = getQsTile();
        if (t == null) return;
        Lang.load(this);
        t.setLabel(Lang.t("رها", "Raha"));
        t.setState(State.active() ? android.service.quicksettings.Tile.STATE_ACTIVE : android.service.quicksettings.Tile.STATE_INACTIVE);
        if (Build.VERSION.SDK_INT >= 29) t.setSubtitle(State.active() ? State.name : Lang.t("خاموش", "Off"));
        t.updateTile();
    }

    @Override public void onClick() {
        if (State.active()) { RahaService.stop(this); return; }
        // Without the permission or a server only the window can help; there it goes on by itself.
        if (Files.run(this).length() > 0 && RahaService.allowed(this)) { RahaService.start(this); return; }
        MainActivity.wish = true;
        Intent i = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        if (Build.VERSION.SDK_INT >= 34) startActivityAndCollapse(PendingIntent.getActivity(this, 2, i, PendingIntent.FLAG_IMMUTABLE));
        else startActivityAndCollapse(i);
    }
}
