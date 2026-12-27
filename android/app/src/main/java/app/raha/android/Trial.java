package app.raha.android;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.os.Process;

import org.json.JSONObject;

import java.io.File;
import java.io.InputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;

import app.raha.core.Box;
import app.raha.core.Core;

/** Loads a new sing-box for the first time, in the process ":side", and lets it carry one small page. Asked by Cores.java only. */
public final class Trial extends ContentProvider {
    @Override public Bundle call(String method, String arg, Bundle extras) {
        Bundle out = new Bundle();
        if (method.equals("pid")) { out.putInt("pid", Process.myPid()); return out; }
        if (!method.equals("box")) return null;
        Context c = getContext();
        try {
            System.setProperty("raha.box", arg);
            out.putString("version", Core.version());
            go.Seq.setContext(c.getApplicationContext());
            Core.setup(new File(c.getCacheDir(), "trial").getPath(), c.getCacheDir().getPath());
            String config = Cores.current(c, "config");
            if (!config.isEmpty()) try { Core.check(config); } catch (Exception e) { out.putString("config", String.valueOf(e.getMessage())); }
            carry(c);
        } catch (Throwable e) { out.putString("error", String.valueOf(e.getMessage() == null ? e : e.getMessage())); }
        return out;
    }

    private static void carry(Context c) throws Exception {
        int port;
        try (ServerSocket free = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))) { port = free.getLocalPort(); }
        try (ServerSocket page = new ServerSocket(0, 5, InetAddress.getByName("127.0.0.1"))) {
            Thread t = new Thread(() -> {
                try (Socket s = page.accept(); InputStream in = s.getInputStream()) {
                    in.read(new byte[2000]);
                    s.getOutputStream().write("HTTP/1.1 200 OK\r\nContent-Length: 4\r\nConnection: close\r\n\r\nraha".getBytes(StandardCharsets.US_ASCII));
                } catch (Exception closed) { /* the answer below is what counts */ }
            }, "page");
            t.start();
            Box b = Core.start(new JSONObject("{'log':{'level':'error'},'inbounds':[{'type':'mixed','tag':'in','listen':'127.0.0.1','listen_port':" + port + "}],"
                    + "'outbounds':[{'type':'direct','tag':'direct'}],'route':{'auto_detect_interface':true}}").toString(), new Outside(c));
            try {
                if (!"raha".equals(b.get("in", "", "http://127.0.0.1:" + page.getLocalPort() + "/", 8000))) throw new Exception("nothing came through");
            } finally { b.close(); }
        }
    }

    @Override public boolean onCreate() { return true; }
    @Override public Cursor query(Uri u, String[] a, String b, String[] d, String e) { return null; }
    @Override public String getType(Uri u) { return null; }
    @Override public Uri insert(Uri u, ContentValues v) { return null; }
    @Override public int delete(Uri u, String s, String[] a) { return 0; }
    @Override public int update(Uri u, ContentValues v, String s, String[] a) { return 0; }
}
