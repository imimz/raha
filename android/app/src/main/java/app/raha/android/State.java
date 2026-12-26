package app.raha.android;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayDeque;
import java.util.concurrent.CopyOnWriteArrayList;

/** What the VPN is doing right now. One process, so the window, the tile and the service all read it here. */
final class State {
    interface Listener { void on(String type, Object value); }

    static final CopyOnWriteArrayList<Listener> listeners = new CopyOnWriteArrayList<>();
    private static final ArrayDeque<String> lines = new ArrayDeque<>();

    static volatile String status = "off"; // off | connecting | on | error
    static volatile String error = "";
    static volatile String warning = "";
    static volatile String name = "";
    static volatile String mode = "tun";
    static volatile int proxyPort; // 0 = none
    static volatile long since;
    static volatile int delay = -1;

    static JSONObject json() {
        try {
            return new JSONObject().put("status", status).put("error", error).put("warning", warning).put("name", name)
                    .put("mode", mode).put("since", since).put("delay", delay);
        } catch (JSONException e) { throw new IllegalStateException(e); }
    }

    static void push(String type, Object value) { for (Listener l : listeners) l.on(type, value); }

    static void log(String line) {
        synchronized (lines) {
            lines.add(line);
            while (lines.size() > 800) lines.remove();
        }
    }

    static String logs() { synchronized (lines) { return String.join("\n", lines); } }

    static boolean active() { return status.equals("on") || status.equals("connecting"); }
}
