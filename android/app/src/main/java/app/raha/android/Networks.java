package app.raha.android;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;

/** Follows the phone's real network (Wi-Fi, mobile), the one under the VPN. */
final class Networks {
    private static Networks one;

    static synchronized Networks get(Context c) {
        if (one == null) one = new Networks(c.getApplicationContext());
        return one;
    }

    private final ConnectivityManager cm;
    private volatile Network current;
    volatile Runnable onChange;

    private Networks(Context c) {
        cm = c.getSystemService(ConnectivityManager.class);
        ConnectivityManager.NetworkCallback cb = new ConnectivityManager.NetworkCallback() {
            @Override public void onAvailable(Network n) { set(n); }
            @Override public void onLinkPropertiesChanged(Network n, LinkProperties p) { set(n); }
            @Override public void onLost(Network n) { if (n.equals(current)) set(null); }
        };
        // Such a request never matches a VPN, so this one cannot answer with our own tunnel.
        NetworkRequest r = new NetworkRequest.Builder().addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                .addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_RESTRICTED).build();
        Handler h = new Handler(Looper.getMainLooper());
        if (Build.VERSION.SDK_INT >= 31) cm.registerBestMatchingNetworkCallback(r, cb, h);
        else if (Build.VERSION.SDK_INT >= 26) cm.requestNetwork(r, cb, h);
        else cm.requestNetwork(r, cb);
        current = first();
    }

    private void set(Network n) {
        current = n;
        Runnable f = onChange;
        if (f != null) f.run();
    }

    /** Until Android reports: the active network, unless that is a VPN. */
    private Network first() {
        Network a = cm.getActiveNetwork();
        if (real(a)) return a;
        for (Network n : cm.getAllNetworks()) if (real(n)) return n;
        return null;
    }

    private boolean real(Network n) {
        NetworkCapabilities c = n == null ? null : cm.getNetworkCapabilities(n);
        return c != null && c.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN) && c.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
    }

    Network current() { return current; }

    String json() throws JSONException {
        Network now = current;
        int index = -1;
        JSONArray list = new JSONArray();
        for (Network n : cm.getAllNetworks()) {
            NetworkCapabilities c = cm.getNetworkCapabilities(n);
            LinkProperties p = cm.getLinkProperties(n);
            if (c == null || p == null || p.getInterfaceName() == null || !c.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)) continue;
            NetworkInterface i;
            int mtu;
            try {
                i = NetworkInterface.getByName(p.getInterfaceName());
                if (i == null) continue;
                mtu = i.getMTU();
            } catch (IOException e) { continue; }
            JSONArray addresses = new JSONArray();
            for (LinkAddress a : p.getLinkAddresses()) addresses.put(plain(a.getAddress()) + "/" + a.getPrefixLength());
            JSONArray dns = new JSONArray();
            for (InetAddress a : p.getDnsServers()) dns.put(plain(a));
            if (n.equals(now)) index = i.getIndex();
            list.put(new JSONObject().put("index", i.getIndex()).put("mtu", mtu).put("name", i.getName()).put("addresses", addresses).put("dns", dns)
                    .put("type", c.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ? "wifi" : c.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) ? "cellular"
                            : c.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) ? "ethernet" : "other")
                    .put("metered", !c.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)));
        }
        return new JSONObject().put("default", index).put("list", list).toString();
    }

    private static String plain(InetAddress a) {
        String s = a.getHostAddress();
        int zone = s == null ? -1 : s.indexOf('%');
        return zone < 0 ? s : s.substring(0, zone);
    }

    /** By the phone's own DNS, private DNS included, outside the tunnel. */
    String lookup(boolean v4, String name) throws IOException {
        Network n = current;
        if (n == null) throw new IOException("no network");
        StringBuilder out = new StringBuilder();
        for (InetAddress a : n.getAllByName(name)) if (a instanceof Inet4Address == v4) out.append(plain(a)).append('\n');
        return out.toString();
    }
}
