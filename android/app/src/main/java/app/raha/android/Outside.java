package app.raha.android;

import android.content.Context;

import java.io.IOException;

import app.raha.core.Host;

/** The phone for a core that runs beside the VPN, for a test: it gets no tunnel. */
class Outside implements Host {
    private final Context c;
    Outside(Context c) { this.c = c; }
    @Override public int openTun(String o) throws Exception { throw new IOException("no tunnel in a test"); }
    @Override public void protect(int fd) throws Exception { RahaService.keepOut(fd); }
    @Override public String networks() throws Exception { return Networks.get(c).json(); }
    @Override public String lookup(String network, String name) throws Exception { return Networks.get(c).lookup("ip4".equals(network), name); }
    @Override public void log(String line) { /* a dead server is not worth a line */ }
}
