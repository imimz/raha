package app.raha.android;

import android.content.Context;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.File;
import java.io.IOException;
import java.io.InputStreamReader;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.List;

import app.raha.core.Box;
import app.raha.core.Core;
import app.raha.core.Host;

/**
 * One sing-box, with an Xray beside it when a server needs one. The configuration comes ready from the window
 * (web/logic.js); only what differs from start to start is filled in here: "@p0", "@p1"… are free ports, "@secret" is a password.
 */
final class Runner {
    static final String USER = "raha";
    private static final SecureRandom random = new SecureRandom();
    private static boolean ready;

    final JSONObject run;
    private final Context context;
    private volatile Box core;
    private volatile Process xray;
    private volatile boolean closed;
    /** Called when Xray ends by itself. */
    volatile Runnable onDeath;

    Runner(Context c, JSONObject run) { context = c; this.run = run; }

    static synchronized void setup(Context c) throws Exception {
        if (ready) return;
        Cores.load(c);
        go.Seq.setContext(c.getApplicationContext());
        Core.setup(Files.work(c).getPath(), c.getCacheDir().getPath());
        ready = true;
    }

    private static List<Integer> freePorts(int n) throws IOException {
        List<ServerSocket> held = new ArrayList<>();
        List<Integer> out = new ArrayList<>();
        try {
            while (out.size() < n) {
                ServerSocket s = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"));
                held.add(s);
                out.add(s.getLocalPort());
            }
        } finally { for (ServerSocket s : held) s.close(); }
        return out;
    }

    static String secret() {
        byte[] b = new byte[16];
        random.nextBytes(b);
        StringBuilder s = new StringBuilder();
        for (byte x : b) s.append(String.format("%02x", x));
        return s.toString();
    }

    void start(Host host) throws Exception {
        setup(context);
        String secret = secret();
        List<Integer> ports = freePorts(run.optInt("ports", 0));
        String config = fill(run.getString("config"), ports, secret);
        String xrayConfig = fill(run.optString("xray", ""), ports, secret);
        try {
            if (!xrayConfig.isEmpty()) startXray(xrayConfig, ports.get(ports.size() - 1));
            Cores.carefully(context, () -> core = Core.start(config, host));
        } catch (Exception e) {
            stop();
            throw e;
        }
        if (closed) stop();
    }

    private static String fill(String config, List<Integer> ports, String secret) {
        for (int i = 0; i < ports.size(); i++) config = config.replace("\"@p" + i + "\"", String.valueOf(ports.get(i)));
        return config.replace("@secret", secret);
    }

    /** Filled in as well, but only to be read, not started. */
    static String sample(String config) { return config.replaceAll("\"@p(\\d+)\"", "2$1").replace("@secret", secret()); }

    /** @param port the last of its local ports; once it answers, all do */
    private void startXray(String config, int port) throws Exception {
        File own = Cores.own(context, Cores.XRAY);
        try { startXray(own, config, port); } catch (Exception e) {
            if (own == null || closed) throw e;
            // A downloaded one that does not start, while the one in the app does, is not used again.
            State.log("xray: " + e.getMessage());
            Process p = xray;
            if (p != null) p.destroy();
            startXray(null, config, port);
            Cores.drop(context, Cores.XRAY, true);
            State.push("coreBack", "xray");
        }
    }

    private void startXray(File own, String config, int port) throws Exception {
        Process p = new ProcessBuilder(Cores.command(own, context, "run", "-c", "stdin:")).directory(Files.work(context)).redirectErrorStream(true).start();
        xray = p;
        // By its standard input: the servers' keys do not have to lie in one more file.
        p.getOutputStream().write(config.getBytes(StandardCharsets.UTF_8));
        p.getOutputStream().close();
        StringBuilder first = new StringBuilder();
        new Thread(() -> {
            try (BufferedReader r = new BufferedReader(new InputStreamReader(p.getInputStream(), StandardCharsets.UTF_8))) {
                for (String line; (line = r.readLine()) != null; ) {
                    State.log(line);
                    synchronized (first) { if (first.length() < 2000) first.append(line).append('\n'); }
                }
            } catch (IOException ignored) { /* it ended */ }
            Runnable f = onDeath;
            if (!closed && xray == p && core != null && f != null) f.run();
        }, "xray").start();
        for (int i = 0; i < 100; i++) {
            if (closed) throw new IOException("closed");
            try (Socket s = new Socket()) {
                s.connect(new InetSocketAddress("127.0.0.1", port), 200);
                return;
            } catch (IOException e) { Thread.sleep(50); }
            try {
                p.exitValue();
                synchronized (first) { throw new IOException(Lang.t("هسته‌ی Xray بالا نیامد: ", "The Xray core did not start: ") + first.toString().trim()); }
            } catch (IllegalThreadStateException stillRunning) { /* wait on */ }
        }
        throw new IOException(Lang.t("هسته‌ی Xray بالا نیامد", "The Xray core did not start"));
    }

    void stop() {
        closed = true;
        Box c = core;
        core = null;
        if (c != null) try { c.close(); } catch (Exception e) { State.log("closing: " + e.getMessage()); }
        Process p = xray;
        xray = null;
        if (p != null) p.destroy();
    }

    Box core() { return core; }

    int delay(String inbound, String user, int timeout) {
        Box c = core;
        return c == null ? -1 : c.delay(inbound, user, run.optString("testUrl", "https://www.gstatic.com/generate_204"), timeout);
    }

    JSONObject traffic() throws JSONException {
        Box c = core;
        return new JSONObject(c == null ? "{}" : c.traffic());
    }
}
