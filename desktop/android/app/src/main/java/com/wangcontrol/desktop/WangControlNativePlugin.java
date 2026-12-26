package com.wangcontrol.desktop;

import android.app.Activity;
import android.app.DownloadManager;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.net.ConnectivityManager;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.net.Uri;
import android.net.http.SslError;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.provider.Settings;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.webkit.CookieManager;
import android.webkit.HttpAuthHandler;
import android.webkit.SslErrorHandler;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.webkit.WebViewDatabase;
import android.widget.FrameLayout;
import androidx.annotation.NonNull;
import androidx.core.content.FileProvider;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Enumeration;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONArray;
import org.json.JSONObject;

@CapacitorPlugin(name = "WangControlNative")
public class WangControlNativePlugin extends Plugin {

    private static final String DEFAULT_GITHUB_REPO = "wwintj/wangcontrol";
    private static final String FALLBACK_VERSION = "1.6.48";
    private static final String VAULT_PREFS = "wangcontrol_vault_secrets";
    private static final String KEYSTORE_ALIAS = "wangcontrol_vault_aes_key";

    private static final Set<String> KIWIVM_ALLOWED_ENDPOINTS = new HashSet<>(
        Arrays.asList(
            "getLiveServiceInfo",
            "getServiceInfo",
            "start",
            "stop",
            "restart",
            "kill",
            "snapshot/list",
            "snapshot/create",
            "snapshot/restore",
            "snapshot/delete",
            "snapshot/toggleSticky",
            "migrate/getLocations",
            "migrate/start"
        )
    );

    private final ExecutorService ioPool = Executors.newCachedThreadPool();
    private final ExecutorService tunnelWritePool = Executors.newSingleThreadExecutor();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    private volatile boolean isImmersive = false;
    private ConnectivityManager.NetworkCallback networkCallback;
    private String lastNetTransportSig = "";
    private Runnable pendingNetworkNotify;

    private final AtomicInteger nextDownloadId = new AtomicInteger(1);
    private final ConcurrentHashMap<Integer, DownloadHandle> downloads = new ConcurrentHashMap<>();

    private static volatile WangControlNativePlugin activeInstance;

    private final AtomicInteger nextTunnelStreamId = new AtomicInteger(1);
    private final ConcurrentHashMap<String, TunnelServerEntry> tunnelServers = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<Integer, TunnelStreamEntry> tunnelStreams = new ConcurrentHashMap<>();

    private final AtomicInteger nextWebuiAuthSeq = new AtomicInteger(1);
    private final ConcurrentHashMap<String, PendingWebuiAuth> pendingWebuiAuths = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, AuthAttemptRecord> recentWebuiAuthAttempts = new ConcurrentHashMap<>();

    private static final Pattern LOOPBACK_WEB_URL = Pattern.compile("^https?://127\\.0\\.0\\.1:\\d+(/|$)", Pattern.CASE_INSENSITIVE);
    private static final Pattern LOOPBACK_HTTPS_URL = Pattern.compile("^https://127\\.0\\.0\\.1:\\d+(/|$)", Pattern.CASE_INSENSITIVE);
    private final ConcurrentHashMap<String, EmbeddedWebEntry> embeddedWebViews = new ConcurrentHashMap<>();

    private static final class EmbeddedWebEntry {
        final WebView webView;
        String currentHomeUrl = "";

        EmbeddedWebEntry(WebView webView) {
            this.webView = webView;
        }
    }

    private static final class LocalSubnet {
        final String iface;
        final String ip;
        final String prefix3;
        final String broadcast;

        LocalSubnet(String iface, String ip, String prefix3, String broadcast) {
            this.iface = iface;
            this.ip = ip;
            this.prefix3 = prefix3;
            this.broadcast = broadcast;
        }
    }

    private static final class DownloadHandle {
        final OutputStream out;
        final Uri mediaUri;
        final File legacyFile;
        final String displayPath;

        DownloadHandle(OutputStream out, Uri mediaUri, File legacyFile, String displayPath) {
            this.out = out;
            this.mediaUri = mediaUri;
            this.legacyFile = legacyFile;
            this.displayPath = displayPath;
        }
    }

    private static final class PendingWebuiAuth {
        final HttpAuthHandler handler;
        final String storageKey;
        final String fallbackStorageKey;
        final String attemptKey;

        PendingWebuiAuth(
            HttpAuthHandler handler,
            String storageKey,
            String fallbackStorageKey,
            String attemptKey
        ) {
            this.handler = handler;
            this.storageKey = storageKey;
            this.fallbackStorageKey = fallbackStorageKey;
            this.attemptKey = attemptKey;
        }
    }

    private static final class AuthAttemptRecord {
        final long atMs;
        final boolean usedSaved;
        final String username;

        AuthAttemptRecord(long atMs, boolean usedSaved, String username) {
            this.atMs = atMs;
            this.usedSaved = usedSaved;
            this.username = username;
        }
    }

    private static final class TunnelServerEntry {
        final String ruleId;
        final String target;
        final ServerSocket server;
        final int localPort;
        final String proto;
        final boolean rewriteHost;
        final long createdAtMs;
        volatile boolean stopped = false;

        TunnelServerEntry(
            String ruleId,
            String target,
            ServerSocket server,
            int localPort,
            String proto,
            boolean rewriteHost
        ) {
            this.ruleId = ruleId;
            this.target = target;
            this.server = server;
            this.localPort = localPort;
            this.proto = proto;
            this.rewriteHost = rewriteHost;
            this.createdAtMs = System.currentTimeMillis();
        }
    }

    private static final class TunnelStreamEntry {
        final int streamId;
        final String ruleId;
        final Socket socket;
        final boolean rewriteHttp;
        final String remoteHost;
        final String target;
        final int localPort;
        final CountDownLatch readyLatch = new CountDownLatch(1);
        volatile boolean readyOk = false;
        volatile boolean closed = false;
        boolean resHeadDone = false;
        ByteArrayOutputStream resHeadBuf;

        TunnelStreamEntry(
            int streamId,
            String ruleId,
            Socket socket,
            boolean rewriteHttp,
            String remoteHost,
            String target,
            int localPort
        ) {
            this.streamId = streamId;
            this.ruleId = ruleId;
            this.socket = socket;
            this.rewriteHttp = rewriteHttp;
            this.remoteHost = remoteHost;
            this.target = target;
            this.localPort = localPort;
        }
    }

    @Override
    public void load() {
        super.load();
        activeInstance = this;
        registerNetworkMonitor();
    }

    @Override
    protected void handleOnDestroy() {
        super.handleOnDestroy();
        if (activeInstance == this) {
            activeInstance = null;
        }
        for (String reqId : new ArrayList<>(pendingWebuiAuths.keySet())) {
            PendingWebuiAuth p = pendingWebuiAuths.remove(reqId);
            if (p != null) {
                mainHandler.post(() -> {
                    try {
                        p.handler.cancel();
                    } catch (Exception ignored) {}
                });
            }
        }
        for (String webKey : new ArrayList<>(embeddedWebViews.keySet())) {
            EmbeddedWebEntry entry = embeddedWebViews.remove(webKey);
            if (entry != null) {
                mainHandler.post(() -> destroyEmbeddedWebView(entry.webView));
            }
        }
        unregisterNetworkMonitor();
        for (String ruleId : new ArrayList<>(tunnelServers.keySet())) {
            stopTunnelRuleInternal(ruleId);
        }
        for (Integer id : new ArrayList<>(downloads.keySet())) {
            DownloadHandle h = downloads.remove(id);
            if (h != null) {
                try {
                    h.out.close();
                } catch (Exception ignored) {}
            }
        }
        ioPool.shutdownNow();
        tunnelWritePool.shutdownNow();
    }

    // =========================================================================
    // System Info & Network Monitor
    // =========================================================================

    private void registerNetworkMonitor() {
        try {
            Context ctx = getContext();
            if (ctx == null) return;
            ConnectivityManager cm = (ConnectivityManager) ctx.getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return;
            lastNetTransportSig = computeNetworkTransportSig(cm);
            NetworkRequest req = new NetworkRequest.Builder()
                .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                .build();
            networkCallback = new ConnectivityManager.NetworkCallback() {
                @Override
                public void onAvailable(@NonNull Network network) {
                    scheduleNetworkChanged(cm);
                }

                @Override
                public void onLost(@NonNull Network network) {
                    scheduleNetworkChanged(cm);
                }

                @Override
                public void onCapabilitiesChanged(@NonNull Network network, @NonNull NetworkCapabilities caps) {
                    String sig = computeNetworkTransportSig(cm);
                    if (!sig.equals(lastNetTransportSig)) {
                        lastNetTransportSig = sig;
                        scheduleNetworkChanged(cm);
                    }
                }
            };
            cm.registerNetworkCallback(req, networkCallback);
        } catch (Exception ignored) {
            // Non-fatal on restricted ROMs
        }
    }

    private void unregisterNetworkMonitor() {
        try {
            if (pendingNetworkNotify != null) {
                mainHandler.removeCallbacks(pendingNetworkNotify);
                pendingNetworkNotify = null;
            }
            Context ctx = getContext();
            if (ctx != null && networkCallback != null) {
                ConnectivityManager cm = (ConnectivityManager) ctx.getSystemService(Context.CONNECTIVITY_SERVICE);
                if (cm != null) {
                    cm.unregisterNetworkCallback(networkCallback);
                }
            }
            networkCallback = null;
        } catch (Exception ignored) {}
    }

    private void scheduleNetworkChanged(ConnectivityManager cm) {
        lastNetTransportSig = computeNetworkTransportSig(cm);
        if (pendingNetworkNotify != null) {
            mainHandler.removeCallbacks(pendingNetworkNotify);
        }
        pendingNetworkNotify = () -> {
            pendingNetworkNotify = null;
            notifyListeners("networkChanged", new JSObject());
        };
        mainHandler.postDelayed(pendingNetworkNotify, 600);
    }

    private String computeNetworkTransportSig(ConnectivityManager cm) {
        try {
            Network active = cm.getActiveNetwork();
            if (active == null) return "none";
            NetworkCapabilities caps = cm.getNetworkCapabilities(active);
            LinkProperties lp = cm.getLinkProperties(active);
            String iface = lp != null && lp.getInterfaceName() != null ? lp.getInterfaceName() : "";
            String transport = "other";
            if (caps != null) {
                if (caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) transport = "eth";
                else if (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) transport = "wifi";
                else if (caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) transport = "cell";
            }
            return transport + ":" + iface;
        } catch (Exception e) {
            return "unknown";
        }
    }

    private String getAppVersionName() {
        try {
            Context ctx = getContext();
            if (ctx != null) {
                PackageInfo pi = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0);
                if (pi != null && pi.versionName != null && !pi.versionName.trim().isEmpty()) {
                    return pi.versionName.trim();
                }
            }
        } catch (Exception ignored) {}
        return FALLBACK_VERSION;
    }

    @PluginMethod
    public void getVersion(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("version", getAppVersionName());
        call.resolve(ret);
    }

    @PluginMethod
    public void getHostname(PluginCall call) {
        String manu = Build.MANUFACTURER != null ? Build.MANUFACTURER.trim() : "";
        String model = Build.MODEL != null ? Build.MODEL.trim() : "";
        String name;
        if (model.isEmpty()) {
            name = manu.isEmpty() ? "Android" : manu;
        } else if (!manu.isEmpty() && !model.toLowerCase(Locale.ROOT).startsWith(manu.toLowerCase(Locale.ROOT))) {
            name = manu.substring(0, 1).toUpperCase(Locale.ROOT) + manu.substring(1) + " " + model;
        } else {
            name = model;
        }
        JSObject ret = new JSObject();
        ret.put("hostname", name);
        call.resolve(ret);
    }

    // =========================================================================
    // LAN Discovery & Medium Probing
    // =========================================================================

    private static boolean isVirtualInterfaceName(String name) {
        if (name == null || name.isEmpty()) return true;
        String low = name.toLowerCase(Locale.ROOT);
        return (
            low.equals("lo") ||
            low.startsWith("tun") ||
            low.startsWith("utun") ||
            low.startsWith("tap") ||
            low.startsWith("dummy") ||
            low.startsWith("docker") ||
            low.startsWith("veth") ||
            low.startsWith("br-") ||
            low.startsWith("virbr") ||
            low.startsWith("rmnet") ||
            low.startsWith("ccmni") ||
            low.startsWith("p2p") ||
            low.startsWith("ipsec") ||
            low.contains("tailscale") ||
            low.contains("zerotier") ||
            low.contains("clash") ||
            low.contains("mihomo")
        );
    }

    private static boolean isPrivateIPv4(String ipStr) {
        if (ipStr == null) return false;
        String[] parts = ipStr.trim().split("\\.");
        if (parts.length != 4) return false;
        int[] n = new int[4];
        try {
            for (int i = 0; i < 4; i++) {
                n[i] = Integer.parseInt(parts[i]);
                if (n[i] < 0 || n[i] > 255) return false;
            }
        } catch (NumberFormatException e) {
            return false;
        }
        if (n[0] == 169 && n[1] == 254) return false;
        if (n[0] == 198 && (n[1] == 18 || n[1] == 19)) return false;
        return n[0] == 10 || (n[0] == 172 && n[1] >= 16 && n[1] <= 31) || (n[0] == 192 && n[1] == 168);
    }

    private List<LocalSubnet> getRealLANSubnets() {
        List<LocalSubnet> out = new ArrayList<>();
        Set<String> seenPrefix = new HashSet<>();
        try {
            Enumeration<NetworkInterface> ifaces = NetworkInterface.getNetworkInterfaces();
            if (ifaces == null) return out;
            List<NetworkInterface> list = Collections.list(ifaces);
            list.sort((a, b) -> {
                int pa = ifacePriority(a.getName());
                int pb = ifacePriority(b.getName());
                return pa != pb ? Integer.compare(pa, pb) : a.getName().compareTo(b.getName());
            });
            for (NetworkInterface nif : list) {
                try {
                    if (!nif.isUp() || nif.isLoopback() || isVirtualInterfaceName(nif.getName())) continue;
                    for (InterfaceAddress ia : nif.getInterfaceAddresses()) {
                        InetAddress addr = ia.getAddress();
                        if (!(addr instanceof Inet4Address)) continue;
                        String ip = addr.getHostAddress();
                        if (ip == null || !isPrivateIPv4(ip)) continue;
                        String[] p = ip.split("\\.");
                        if (p.length != 4) continue;
                        String prefix3 = p[0] + "." + p[1] + "." + p[2];
                        if (!seenPrefix.add(prefix3)) continue;
                        String bcast = prefix3 + ".255";
                        InetAddress ba = ia.getBroadcast();
                        if (ba instanceof Inet4Address && ba.getHostAddress() != null) {
                            bcast = ba.getHostAddress();
                        }
                        out.add(new LocalSubnet(nif.getName(), ip, prefix3, bcast));
                    }
                } catch (Exception ignored) {}
            }
        } catch (Exception ignored) {}
        return out;
    }

    private static int ifacePriority(String name) {
        if (name == null) return 9;
        String low = name.toLowerCase(Locale.ROOT);
        if (low.equals("eth0") || low.equals("wlan0")) return 0;
        if (low.startsWith("eth") || low.startsWith("wlan") || low.startsWith("en")) return 1;
        return 2;
    }

    private JSONObject probeAgentHttp(String ip, int port, int timeoutMs) {
        HttpURLConnection conn = null;
        try {
            URL url = new URL("http://" + ip + ":" + port + "/health");
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(timeoutMs);
            conn.setReadTimeout(timeoutMs);
            conn.setUseCaches(false);
            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) return null;
            String body = readStreamUtf8(conn.getInputStream(), 256 * 1024);
            JSONObject dev = new JSONObject(body);
            String id = dev.optString("id", "");
            if (id.isEmpty()) return null;
            JSONArray ips = dev.optJSONArray("lan_ips");
            JSONArray nextIps = new JSONArray();
            nextIps.put(ip);
            if (ips != null) {
                for (int i = 0; i < ips.length(); i++) {
                    String s = ips.optString(i, "");
                    if (!s.isEmpty() && !s.equals(ip)) nextIps.put(s);
                }
            }
            dev.put("lan_ips", nextIps);
            dev.put("online", true);
            return dev;
        } catch (Exception ignored) {
            return null;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private void udpBroadcastDiscover(
        List<LocalSubnet> subnets,
        ConcurrentHashMap<String, JSONObject> found,
        int timeoutMs
    ) {
        WifiManager.MulticastLock mLock = null;
        DatagramSocket sock = null;
        try {
            Context ctx = getContext();
            if (ctx != null) {
                WifiManager wm = (WifiManager) ctx.getApplicationContext().getSystemService(Context.WIFI_SERVICE);
                if (wm != null) {
                    mLock = wm.createMulticastLock("wangcontrol_lan_discover");
                    mLock.setReferenceCounted(false);
                    mLock.acquire();
                }
            }
            sock = new DatagramSocket(0);
            sock.setBroadcast(true);
            sock.setSoTimeout(250);

            Set<String> targets = new HashSet<>();
            targets.add("255.255.255.255");
            for (LocalSubnet s : subnets) {
                targets.add(s.broadcast);
            }

            byte[][] payloads = new byte[][] {
                "WANGCONTROL_DISCOVER".getBytes(StandardCharsets.UTF_8),
                "TIMCONTROL_DISCOVER".getBytes(StandardCharsets.UTF_8),
            };

            long start = System.currentTimeMillis();
            sendBeacons(sock, targets, payloads);
            boolean sentSecond = false;
            byte[] buf = new byte[8192];

            while (System.currentTimeMillis() - start < timeoutMs) {
                if (!sentSecond && System.currentTimeMillis() - start >= 350) {
                    sentSecond = true;
                    sendBeacons(sock, targets, payloads);
                }
                try {
                    DatagramPacket pkt = new DatagramPacket(buf, buf.length);
                    sock.receive(pkt);
                    String text = new String(pkt.getData(), pkt.getOffset(), pkt.getLength(), StandardCharsets.UTF_8);
                    JSONObject dev = new JSONObject(text);
                    String id = dev.optString("id", "");
                    if (!id.isEmpty()) {
                        String fromIp = pkt.getAddress() != null ? pkt.getAddress().getHostAddress() : "";
                        if (fromIp != null && !fromIp.isEmpty()) {
                            JSONArray ips = dev.optJSONArray("lan_ips");
                            JSONArray nextIps = new JSONArray();
                            nextIps.put(fromIp);
                            if (ips != null) {
                                for (int i = 0; i < ips.length(); i++) {
                                    String s = ips.optString(i, "");
                                    if (!s.isEmpty() && !s.equals(fromIp)) nextIps.put(s);
                                }
                            }
                            dev.put("lan_ips", nextIps);
                        }
                        dev.put("online", true);
                        found.put(id, dev);
                    }
                } catch (SocketTimeoutException ignored) {
                    // loop until timeoutMs
                } catch (Exception ignored) {
                    // malformed packet
                }
            }
        } catch (Exception ignored) {
            // ignore discovery failure
        } finally {
            if (sock != null) {
                try {
                    sock.close();
                } catch (Exception ignored) {}
            }
            if (mLock != null && mLock.isHeld()) {
                try {
                    mLock.release();
                } catch (Exception ignored) {}
            }
        }
    }

    private void sendBeacons(DatagramSocket sock, Set<String> targets, byte[][] payloads) {
        for (String t : targets) {
            try {
                InetAddress dst = InetAddress.getByName(t);
                for (byte[] p : payloads) {
                    try {
                        sock.send(new DatagramPacket(p, p.length, dst, 17891));
                    } catch (Exception ignored) {}
                }
            } catch (Exception ignored) {}
        }
    }

    @PluginMethod
    public void discoverLAN(PluginCall call) {
        final JSArray knownArr = call.getArray("knownTargets");
        ioPool.execute(() -> {
            List<LocalSubnet> subnets = getRealLANSubnets();
            ConcurrentHashMap<String, JSONObject> found = new ConcurrentHashMap<>();

            List<String[]> knownTargets = new ArrayList<>();
            Set<String> seenKnown = new HashSet<>();
            if (knownArr != null) {
                for (int i = 0; i < knownArr.length(); i++) {
                    JSONObject obj = knownArr.optJSONObject(i);
                    if (obj == null) continue;
                    String ip = obj.optString("ip", "").trim();
                    int port = obj.optInt("port", 17890);
                    if (port <= 0 || port > 65535) port = 17890;
                    if (!ip.isEmpty() && isPrivateIPv4(ip) && seenKnown.add(ip + ":" + port)) {
                        knownTargets.add(new String[] { ip, String.valueOf(port) });
                    }
                }
            }

            CountDownLatch phaseLatch = new CountDownLatch(3);

            // 1. UDP Broadcast Discovery
            ioPool.execute(() -> {
                try {
                    udpBroadcastDiscover(subnets, found, 1300);
                } finally {
                    phaseLatch.countDown();
                }
            });

            // 2. Direct HTTP /health check of known relay-reported LAN IPs
            ioPool.execute(() -> {
                ExecutorService knownPool = Executors.newFixedThreadPool(Math.max(1, Math.min(16, knownTargets.size())));
                try {
                    CountDownLatch kl = new CountDownLatch(knownTargets.size());
                    for (String[] pair : knownTargets) {
                        final String ip = pair[0];
                        final int port = Integer.parseInt(pair[1]);
                        knownPool.execute(() -> {
                            try {
                                JSONObject dev = probeAgentHttp(ip, port, 750);
                                if (dev != null) found.put(dev.optString("id"), dev);
                            } finally {
                                kl.countDown();
                            }
                        });
                    }
                    kl.await(2000, TimeUnit.MILLISECONDS);
                } catch (Exception ignored) {
                } finally {
                    knownPool.shutdownNow();
                    phaseLatch.countDown();
                }
            });

            // 3. Parallel /24 HTTP sweep (up to 2 subnets)
            ioPool.execute(() -> {
                List<String> targets = new ArrayList<>();
                int maxSubnets = Math.min(2, subnets.size());
                for (int s = 0; s < maxSubnets; s++) {
                    String prefix = subnets.get(s).prefix3;
                    for (int h = 1; h <= 254; h++) {
                        targets.add(prefix + "." + h);
                    }
                }
                if (!targets.isEmpty()) {
                    ExecutorService sweepPool = Executors.newFixedThreadPool(48);
                    try {
                        CountDownLatch sl = new CountDownLatch(targets.size());
                        for (String ip : targets) {
                            sweepPool.execute(() -> {
                                try {
                                    JSONObject dev = probeAgentHttp(ip, 17890, 420);
                                    if (dev != null) found.put(dev.optString("id"), dev);
                                } finally {
                                    sl.countDown();
                                }
                            });
                        }
                        sl.await(3200, TimeUnit.MILLISECONDS);
                    } catch (Exception ignored) {
                    } finally {
                        sweepPool.shutdownNow();
                    }
                }
                phaseLatch.countDown();
            });

            try {
                phaseLatch.await(4000, TimeUnit.MILLISECONDS);
            } catch (InterruptedException ignored) {}

            JSArray devicesArr = new JSArray();
            for (JSONObject dev : found.values()) {
                devicesArr.put(dev);
            }
            JSArray subnetsArr = new JSArray();
            for (LocalSubnet s : subnets) {
                subnetsArr.put(s.prefix3 + ".0/24");
            }
            JSObject ret = new JSObject();
            ret.put("devices", devicesArr);
            ret.put("subnets", subnetsArr);
            call.resolve(ret);
        });
    }

    private JSObject detectLocalLanMediumInfo() {
        String medium = "unknown";
        String iface = "";
        String portName = "";
        try {
            Context ctx = getContext();
            if (ctx != null) {
                ConnectivityManager cm = (ConnectivityManager) ctx.getSystemService(Context.CONNECTIVITY_SERVICE);
                if (cm != null) {
                    Network active = cm.getActiveNetwork();
                    if (active != null) {
                        NetworkCapabilities caps = cm.getNetworkCapabilities(active);
                        LinkProperties lp = cm.getLinkProperties(active);
                        if (lp != null && lp.getInterfaceName() != null) {
                            iface = lp.getInterfaceName();
                        }
                        if (caps != null) {
                            if (caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) {
                                medium = "ethernet";
                                portName = "Ethernet";
                            } else if (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) {
                                medium = "wifi";
                                portName = "Wi-Fi";
                            }
                        }
                    }
                }
            }
            if ("unknown".equals(medium) && !iface.isEmpty()) {
                String low = iface.toLowerCase(Locale.ROOT);
                if (low.startsWith("wlan") || low.startsWith("wl")) {
                    medium = "wifi";
                    portName = "Wi-Fi";
                } else if (low.startsWith("eth")) {
                    medium = "ethernet";
                    portName = "Ethernet";
                }
            }
        } catch (Exception ignored) {}

        JSObject info = new JSObject();
        info.put("medium", medium);
        info.put("iface", iface);
        info.put("portName", portName.isEmpty() ? iface : portName);
        return info;
    }

    @PluginMethod
    public void getLanMedium(PluginCall call) {
        call.resolve(detectLocalLanMediumInfo());
    }

    @PluginMethod
    public void probeLanHost(PluginCall call) {
        final String ip = call.getString("ip", "").trim();
        final int port = clampPort(call.getInt("port", 17890));
        final int timeoutMs = Math.max(400, Math.min(5000, call.getInt("timeoutMs", 1800)));

        ioPool.execute(() -> {
            JSObject med = detectLocalLanMediumInfo();
            JSObject ret = new JSObject();
            ret.put("localMedium", med.optString("medium", "unknown"));
            ret.put("localIface", med.optString("iface", ""));
            ret.put("localPortName", med.optString("portName", ""));

            if (ip.isEmpty()) {
                ret.put("reachable", false);
                ret.put("rttMs", JSONObject.NULL);
                ret.put("exactMs", JSONObject.NULL);
                call.resolve(ret);
                return;
            }

            Double rawMs = null;
            Socket sock = new Socket();
            try {
                long t0 = System.nanoTime();
                sock.connect(new InetSocketAddress(ip, port), timeoutMs);
                long t1 = System.nanoTime();
                rawMs = (t1 - t0) / 1_000_000.0;
            } catch (Exception ignored) {
                rawMs = null;
            } finally {
                try {
                    sock.close();
                } catch (Exception ignored) {}
            }

            if (rawMs == null) {
                ret.put("reachable", false);
                ret.put("rttMs", JSONObject.NULL);
                ret.put("exactMs", JSONObject.NULL);
                call.resolve(ret);
                return;
            }

            ret.put("reachable", true);
            ret.put("rttMs", Math.max(1L, Math.round(rawMs)));
            ret.put("exactMs", Math.round(rawMs * 10.0) / 10.0);

            JSONObject health = probeAgentHttp(ip, port, timeoutMs);
            if (health != null && health.has("telemetry") && !health.isNull("telemetry")) {
                ret.put("telemetry", health.opt("telemetry"));
            }
            call.resolve(ret);
        });
    }

    // =========================================================================
    // Clipboard
    // =========================================================================

    @PluginMethod
    public void readClipboard(PluginCall call) {
        Activity act = getActivity();
        if (act == null) {
            JSObject ret = new JSObject();
            ret.put("text", "");
            call.resolve(ret);
            return;
        }
        act.runOnUiThread(() -> {
            String text = "";
            try {
                ClipboardManager cm = (ClipboardManager) act.getSystemService(Context.CLIPBOARD_SERVICE);
                if (cm != null && cm.hasPrimaryClip()) {
                    ClipData clip = cm.getPrimaryClip();
                    if (clip != null && clip.getItemCount() > 0) {
                        CharSequence cs = clip.getItemAt(0).coerceToText(act);
                        if (cs != null) text = cs.toString();
                    }
                }
            } catch (Exception ignored) {}
            JSObject ret = new JSObject();
            ret.put("text", text);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void writeClipboard(PluginCall call) {
        final String text = call.getString("text", "");
        Activity act = getActivity();
        if (act == null) {
            call.resolve();
            return;
        }
        act.runOnUiThread(() -> {
            try {
                ClipboardManager cm = (ClipboardManager) act.getSystemService(Context.CLIPBOARD_SERVICE);
                if (cm != null) {
                    cm.setPrimaryClip(ClipData.newPlainText("WANG Control", text));
                }
            } catch (Exception ignored) {}
            call.resolve();
        });
    }

    // =========================================================================
    // Streaming Downloads -> Downloads/WangControl/
    // =========================================================================

    private static String sanitizeRelSubDir(String subDir) {
        if (subDir == null) return "";
        String[] segs = subDir.replace('\\', '/').split("/");
        StringBuilder sb = new StringBuilder();
        for (String seg : segs) {
            String s = seg.trim();
            if (s.isEmpty() || ".".equals(s) || "..".equals(s)) continue;
            if ("WangControl".equalsIgnoreCase(s) && sb.length() == 0) continue;
            if (sb.length() > 0) sb.append('/');
            sb.append(s.replaceAll("[<>:\"|?*]", "_"));
        }
        return sb.toString();
    }

    private static String sanitizeFileName(String fileName) {
        String s = fileName == null ? "" : fileName.trim();
        int slash = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
        if (slash >= 0) s = s.substring(slash + 1);
        s = s.replaceAll("[<>:\"|?*]", "_");
        return s.isEmpty() ? ("download_" + System.currentTimeMillis()) : s;
    }

    @PluginMethod
    public void dlMkdir(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void dlOpen(PluginCall call) {
        final String fileName = sanitizeFileName(call.getString("fileName", ""));
        final String cleanSub = sanitizeRelSubDir(call.getString("subDir", ""));
        ioPool.execute(() -> {
            JSObject ret = new JSObject();
            try {
                Context ctx = getContext();
                if (ctx == null) {
                    ret.put("ok", false);
                    ret.put("error", "Context unavailable");
                    call.resolve(ret);
                    return;
                }
                int id = nextDownloadId.getAndIncrement();
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    String relPath = Environment.DIRECTORY_DOWNLOADS + "/WangControl" +
                        (cleanSub.isEmpty() ? "" : "/" + cleanSub);
                    ContentValues cv = new ContentValues();
                    cv.put(MediaStore.Downloads.DISPLAY_NAME, fileName);
                    cv.put(MediaStore.Downloads.RELATIVE_PATH, relPath);
                    cv.put(MediaStore.Downloads.IS_PENDING, 1);
                    ContentResolver resolver = ctx.getContentResolver();
                    Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv);
                    if (uri == null) {
                        ret.put("ok", false);
                        ret.put("error", "无法创建下载文件");
                        call.resolve(ret);
                        return;
                    }
                    OutputStream os = resolver.openOutputStream(uri, "w");
                    if (os == null) {
                        resolver.delete(uri, null, null);
                        ret.put("ok", false);
                        ret.put("error", "无法打开下载输出流");
                        call.resolve(ret);
                        return;
                    }
                    String disp = relPath + "/" + fileName;
                    downloads.put(id, new DownloadHandle(os, uri, null, disp));
                    ret.put("ok", true);
                    ret.put("id", id);
                    ret.put("path", disp);
                    call.resolve(ret);
                } else {
                    File base = ctx.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                    if (base == null) base = ctx.getCacheDir();
                    File dir = cleanSub.isEmpty()
                        ? new File(base, "WangControl")
                        : new File(new File(base, "WangControl"), cleanSub);
                    if (!dir.exists() && !dir.mkdirs()) {
                        ret.put("ok", false);
                        ret.put("error", "无法创建下载目录");
                        call.resolve(ret);
                        return;
                    }
                    File outFile = new File(dir, fileName);
                    OutputStream os = new FileOutputStream(outFile);
                    downloads.put(id, new DownloadHandle(os, null, outFile, outFile.getAbsolutePath()));
                    ret.put("ok", true);
                    ret.put("id", id);
                    ret.put("path", outFile.getAbsolutePath());
                    call.resolve(ret);
                }
            } catch (Exception e) {
                ret.put("ok", false);
                ret.put("error", e.getMessage() != null ? e.getMessage() : "创建下载文件失败");
                call.resolve(ret);
            }
        });
    }

    @PluginMethod
    public void dlWrite(PluginCall call) {
        final int id = call.getInt("id", -1);
        final String b64 = call.getString("dataBase64", "");
        ioPool.execute(() -> {
            JSObject ret = new JSObject();
            DownloadHandle h = downloads.get(id);
            if (h == null) {
                ret.put("ok", false);
                ret.put("error", "下载句柄已关闭");
                call.resolve(ret);
                return;
            }
            try {
                byte[] bytes = Base64.decode(b64, Base64.DEFAULT);
                synchronized (h) {
                    h.out.write(bytes);
                }
                ret.put("ok", true);
                call.resolve(ret);
            } catch (Exception e) {
                ret.put("ok", false);
                ret.put("error", e.getMessage() != null ? e.getMessage() : "写入失败");
                call.resolve(ret);
            }
        });
    }

    @PluginMethod
    public void dlClose(PluginCall call) {
        final int id = call.getInt("id", -1);
        final boolean abort = Boolean.TRUE.equals(call.getBoolean("abort", false));
        ioPool.execute(() -> {
            DownloadHandle h = downloads.remove(id);
            if (h != null) {
                synchronized (h) {
                    try {
                        h.out.flush();
                    } catch (Exception ignored) {}
                    try {
                        h.out.close();
                    } catch (Exception ignored) {}
                }
                try {
                    Context ctx = getContext();
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && h.mediaUri != null && ctx != null) {
                        ContentResolver resolver = ctx.getContentResolver();
                        if (abort) {
                            resolver.delete(h.mediaUri, null, null);
                        } else {
                            ContentValues cv = new ContentValues();
                            cv.put(MediaStore.Downloads.IS_PENDING, 0);
                            resolver.update(h.mediaUri, cv, null, null);
                        }
                    } else if (abort && h.legacyFile != null && h.legacyFile.exists()) {
                        //noinspection ResultOfMethodCallIgnored
                        h.legacyFile.delete();
                    }
                } catch (Exception ignored) {}
            }
            JSObject ret = new JSObject();
            ret.put("ok", true);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void dlReveal(PluginCall call) {
        try {
            Context ctx = getContext();
            if (ctx != null) {
                Intent intent = new Intent(DownloadManager.ACTION_VIEW_DOWNLOADS);
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(intent);
            }
        } catch (Exception ignored) {}
        call.resolve();
    }

    // =========================================================================
    // Local 127.0.0.1 TCP Port-Forwarding (LAN WebUI / UNRAID / OpenWrt Tunnels)
    // =========================================================================

    private void stopTunnelRuleInternal(String ruleId) {
        if (ruleId == null || ruleId.isEmpty()) return;
        TunnelServerEntry srv = tunnelServers.remove(ruleId);
        if (srv != null) {
            srv.stopped = true;
            try {
                srv.server.close();
            } catch (Exception ignored) {}
        }
        for (Map.Entry<Integer, TunnelStreamEntry> e : tunnelStreams.entrySet()) {
            TunnelStreamEntry st = e.getValue();
            if (ruleId.equals(st.ruleId)) {
                tunnelStreams.remove(e.getKey());
                st.closed = true;
                st.readyLatch.countDown();
                try {
                    st.socket.close();
                } catch (Exception ignored) {}
            }
        }
    }

    private static String formatRemoteHostHeader(String target, String proto) {
        String clean = target != null ? target.trim() : "";
        if ("http".equalsIgnoreCase(proto) && clean.endsWith(":80") && clean.indexOf(':') == clean.lastIndexOf(':')) {
            return clean.substring(0, clean.length() - 3);
        }
        if ("https".equalsIgnoreCase(proto) && clean.endsWith(":443") && clean.indexOf(':') == clean.lastIndexOf(':')) {
            return clean.substring(0, clean.length() - 4);
        }
        return clean;
    }

    private static int indexOfHeaderEnd(byte[] data, int len) {
        for (int i = 0; i + 3 < len; i++) {
            if (data[i] == '\r' && data[i + 1] == '\n' && data[i + 2] == '\r' && data[i + 3] == '\n') {
                return i;
            }
        }
        return -1;
    }

    private static byte[] rewriteHttp1RequestBytes(byte[] raw, String remoteHost, int localPort) {
        int sep = indexOfHeaderEnd(raw, raw.length);
        if (sep < 0) return raw;
        String head = new String(raw, 0, sep, StandardCharsets.ISO_8859_1);
        String[] lines = head.split("\r\n", -1);
        if (lines.length == 0 || !lines[0].matches("(?i)^(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS)\\s+\\S+\\s+HTTP/1\\.[01]$")) {
            return raw;
        }
        Pattern loOrigin = Pattern.compile("(?i)^https?://127\\.0\\.0\\.1:" + localPort + "(?=[/?#]|$)");
        boolean isUpgrade = false;
        boolean hasHost = false;
        boolean hasConn = false;
        List<String> out = new ArrayList<>(lines.length + 2);
        out.add(lines[0]);
        for (int i = 1; i < lines.length; i++) {
            String line = lines[i];
            int colon = line.indexOf(':');
            if (colon <= 0) {
                out.add(line);
                continue;
            }
            String name = line.substring(0, colon).trim().toLowerCase(Locale.ROOT);
            String val = line.substring(colon + 1).trim();
            if ("upgrade".equals(name)) {
                isUpgrade = true;
                out.add(line);
            } else if ("host".equals(name)) {
                out.add("Host: " + remoteHost);
                hasHost = true;
            } else if ("origin".equals(name)) {
                out.add("Origin: " + loOrigin.matcher(val).replaceFirst("http://" + remoteHost));
            } else if ("referer".equals(name)) {
                out.add("Referer: " + loOrigin.matcher(val).replaceFirst("http://" + remoteHost));
            } else if ("connection".equals(name)) {
                hasConn = true;
                out.add(line);
            } else {
                out.add(line);
            }
        }
        if (!hasHost) {
            out.add(1, "Host: " + remoteHost);
        }
        if (!isUpgrade) {
            if (hasConn) {
                for (int i = 1; i < out.size(); i++) {
                    String line = out.get(i);
                    int colon = line.indexOf(':');
                    if (colon > 0 && "connection".equalsIgnoreCase(line.substring(0, colon).trim())) {
                        out.set(i, "Connection: close");
                    }
                }
            } else {
                out.add("Connection: close");
            }
        }
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < out.size(); i++) {
            if (i > 0) sb.append("\r\n");
            sb.append(out.get(i));
        }
        sb.append("\r\n\r\n");
        byte[] newHead = sb.toString().getBytes(StandardCharsets.ISO_8859_1);
        int bodyOffset = sep + 4;
        if (bodyOffset >= raw.length) return newHead;
        byte[] combined = new byte[newHead.length + (raw.length - bodyOffset)];
        System.arraycopy(newHead, 0, combined, 0, newHead.length);
        System.arraycopy(raw, bodyOffset, combined, newHead.length, raw.length - bodyOffset);
        return combined;
    }

    private static byte[] rewriteHttp1ResponseBytes(byte[] raw, String remoteHost, String target, int localPort) {
        int sep = indexOfHeaderEnd(raw, raw.length);
        if (sep < 0) return raw;
        String head = new String(raw, 0, sep, StandardCharsets.ISO_8859_1);
        String[] lines = head.split("\r\n", -1);
        if (lines.length == 0 || !lines[0].matches("(?i)^HTTP/1\\.[01]\\s+\\d{3}.*$")) {
            return raw;
        }
        String p1 = Pattern.quote(remoteHost);
        String p2 = target != null && !target.equals(remoteHost) ? "|" + Pattern.quote(target) : "";
        Pattern remOrigin = Pattern.compile("(?i)^https?://(?:" + p1 + p2 + ")(?=[/?#]|$)");
        boolean changed = false;
        for (int i = 1; i < lines.length; i++) {
            int colon = lines[i].indexOf(':');
            if (colon <= 0) continue;
            if ("location".equalsIgnoreCase(lines[i].substring(0, colon).trim())) {
                String val = lines[i].substring(colon + 1).trim();
                String nextVal = remOrigin.matcher(val).replaceFirst("http://127.0.0.1:" + localPort);
                if (!nextVal.equals(val)) {
                    lines[i] = "Location: " + nextVal;
                    changed = true;
                }
            }
        }
        if (!changed) return raw;
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < lines.length; i++) {
            if (i > 0) sb.append("\r\n");
            sb.append(lines[i]);
        }
        sb.append("\r\n\r\n");
        byte[] newHead = sb.toString().getBytes(StandardCharsets.ISO_8859_1);
        int bodyOffset = sep + 4;
        if (bodyOffset >= raw.length) return newHead;
        byte[] combined = new byte[newHead.length + (raw.length - bodyOffset)];
        System.arraycopy(newHead, 0, combined, 0, newHead.length);
        System.arraycopy(raw, bodyOffset, combined, newHead.length, raw.length - bodyOffset);
        return combined;
    }

    @PluginMethod
    public void tunnelListen(PluginCall call) {
        final String ruleId = call.getString("ruleId", "").trim();
        final String target = call.getString("target", "").trim();
        final int pref = call.getInt("preferredLocalPort", 0);
        final String rawProto = call.getString("proto", "http");
        final String proto = "https".equalsIgnoreCase(rawProto)
            ? "https"
            : ("tcp".equalsIgnoreCase(rawProto) ? "tcp" : "http");
        final boolean rewriteHost = Boolean.TRUE.equals(call.getBoolean("rewriteHost", false)) && !"tcp".equals(proto);

        if (ruleId.isEmpty() || target.isEmpty()) {
            JSObject err = new JSObject();
            err.put("ok", false);
            err.put("error", "无效的穿透规则参数");
            call.resolve(err);
            return;
        }

        ioPool.execute(() -> {
            stopTunnelRuleInternal(ruleId);
            ServerSocket ss = null;
            try {
                InetAddress lo = InetAddress.getByName("127.0.0.1");
                int wantPort = (pref >= 1024 && pref <= 65535) ? pref : 0;
                try {
                    ss = new ServerSocket(wantPort, 50, lo);
                } catch (IOException firstErr) {
                    if (wantPort != 0) {
                        ss = new ServerSocket(0, 50, lo);
                    } else {
                        throw firstErr;
                    }
                }
                int boundPort = ss.getLocalPort();
                TunnelServerEntry entry = new TunnelServerEntry(ruleId, target, ss, boundPort, proto, rewriteHost);
                tunnelServers.put(ruleId, entry);

                final ServerSocket acceptServer = ss;
                ioPool.execute(() -> acceptLoop(entry, acceptServer));

                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("localPort", boundPort);
                call.resolve(ret);
            } catch (Exception e) {
                if (ss != null) {
                    try {
                        ss.close();
                    } catch (Exception ignored) {}
                }
                JSObject err = new JSObject();
                err.put("ok", false);
                err.put("error", e.getMessage() != null ? e.getMessage() : "启动本地穿透监听失败");
                call.resolve(err);
            }
        });
    }

    private void acceptLoop(TunnelServerEntry entry, ServerSocket ss) {
        while (!entry.stopped && !ss.isClosed()) {
            try {
                Socket sock = ss.accept();
                try {
                    sock.setTcpNoDelay(true);
                } catch (Exception ignored) {}
                int streamId = nextTunnelStreamId.getAndIncrement();
                boolean rewriteHttp = entry.rewriteHost && "http".equalsIgnoreCase(entry.proto);
                String remoteHost = rewriteHttp ? formatRemoteHostHeader(entry.target, "http") : "";
                TunnelStreamEntry st = new TunnelStreamEntry(
                    streamId,
                    entry.ruleId,
                    sock,
                    rewriteHttp,
                    remoteHost,
                    entry.target,
                    entry.localPort
                );
                tunnelStreams.put(streamId, st);

                JSObject openEv = new JSObject();
                openEv.put("type", "open");
                openEv.put("ruleId", entry.ruleId);
                openEv.put("streamId", streamId);
                openEv.put("target", entry.target);
                notifyListeners("tunnelEvent", openEv);

                ioPool.execute(() -> tunnelReadLoop(st));
            } catch (Exception e) {
                if (entry.stopped || ss.isClosed()) break;
            }
        }
    }

    private void emitTunnelDataChunks(TunnelStreamEntry st, byte[] data, int len) {
        int maxChunk = 32 * 1024;
        for (int off = 0; off < len; off += maxChunk) {
            int subLen = Math.min(maxChunk, len - off);
            String b64 = Base64.encodeToString(data, off, subLen, Base64.NO_WRAP);
            JSObject dataEv = new JSObject();
            dataEv.put("type", "data");
            dataEv.put("ruleId", st.ruleId);
            dataEv.put("streamId", st.streamId);
            dataEv.put("dataBase64", b64);
            notifyListeners("tunnelEvent", dataEv);
        }
    }

    private void tunnelReadLoop(TunnelStreamEntry st) {
        try {
            boolean awaited = st.readyLatch.await(15, TimeUnit.SECONDS);
            if (!awaited || !st.readyOk || st.closed) {
                return;
            }
            InputStream in = st.socket.getInputStream();
            byte[] buf = new byte[32 * 1024];
            boolean reqHeadDone = !st.rewriteHttp;
            ByteArrayOutputStream reqHeadBuf = reqHeadDone ? null : new ByteArrayOutputStream(2048);
            int n;
            while (!st.closed && (n = in.read(buf)) > 0) {
                if (!reqHeadDone && reqHeadBuf != null) {
                    reqHeadBuf.write(buf, 0, n);
                    byte[] acc = reqHeadBuf.toByteArray();
                    if (indexOfHeaderEnd(acc, acc.length) >= 0) {
                        reqHeadDone = true;
                        reqHeadBuf = null;
                        byte[] rewritten = rewriteHttp1RequestBytes(acc, st.remoteHost, st.localPort);
                        emitTunnelDataChunks(st, rewritten, rewritten.length);
                    } else if (acc.length > 64 * 1024) {
                        reqHeadDone = true;
                        reqHeadBuf = null;
                        emitTunnelDataChunks(st, acc, acc.length);
                    }
                    continue;
                }
                emitTunnelDataChunks(st, buf, n);
            }
            if (!reqHeadDone && reqHeadBuf != null && reqHeadBuf.size() > 0 && !st.closed) {
                byte[] leftover = reqHeadBuf.toByteArray();
                emitTunnelDataChunks(st, leftover, leftover.length);
            }
        } catch (Exception ignored) {
            // socket closed or peer reset
        } finally {
            boolean removed = tunnelStreams.remove(st.streamId, st);
            st.closed = true;
            try {
                st.socket.close();
            } catch (Exception ignored) {}
            if (removed) {
                JSObject closeEv = new JSObject();
                closeEv.put("type", "close");
                closeEv.put("ruleId", st.ruleId);
                closeEv.put("streamId", st.streamId);
                notifyListeners("tunnelEvent", closeEv);
            }
        }
    }

    @PluginMethod
    public void tunnelReady(PluginCall call) {
        int streamId = call.getInt("streamId", -1);
        boolean ok = Boolean.TRUE.equals(call.getBoolean("ok", false));
        TunnelStreamEntry st = tunnelStreams.get(streamId);
        if (st != null) {
            st.readyOk = ok;
            if (!ok) {
                tunnelStreams.remove(streamId, st);
                st.closed = true;
                try {
                    st.socket.close();
                } catch (Exception ignored) {}
            }
            st.readyLatch.countDown();
        }
        call.resolve();
    }

    @PluginMethod
    public void tunnelWrite(PluginCall call) {
        final int streamId = call.getInt("streamId", -1);
        final String b64 = call.getString("dataBase64", "");
        tunnelWritePool.execute(() -> {
            TunnelStreamEntry st = tunnelStreams.get(streamId);
            if (st == null || st.closed || st.socket.isClosed()) return;
            try {
                byte[] bytes = Base64.decode(b64, Base64.DEFAULT);
                OutputStream os = st.socket.getOutputStream();
                if (st.rewriteHttp && !st.resHeadDone) {
                    if (st.resHeadBuf == null) {
                        st.resHeadBuf = new ByteArrayOutputStream(2048);
                    }
                    st.resHeadBuf.write(bytes);
                    byte[] acc = st.resHeadBuf.toByteArray();
                    if (indexOfHeaderEnd(acc, acc.length) >= 0) {
                        st.resHeadDone = true;
                        st.resHeadBuf = null;
                        byte[] rewritten = rewriteHttp1ResponseBytes(acc, st.remoteHost, st.target, st.localPort);
                        os.write(rewritten);
                        os.flush();
                    } else if (acc.length > 64 * 1024) {
                        st.resHeadDone = true;
                        st.resHeadBuf = null;
                        os.write(acc);
                        os.flush();
                    }
                    return;
                }
                os.write(bytes);
                os.flush();
            } catch (Exception ignored) {
                tunnelStreams.remove(streamId, st);
                st.closed = true;
                try {
                    st.socket.close();
                } catch (Exception ignored2) {}
            }
        });
        call.resolve();
    }

    @PluginMethod
    public void tunnelCloseStream(PluginCall call) {
        final int streamId = call.getInt("streamId", -1);
        tunnelWritePool.execute(() -> {
            TunnelStreamEntry st = tunnelStreams.remove(streamId);
            if (st != null) {
                if (st.rewriteHttp && !st.resHeadDone && st.resHeadBuf != null && st.resHeadBuf.size() > 0 && !st.socket.isClosed()) {
                    try {
                        OutputStream os = st.socket.getOutputStream();
                        os.write(st.resHeadBuf.toByteArray());
                        os.flush();
                    } catch (Exception ignored) {}
                    st.resHeadDone = true;
                    st.resHeadBuf = null;
                }
                st.closed = true;
                st.readyLatch.countDown();
                try {
                    st.socket.close();
                } catch (Exception ignored) {}
            }
        });
        call.resolve();
    }

    @PluginMethod
    public void tunnelStop(PluginCall call) {
        String ruleId = call.getString("ruleId", "").trim();
        stopTunnelRuleInternal(ruleId);
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    // =========================================================================
    // Open URL (External / Local Tunnel Browser)
    // =========================================================================

    @PluginMethod
    public void openUrl(PluginCall call) {
        String raw = call.getString("url", "").trim();
        JSObject ret = new JSObject();
        if (!raw.startsWith("http://") && !raw.startsWith("https://")) {
            ret.put("ok", false);
            ret.put("error", "不支持的链接协议");
            call.resolve(ret);
            return;
        }
        try {
            Context ctx = getContext();
            if (ctx == null) {
                ret.put("ok", false);
                ret.put("error", "Context unavailable");
                call.resolve(ret);
                return;
            }
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(raw));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(intent);
            ret.put("ok", true);
            call.resolve(ret);
        } catch (Exception e) {
            ret.put("ok", false);
            ret.put("error", e.getMessage() != null ? e.getMessage() : "打开链接失败");
            call.resolve(ret);
        }
    }

    // =========================================================================
    // E2EE Vault Local Secret Storage (Android Keystore AES-256-GCM)
    // =========================================================================

    private SecretKey getOrCreateVaultKey() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (ks.containsAlias(KEYSTORE_ALIAS)) {
            KeyStore.Entry entry = ks.getEntry(KEYSTORE_ALIAS, null);
            if (entry instanceof KeyStore.SecretKeyEntry) {
                return ((KeyStore.SecretKeyEntry) entry).getSecretKey();
            }
        }
        KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        KeyGenParameterSpec spec = new KeyGenParameterSpec.Builder(
            KEYSTORE_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build();
        kg.init(spec);
        return kg.generateKey();
    }

    private boolean vaultSecretSetInternal(String key, String value) {
        Context ctx = getContext();
        if (ctx == null || key == null || key.trim().isEmpty()) return false;
        SharedPreferences sp = ctx.getSharedPreferences(VAULT_PREFS, Context.MODE_PRIVATE);
        try {
            SecretKey sk = getOrCreateVaultKey();
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, sk);
            byte[] iv = cipher.getIV();
            byte[] ct = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
            String stored = "enc:" +
                Base64.encodeToString(iv, Base64.NO_WRAP) + ":" +
                Base64.encodeToString(ct, Base64.NO_WRAP);
            sp.edit().putString(key.trim(), stored).apply();
            return true;
        } catch (Exception ksErr) {
            String stored = "plain:" + Base64.encodeToString(value.getBytes(StandardCharsets.UTF_8), Base64.NO_WRAP);
            sp.edit().putString(key.trim(), stored).apply();
            return false;
        }
    }

    private String vaultSecretGetInternal(String key) {
        Context ctx = getContext();
        if (ctx == null || key == null || key.trim().isEmpty()) return "";
        SharedPreferences sp = ctx.getSharedPreferences(VAULT_PREFS, Context.MODE_PRIVATE);
        String stored = sp.getString(key.trim(), "");
        if (stored == null || stored.isEmpty()) return "";
        try {
            if (stored.startsWith("enc:")) {
                String[] parts = stored.split(":", 3);
                if (parts.length == 3) {
                    byte[] iv = Base64.decode(parts[1], Base64.NO_WRAP);
                    byte[] ct = Base64.decode(parts[2], Base64.NO_WRAP);
                    SecretKey sk = getOrCreateVaultKey();
                    Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                    cipher.init(Cipher.DECRYPT_MODE, sk, new GCMParameterSpec(128, iv));
                    byte[] plain = cipher.doFinal(ct);
                    return new String(plain, StandardCharsets.UTF_8);
                }
            } else if (stored.startsWith("plain:")) {
                byte[] plain = Base64.decode(stored.substring(6), Base64.NO_WRAP);
                return new String(plain, StandardCharsets.UTF_8);
            }
        } catch (Exception ignored) {}
        return "";
    }

    private void vaultSecretDelInternal(String key) {
        Context ctx = getContext();
        if (ctx != null && key != null && !key.trim().isEmpty()) {
            ctx.getSharedPreferences(VAULT_PREFS, Context.MODE_PRIVATE).edit().remove(key.trim()).apply();
        }
    }

    @PluginMethod
    public void vaultSecretSet(PluginCall call) {
        String key = call.getString("key", "").trim();
        String value = call.getString("value", "");
        JSObject ret = new JSObject();
        if (getContext() == null || key.isEmpty()) {
            ret.put("ok", false);
            ret.put("error", "无效的密钥键名");
            call.resolve(ret);
            return;
        }
        boolean encrypted = vaultSecretSetInternal(key, value);
        ret.put("ok", true);
        ret.put("encrypted", encrypted);
        call.resolve(ret);
    }

    @PluginMethod
    public void vaultSecretGet(PluginCall call) {
        String key = call.getString("key", "").trim();
        JSObject ret = new JSObject();
        ret.put("value", vaultSecretGetInternal(key));
        call.resolve(ret);
    }

    @PluginMethod
    public void vaultSecretDel(PluginCall call) {
        String key = call.getString("key", "").trim();
        vaultSecretDelInternal(key);
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    // =========================================================================
    // Android WebView HTTP Basic / Digest Authentication (127.0.0.1 Tunnels)
    // =========================================================================

    private TunnelServerEntry resolveTunnelForAuthHost(String host) {
        int port = -1;
        if (host != null) {
            int idx = host.lastIndexOf(':');
            if (idx > 0 && idx + 1 < host.length()) {
                try {
                    port = Integer.parseInt(host.substring(idx + 1).trim());
                } catch (NumberFormatException ignored) {}
            }
        }
        if (port > 0) {
            for (TunnelServerEntry e : tunnelServers.values()) {
                if (e.localPort == port) return e;
            }
        }
        TunnelServerEntry newest = null;
        for (TunnelServerEntry e : tunnelServers.values()) {
            if ("tcp".equalsIgnoreCase(e.proto)) continue;
            if (newest == null || e.createdAtMs > newest.createdAtMs) {
                newest = e;
            }
        }
        return newest;
    }

    public static boolean handleWebViewHttpAuth(HttpAuthHandler handler, String host, String realm) {
        WangControlNativePlugin inst = activeInstance;
        if (inst == null || handler == null) return false;
        return inst.handleWebViewHttpAuthInternal(handler, host, realm);
    }

    private boolean handleWebViewHttpAuthInternal(HttpAuthHandler handler, String host, String realm) {
        TunnelServerEntry srv = resolveTunnelForAuthHost(host);
        String ruleId = srv != null ? srv.ruleId : "";
        String target = srv != null ? srv.target : (host != null ? host : "127.0.0.1");
        String safeRealm = realm != null ? realm : "";
        String urlStr = srv != null
            ? (srv.proto + "://127.0.0.1:" + srv.localPort + "/")
            : ("http://" + (host != null ? host : "127.0.0.1") + "/");
        String storageKey = !ruleId.isEmpty()
            ? ("webui_auth::" + ruleId)
            : ("webui_auth::target::" + target.toLowerCase(Locale.ROOT));
        String fallbackKey = "webui_auth::target::" + target.toLowerCase(Locale.ROOT);
        String attemptKey = (srv != null ? String.valueOf(srv.localPort) : (host != null ? host : "")) + "::" + safeRealm;

        AuthAttemptRecord prev = recentWebuiAuthAttempts.get(attemptKey);
        boolean isImmediateRetry = prev != null && (System.currentTimeMillis() - prev.atMs < 8000L);

        String savedRaw = vaultSecretGetInternal(storageKey);
        if (savedRaw.isEmpty() && !fallbackKey.equals(storageKey)) {
            savedRaw = vaultSecretGetInternal(fallbackKey);
        }
        String savedUser = "";
        String savedPass = "";
        boolean hasSaved = false;
        if (!savedRaw.isEmpty()) {
            try {
                JSONObject obj = new JSONObject(savedRaw);
                if (obj.has("u") && obj.has("p")) {
                    savedUser = obj.optString("u", "");
                    savedPass = obj.optString("p", "");
                    hasSaved = true;
                }
            } catch (Exception ignored) {}
        }

        if (hasSaved && !isImmediateRetry) {
            final String u = savedUser;
            final String p = savedPass;
            recentWebuiAuthAttempts.put(attemptKey, new AuthAttemptRecord(System.currentTimeMillis(), true, u));
            mainHandler.post(() -> {
                try {
                    handler.proceed(u, p);
                } catch (Exception ignored) {}
            });
            return true;
        }

        boolean hadSavedCred = false;
        String prefillUser = prev != null ? prev.username : savedUser;
        if (isImmediateRetry && prev != null && prev.usedSaved) {
            hadSavedCred = true;
            vaultSecretDelInternal(storageKey);
            if (!fallbackKey.equals(storageKey)) {
                vaultSecretDelInternal(fallbackKey);
            }
        }

        String reqId = "auth-and-" + System.currentTimeMillis() + "-" + nextWebuiAuthSeq.getAndIncrement();
        pendingWebuiAuths.put(reqId, new PendingWebuiAuth(handler, storageKey, fallbackKey, attemptKey));

        JSObject ev = new JSObject();
        ev.put("reqId", reqId);
        ev.put("url", urlStr);
        ev.put("target", target);
        ev.put("ruleId", ruleId);
        ev.put("realm", safeRealm);
        ev.put("scheme", "basic");
        ev.put("isRetry", isImmediateRetry);
        ev.put("hadSavedCred", hadSavedCred);
        ev.put("savedUsername", prefillUser != null ? prefillUser : "");
        notifyListeners("webuiAuthRequest", ev);
        return true;
    }

    @PluginMethod
    public void respondWebuiAuth(PluginCall call) {
        String reqId = call.getString("reqId", "");
        boolean canceled = Boolean.TRUE.equals(call.getBoolean("canceled", false));
        String username = call.getString("username", "");
        String password = call.getString("password", "");
        boolean remember = Boolean.TRUE.equals(call.getBoolean("remember", false));

        PendingWebuiAuth pending = pendingWebuiAuths.remove(reqId);
        JSObject ret = new JSObject();
        if (pending == null) {
            ret.put("ok", false);
            call.resolve(ret);
            return;
        }
        if (canceled) {
            recentWebuiAuthAttempts.remove(pending.attemptKey);
            mainHandler.post(() -> {
                try {
                    pending.handler.cancel();
                } catch (Exception ignored) {}
            });
            ret.put("ok", true);
            call.resolve(ret);
            return;
        }
        if (remember && pending.storageKey != null && !pending.storageKey.isEmpty()) {
            try {
                JSONObject obj = new JSONObject();
                obj.put("u", username != null ? username : "");
                obj.put("p", password != null ? password : "");
                vaultSecretSetInternal(pending.storageKey, obj.toString());
            } catch (Exception ignored) {}
        }
        final String u = username != null ? username : "";
        final String p = password != null ? password : "";
        recentWebuiAuthAttempts.put(pending.attemptKey, new AuthAttemptRecord(System.currentTimeMillis(), false, u));
        mainHandler.post(() -> {
            try {
                pending.handler.proceed(u, p);
            } catch (Exception ignored) {}
        });
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void clearWebuiAuth(PluginCall call) {
        String deviceId = call.getString("deviceId", "").trim();
        String ruleId = call.getString("ruleId", "").trim();
        String target = call.getString("target", "").trim().toLowerCase(Locale.ROOT);
        if (!ruleId.isEmpty()) {
            vaultSecretDelInternal("webui_auth::" + ruleId);
            if (!deviceId.isEmpty() && !ruleId.startsWith(deviceId + "::")) {
                vaultSecretDelInternal("webui_auth::" + deviceId + "::" + ruleId);
            }
        }
        if (!target.isEmpty()) {
            vaultSecretDelInternal("webui_auth::target::" + target);
        }
        recentWebuiAuthAttempts.clear();
        Context ctx = getContext();
        if (ctx != null) {
            mainHandler.post(() -> {
                try {
                    WebViewDatabase.getInstance(ctx).clearHttpAuthUsernamePassword();
                } catch (Exception ignored) {}
            });
        }
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    // =========================================================================
    // Native Top-Level Android WebView Overlay for LAN Tunnel WebUIs
    // (Bypasses cross-origin <iframe> X-Frame-Options / CSP / SameSite cookie /
    //  Basic-Auth blocks for OpenWrt LuCI, UNRAID, iKuai, routers & IoT devices!)
    // =========================================================================

    private void emitEmbeddedWebState(String key, WebView wv, Boolean loading, String explicitTitle) {
        JSObject ev = new JSObject();
        ev.put("key", key);
        if (loading != null) {
            ev.put("loading", loading.booleanValue());
        }
        try {
            ev.put("canGoBack", wv.canGoBack());
            ev.put("canGoForward", wv.canGoForward());
            String t = explicitTitle != null ? explicitTitle : wv.getTitle();
            if (t != null && !t.isEmpty() && !t.startsWith("http://127.0.0.1") && !t.startsWith("https://127.0.0.1")) {
                ev.put("title", t);
            }
        } catch (Exception ignored) {}
        notifyListeners("embeddedWebState", ev);
    }

    private static double safeDouble(PluginCall call, String name, double fallback) {
        Double v = call.getDouble(name, fallback);
        return v != null && !v.isNaN() && !v.isInfinite() ? v.doubleValue() : fallback;
    }

    private void destroyEmbeddedWebView(WebView wv) {
        if (wv == null) return;
        try {
            if (wv.getParent() instanceof ViewGroup) {
                ((ViewGroup) wv.getParent()).removeView(wv);
            }
        } catch (Exception ignored) {}
        try {
            wv.stopLoading();
            wv.loadUrl("about:blank");
            wv.destroy();
        } catch (Exception ignored) {}
    }

    @PluginMethod
    public void embeddedWebSync(PluginCall call) {
        String rawKey = call.getString("key", "");
        String rawUrl = call.getString("url", "");
        final String key = rawKey != null ? rawKey.trim() : "";
        final String url = rawUrl != null ? rawUrl.trim() : "";
        final boolean visible = Boolean.TRUE.equals(call.getBoolean("visible", false));
        final double left = safeDouble(call, "left", 0.0);
        final double top = safeDouble(call, "top", 0.0);
        final double width = safeDouble(call, "width", 0.0);
        final double height = safeDouble(call, "height", 0.0);
        final double vpW = safeDouble(call, "viewportWidth", 1.0);
        final double vpH = safeDouble(call, "viewportHeight", 1.0);

        if (key.isEmpty()) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            call.resolve(ret);
            return;
        }

        mainHandler.post(() -> {
            JSObject ret = new JSObject();
            try {
                Activity act = getActivity();
                WebView capWv = getBridge() != null ? getBridge().getWebView() : null;
                if (act == null || capWv == null) {
                    ret.put("ok", false);
                    call.resolve(ret);
                    return;
                }
                View rootView = act.findViewById(android.R.id.content);
                if (!(rootView instanceof FrameLayout)) {
                    ret.put("ok", false);
                    call.resolve(ret);
                    return;
                }
                FrameLayout contentRoot = (FrameLayout) rootView;

                EmbeddedWebEntry entry = embeddedWebViews.get(key);
                if (url.isEmpty() || !LOOPBACK_WEB_URL.matcher(url).find()) {
                    if (entry != null) {
                        entry.webView.setVisibility(View.GONE);
                    }
                    ret.put("ok", true);
                    call.resolve(ret);
                    return;
                }

                if (entry == null) {
                    WebView wv = new WebView(act);
                    wv.setBackgroundColor(Color.parseColor("#0b1120"));
                    WebSettings ws = wv.getSettings();
                    ws.setJavaScriptEnabled(true);
                    ws.setDomStorageEnabled(true);
                    ws.setDatabaseEnabled(true);
                    ws.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
                    ws.setUseWideViewPort(true);
                    ws.setLoadWithOverviewMode(true);
                    ws.setBuiltInZoomControls(true);
                    ws.setDisplayZoomControls(false);
                    ws.setSupportMultipleWindows(false);
                    try {
                        CookieManager cm = CookieManager.getInstance();
                        cm.setAcceptCookie(true);
                        cm.setAcceptThirdPartyCookies(wv, true);
                    } catch (Exception ignored) {}

                    wv.setWebViewClient(
                        new WebViewClient() {
                            @Override
                            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                                Uri u = request != null ? request.getUrl() : null;
                                String s = u != null ? u.toString() : "";
                                if (s.isEmpty() || LOOPBACK_WEB_URL.matcher(s).find()) {
                                    return false;
                                }
                                if (s.startsWith("http://") || s.startsWith("https://")) {
                                    try {
                                        Intent intent = new Intent(Intent.ACTION_VIEW, u);
                                        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                                        act.startActivity(intent);
                                    } catch (Exception ignored) {}
                                }
                                return true;
                            }

                            @Override
                            public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
                                String errUrl = error != null ? error.getUrl() : null;
                                if (errUrl != null && LOOPBACK_HTTPS_URL.matcher(errUrl).find()) {
                                    handler.proceed();
                                    return;
                                }
                                handler.cancel();
                            }

                            @Override
                            public void onReceivedHttpAuthRequest(
                                WebView view,
                                HttpAuthHandler handler,
                                String host,
                                String realm
                            ) {
                                if (host != null && (host.equals("127.0.0.1") || host.startsWith("127.0.0.1:"))) {
                                    String authHost = host;
                                    if (!authHost.contains(":")) {
                                        EmbeddedWebEntry curEntry = embeddedWebViews.get(key);
                                        String candidateUrl = view != null ? view.getUrl() : null;
                                        if (candidateUrl == null || !LOOPBACK_WEB_URL.matcher(candidateUrl).find()) {
                                            candidateUrl = curEntry != null ? curEntry.currentHomeUrl : null;
                                        }
                                        if (candidateUrl != null) {
                                            try {
                                                int p = Uri.parse(candidateUrl).getPort();
                                                if (p > 0) {
                                                    authHost = "127.0.0.1:" + p;
                                                }
                                            } catch (Exception ignored) {}
                                        }
                                    }
                                    if (handleWebViewHttpAuthInternal(handler, authHost, realm)) {
                                        return;
                                    }
                                }
                                handler.cancel();
                            }

                            @Override
                            public void onPageStarted(WebView view, String pageUrl, Bitmap favicon) {
                                emitEmbeddedWebState(key, view, Boolean.TRUE, null);
                            }

                            @Override
                            public void onPageFinished(WebView view, String pageUrl) {
                                emitEmbeddedWebState(key, view, Boolean.FALSE, null);
                            }
                        }
                    );
                    wv.setWebChromeClient(
                        new WebChromeClient() {
                            @Override
                            public void onReceivedTitle(WebView view, String title) {
                                emitEmbeddedWebState(key, view, null, title);
                            }
                        }
                    );

                    entry = new EmbeddedWebEntry(wv);
                    embeddedWebViews.put(key, entry);
                    contentRoot.addView(wv, new FrameLayout.LayoutParams(1, 1, Gravity.TOP | Gravity.START));
                }

                WebView wv = entry.webView;
                int capW = capWv.getWidth();
                int capH = capWv.getHeight();
                if (capW > 0 && capH > 0 && vpW > 0 && vpH > 0 && width > 4 && height > 4) {
                    int[] capLoc = new int[2];
                    int[] rootLoc = new int[2];
                    capWv.getLocationInWindow(capLoc);
                    contentRoot.getLocationInWindow(rootLoc);
                    int offX = capLoc[0] - rootLoc[0] - contentRoot.getPaddingLeft();
                    int offY = capLoc[1] - rootLoc[1] - contentRoot.getPaddingTop();
                    float sx = (float) (capW / vpW);
                    float sy = (float) (capH / vpH);
                    int pxLeft = offX + Math.round((float) (left * sx));
                    int pxTop = offY + Math.round((float) (top * sy));
                    int pxW = Math.max(1, Math.round((float) (width * sx)));
                    int pxH = Math.max(1, Math.round((float) (height * sy)));

                    FrameLayout.LayoutParams lp = (FrameLayout.LayoutParams) wv.getLayoutParams();
                    if (
                        lp == null ||
                        lp.width != pxW ||
                        lp.height != pxH ||
                        lp.leftMargin != pxLeft ||
                        lp.topMargin != pxTop
                    ) {
                        FrameLayout.LayoutParams nextLp = new FrameLayout.LayoutParams(
                            pxW,
                            pxH,
                            Gravity.TOP | Gravity.START
                        );
                        nextLp.leftMargin = pxLeft;
                        nextLp.topMargin = pxTop;
                        wv.setLayoutParams(nextLp);
                    }
                }

                if (!url.equals(entry.currentHomeUrl)) {
                    entry.currentHomeUrl = url;
                    wv.loadUrl(url);
                }

                boolean shouldShow = visible && width > 10 && height > 10;
                boolean wasVisible = wv.getVisibility() == View.VISIBLE;
                wv.setVisibility(shouldShow ? View.VISIBLE : View.GONE);
                if (shouldShow && !wasVisible) {
                    wv.bringToFront();
                }

                ret.put("ok", true);
                call.resolve(ret);
            } catch (Exception e) {
                ret.put("ok", false);
                ret.put("error", e.getMessage() != null ? e.getMessage() : "embeddedWebSync failed");
                call.resolve(ret);
            }
        });
    }

    @PluginMethod
    public void embeddedWebAction(PluginCall call) {
        String rawKey = call.getString("key", "");
        String rawAction = call.getString("action", "");
        String rawUrl = call.getString("url", "");
        final String key = rawKey != null ? rawKey.trim() : "";
        final String action = rawAction != null ? rawAction.trim().toLowerCase(Locale.ROOT) : "";
        final String url = rawUrl != null ? rawUrl.trim() : "";
        mainHandler.post(() -> {
            EmbeddedWebEntry entry = embeddedWebViews.get(key);
            if (entry != null) {
                WebView wv = entry.webView;
                try {
                    switch (action) {
                        case "back":
                            if (wv.canGoBack()) wv.goBack();
                            break;
                        case "forward":
                            if (wv.canGoForward()) wv.goForward();
                            break;
                        case "reload":
                            wv.reload();
                            break;
                        case "home":
                            if (!url.isEmpty() && LOOPBACK_WEB_URL.matcher(url).find()) {
                                entry.currentHomeUrl = url;
                                wv.loadUrl(url);
                            } else if (!entry.currentHomeUrl.isEmpty()) {
                                wv.loadUrl(entry.currentHomeUrl);
                            }
                            break;
                        case "hide":
                            wv.setVisibility(View.GONE);
                            break;
                        case "destroy":
                            embeddedWebViews.remove(key, entry);
                            destroyEmbeddedWebView(wv);
                            break;
                    }
                } catch (Exception ignored) {}
            }
            JSObject ret = new JSObject();
            ret.put("ok", true);
            call.resolve(ret);
        });
    }

    // =========================================================================
    // BandwagonHost KiwiVM API (Native HTTPS, Zero CORS)
    // =========================================================================

    @PluginMethod
    public void kiwivmCall(PluginCall call) {
        final String veid = call.getString("veid", "").trim();
        final String apiKey = call.getString("apiKey", "").trim();
        final String endpoint = call.getString("endpoint", "").trim();
        final JSObject params = call.getObject("params");

        if (veid.isEmpty() || apiKey.isEmpty()) {
            JSObject err = new JSObject();
            err.put("ok", false);
            err.put("error", "请填写完整的 VEID 和 API Key");
            call.resolve(err);
            return;
        }
        if (!KIWIVM_ALLOWED_ENDPOINTS.contains(endpoint)) {
            JSObject err = new JSObject();
            err.put("ok", false);
            err.put("error", "不支持的 KiwiVM 接口: " + endpoint);
            call.resolve(err);
            return;
        }

        ioPool.execute(() -> {
            HttpURLConnection conn = null;
            try {
                StringBuilder form = new StringBuilder();
                form.append("veid=").append(URLEncoder.encode(veid, "UTF-8"));
                form.append("&api_key=").append(URLEncoder.encode(apiKey, "UTF-8"));
                if (params != null) {
                    Iterator<String> it = params.keys();
                    while (it.hasNext()) {
                        String k = it.next();
                        if (!params.isNull(k)) {
                            form.append('&')
                                .append(URLEncoder.encode(k, "UTF-8"))
                                .append('=')
                                .append(URLEncoder.encode(String.valueOf(params.opt(k)), "UTF-8"));
                        }
                    }
                }
                byte[] postBytes = form.toString().getBytes(StandardCharsets.UTF_8);

                URL url = new URL("https://api.64clouds.com/v1/" + endpoint);
                conn = (HttpURLConnection) url.openConnection();
                conn.setRequestMethod("POST");
                conn.setConnectTimeout(22000);
                conn.setReadTimeout(22000);
                conn.setDoOutput(true);
                conn.setRequestProperty("Content-Type", "application/x-www-form-urlencoded");
                conn.setRequestProperty("User-Agent", "WANG-Control/" + getAppVersionName());
                try (OutputStream os = conn.getOutputStream()) {
                    os.write(postBytes);
                }

                int code = conn.getResponseCode();
                InputStream stream = (code >= 200 && code < 400) ? conn.getInputStream() : conn.getErrorStream();
                String text = stream != null ? readStreamUtf8(stream, 2 * 1024 * 1024) : "";
                JSONObject parsed;
                try {
                    parsed = new JSONObject(text);
                } catch (Exception je) {
                    JSObject err = new JSObject();
                    err.put("ok", false);
                    err.put("error", (code >= 200 && code < 300)
                        ? "KiwiVM 返回了无效的 JSON 响应"
                        : ("KiwiVM 接口请求失败 (HTTP " + code + ")"));
                    call.resolve(err);
                    return;
                }

                int errCode = parsed.optInt("error", 0);
                if (code < 200 || code >= 300 || errCode != 0) {
                    String rawMsg = parsed.optString("message", "").trim();
                    String friendly = !rawMsg.isEmpty()
                        ? rawMsg
                        : ("KiwiVM 返回错误码 " + (errCode != 0 ? errCode : code));
                    String probe = (errCode + " " + rawMsg).toLowerCase(Locale.ROOT);
                    if (probe.contains("authentication") || probe.contains("invalid") || probe.contains("700005") || probe.contains("700001")) {
                        friendly = "认证失败（VEID 或 API Key 不正确）：" + (!rawMsg.isEmpty() ? rawMsg : ("code " + errCode));
                    }
                    JSObject err = new JSObject();
                    err.put("ok", false);
                    err.put("data", parsed);
                    err.put("error", friendly);
                    call.resolve(err);
                    return;
                }

                JSObject ok = new JSObject();
                ok.put("ok", true);
                ok.put("data", parsed);
                call.resolve(ok);
            } catch (SocketTimeoutException te) {
                JSObject err = new JSObject();
                err.put("ok", false);
                err.put("error", "请求搬瓦工 KiwiVM API 超时（22s），请稍后重试");
                call.resolve(err);
            } catch (Exception e) {
                JSObject err = new JSObject();
                err.put("ok", false);
                err.put("error", "连接搬瓦工 KiwiVM API 失败：" + (e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName()));
                call.resolve(err);
            } finally {
                if (conn != null) conn.disconnect();
            }
        });
    }

    // =========================================================================
    // In-App APK Auto-Updater
    // =========================================================================

    private static String normalizeRepo(String raw) {
        String clean = raw == null ? "" : raw.trim();
        if (clean.isEmpty()) return DEFAULT_GITHUB_REPO;
        String low = clean.toLowerCase(Locale.ROOT);
        if ("ww7argentina-debug/timcontrol".equals(low) || "wwintj/timcontrol".equals(low)) {
            return DEFAULT_GITHUB_REPO;
        }
        return clean;
    }

    private static String parseTagFromLocation(String loc) {
        if (loc == null) return "";
        int idx = loc.indexOf("/releases/tag/");
        if (idx < 0) return "";
        String raw = loc.substring(idx + "/releases/tag/".length());
        for (int i = 0; i < raw.length(); i++) {
            char c = raw.charAt(i);
            if (c == '?' || c == '#' || c == '/') {
                raw = raw.substring(0, i);
                break;
            }
        }
        raw = raw.trim();
        for (int i = 0; i < raw.length(); i++) {
            if (Character.isDigit(raw.charAt(i))) return raw;
        }
        return "";
    }

    private static int compareSemver(String a, String b) {
        String[] pa = a.replaceFirst("^v", "").split("\\.");
        String[] pb = b.replaceFirst("^v", "").split("\\.");
        int len = Math.max(pa.length, pb.length);
        for (int i = 0; i < len; i++) {
            int da = 0;
            int db = 0;
            try { if (i < pa.length) da = Integer.parseInt(pa[i].replaceAll("[^0-9].*", "")); } catch (Exception ignored) {}
            try { if (i < pb.length) db = Integer.parseInt(pb[i].replaceAll("[^0-9].*", "")); } catch (Exception ignored) {}
            if (da != db) return da > db ? 1 : -1;
        }
        return 0;
    }

    private String resolveLatestPublicTag(String repo, String userAgent) {
        // 1. Primary (0 GitHub API quota, never 403): /releases/latest 302 redirect
        HttpURLConnection conn = null;
        try {
            URL u = new URL("https://github.com/" + repo + "/releases/latest");
            conn = (HttpURLConnection) u.openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(10000);
            conn.setRequestProperty("User-Agent", userAgent);
            int code = conn.getResponseCode();
            if (code >= 300 && code < 400) {
                String tag = parseTagFromLocation(conn.getHeaderField("Location"));
                if (!tag.isEmpty()) return tag;
            }
        } catch (Exception ignored) {
        } finally {
            if (conn != null) conn.disconnect();
        }
        // 2. China accelerator mirror fallback (0 API quota, works without proxy)
        conn = null;
        try {
            URL u = new URL("https://gh-proxy.com/https://github.com/" + repo + "/releases/latest/download/wangcontrol-ios-source.json");
            conn = (HttpURLConnection) u.openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(10000);
            conn.setRequestProperty("User-Agent", userAgent);
            if (conn.getResponseCode() == 200) {
                String body = readStreamUtf8(conn.getInputStream(), 256 * 1024);
                JSONObject meta = new JSONObject(body);
                JSONArray apps = meta.optJSONArray("apps");
                if (apps != null && apps.length() > 0) {
                    JSONArray vers = apps.getJSONObject(0).optJSONArray("versions");
                    if (vers != null && vers.length() > 0) {
                        String v = vers.getJSONObject(0).optString("version", "").replaceFirst("^v", "").trim();
                        if (!v.isEmpty()) return "v" + v;
                    }
                }
            }
        } catch (Exception ignored) {
        } finally {
            if (conn != null) conn.disconnect();
        }
        return "";
    }

    private JSObject buildPublicUpdatePayload(String repo, String tag) {
        String currentVer = getAppVersionName().replaceFirst("^v", "");
        String latestVer = tag.replaceFirst("^v", "");
        boolean hasUpdate = !latestVer.isEmpty() && compareSemver(latestVer, currentVer) > 0;
        String assetName = "WangControl-" + latestVer + "-android.apk";
        String htmlUrl = "https://github.com/" + repo + "/releases/tag/" + tag;
        String browserUrl = "https://github.com/" + repo + "/releases/download/" + tag + "/" + assetName;
        JSObject ret = new JSObject();
        ret.put("hasUpdate", hasUpdate);
        ret.put("currentVersion", currentVer);
        ret.put("latestVersion", latestVer);
        ret.put("releaseUrl", htmlUrl);
        ret.put("assetName", assetName);
        ret.put("assetUrl", browserUrl);
        ret.put("browserUrl", browserUrl);
        return ret;
    }

    private void downloadApkToFile(String startUrl, String token, File apkFile) throws Exception {
        HttpURLConnection conn = null;
        try {
            String curUrl = startUrl;
            for (int hops = 0; hops < 6; hops++) {
                URL u = new URL(curUrl);
                conn = (HttpURLConnection) u.openConnection();
                conn.setInstanceFollowRedirects(false);
                conn.setConnectTimeout(20000);
                conn.setReadTimeout(60000);
                conn.setRequestProperty("User-Agent", "WangControl/" + getAppVersionName());
                if (hops == 0 && !token.isEmpty()) {
                    conn.setRequestProperty("Authorization", "Bearer " + token);
                    conn.setRequestProperty("Accept", "application/octet-stream");
                }
                int code = conn.getResponseCode();
                if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                    String loc = conn.getHeaderField("Location");
                    conn.disconnect();
                    conn = null;
                    if (loc == null || loc.isEmpty()) break;
                    curUrl = new URL(u, loc).toString();
                    continue;
                }
                if (code < 200 || code >= 300) {
                    throw new IOException("下载安装包失败 (HTTP " + code + ")");
                }
                try (InputStream in = conn.getInputStream(); FileOutputStream out = new FileOutputStream(apkFile)) {
                    byte[] buf = new byte[64 * 1024];
                    int n;
                    while ((n = in.read(buf)) > 0) {
                        out.write(buf, 0, n);
                    }
                    out.flush();
                }
                break;
            }
            if (!apkFile.exists() || apkFile.length() < 512 * 1024) {
                throw new IOException("安装包下载不完整");
            }
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    @PluginMethod
    public void checkUpdate(PluginCall call) {
        final String repo = normalizeRepo(call.getString("repo", ""));
        final String token = call.getString("token", "").trim();
        final String userAgent = "WangControl/" + getAppVersionName();
        ioPool.execute(() -> {
            HttpURLConnection conn = null;
            try {
                if (token.isEmpty()) {
                    String pubTag = resolveLatestPublicTag(repo, userAgent);
                    if (!pubTag.isEmpty()) {
                        call.resolve(buildPublicUpdatePayload(repo, pubTag));
                        return;
                    }
                }
                URL url = new URL("https://api.github.com/repos/" + repo + "/releases/latest");
                conn = (HttpURLConnection) url.openConnection();
                conn.setRequestMethod("GET");
                conn.setConnectTimeout(15000);
                conn.setReadTimeout(15000);
                conn.setRequestProperty("Accept", "application/vnd.github+json");
                conn.setRequestProperty("User-Agent", userAgent);
                if (!token.isEmpty()) {
                    conn.setRequestProperty("Authorization", "Bearer " + token);
                }
                int code = conn.getResponseCode();
                if (code == 403 && !token.isEmpty()) {
                    String pubTag = resolveLatestPublicTag(repo, userAgent);
                    if (!pubTag.isEmpty()) {
                        call.resolve(buildPublicUpdatePayload(repo, pubTag));
                        return;
                    }
                }
                if (code == 404) {
                    call.reject("暂未检测到可用更新包，请稍后重试");
                    return;
                }
                if (code < 200 || code >= 300) {
                    call.reject("检查更新失败 (HTTP " + code + ")");
                    return;
                }
                String body = readStreamUtf8(conn.getInputStream(), 2 * 1024 * 1024);
                JSONObject rel = new JSONObject(body);
                String currentVer = getAppVersionName().replaceFirst("^v", "");
                String latestVer = rel.optString("tag_name", "").replaceFirst("^v", "");
                boolean hasUpdate = !latestVer.isEmpty() && compareSemver(latestVer, currentVer) > 0;
                String htmlUrl = rel.optString("html_url", "");

                String assetName = "";
                String assetApiUrl = "";
                String assetBrowserUrl = "";
                JSONArray assets = rel.optJSONArray("assets");
                if (assets != null) {
                    for (int i = 0; i < assets.length(); i++) {
                        JSONObject a = assets.optJSONObject(i);
                        if (a == null) continue;
                        String name = a.optString("name", "");
                        if (name.endsWith("-android.apk") || (assetName.isEmpty() && name.endsWith(".apk"))) {
                            assetName = name;
                            assetApiUrl = a.optString("url", "");
                            assetBrowserUrl = a.optString("browser_download_url", "");
                            if (name.endsWith("-android.apk")) break;
                        }
                    }
                }

                JSObject ret = new JSObject();
                ret.put("hasUpdate", hasUpdate);
                ret.put("currentVersion", currentVer);
                ret.put("latestVersion", latestVer);
                ret.put("releaseUrl", htmlUrl);
                ret.put("assetName", assetName);
                ret.put("assetUrl", !token.isEmpty() ? assetApiUrl : assetBrowserUrl);
                ret.put("browserUrl", !assetBrowserUrl.isEmpty() ? assetBrowserUrl : htmlUrl);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "检查更新失败");
            } finally {
                if (conn != null) conn.disconnect();
            }
        });
    }

    @PluginMethod
    public void installUpdate(PluginCall call) {
        final String assetUrl = call.getString("assetUrl", "").trim();
        final String browserUrl = call.getString("browserUrl", "").trim();
        final String assetName = sanitizeFileName(call.getString("assetName", "WangControl-android.apk"));
        final String token = call.getString("token", "").trim();

        Context ctx = getContext();
        if (ctx == null) {
            call.reject("Context unavailable");
            return;
        }
        if (assetUrl.isEmpty()) {
            try {
                if (!browserUrl.isEmpty()) {
                    Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(browserUrl));
                    i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    ctx.startActivity(i);
                }
                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("message", "已在浏览器打开更新下载页");
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("无法打开浏览器下载页");
            }
            return;
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !ctx.getPackageManager().canRequestPackageInstalls()) {
            try {
                Intent permIntent = new Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + ctx.getPackageName())
                );
                permIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(permIntent);
            } catch (Exception ignored) {}
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("message", "请先在系统设置中开启「允许来自此来源的应用」，返回后再点一次升级即可自动安装");
            call.resolve(ret);
            return;
        }

        ioPool.execute(() -> {
            try {
                File updateDir = new File(ctx.getCacheDir(), "updates");
                if (!updateDir.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    updateDir.mkdirs();
                }
                File apkFile = new File(updateDir, assetName.endsWith(".apk") ? assetName : (assetName + ".apk"));

                if (token.isEmpty() && assetUrl.startsWith("https://github.com/")) {
                    try {
                        downloadApkToFile(assetUrl, "", apkFile);
                    } catch (Exception directErr) {
                        downloadApkToFile("https://gh-proxy.com/" + assetUrl, "", apkFile);
                    }
                } else {
                    downloadApkToFile(assetUrl, token, apkFile);
                }

                Uri apkUri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", apkFile);
                Intent installIntent = new Intent(Intent.ACTION_VIEW);
                installIntent.setDataAndType(apkUri, "application/vnd.android.package-archive");
                installIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(installIntent);

                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("message", "安装包已下载完成，请在弹出的系统界面点击「更新」");
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("下载或启动安装失败：" + (e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName()));
            }
        });
    }

    // =========================================================================
    // Immersive Fullscreen Toggle
    // =========================================================================

    private void applyImmersiveMode(Activity act, boolean immersive) {
        isImmersive = immersive;
        try {
            Window w = act.getWindow();
            WindowInsetsControllerCompat ctrl = WindowCompat.getInsetsController(w, w.getDecorView());
            if (ctrl != null) {
                ctrl.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                if (isImmersive) {
                    ctrl.hide(WindowInsetsCompat.Type.systemBars());
                } else {
                    ctrl.show(WindowInsetsCompat.Type.systemBars());
                }
            }
        } catch (Exception ignored) {}
        JSObject ev = new JSObject();
        ev.put("fullscreen", isImmersive);
        notifyListeners("fullscreenChanged", ev);
    }

    @PluginMethod
    public void toggleFullscreen(PluginCall call) {
        Activity act = getActivity();
        if (act == null) {
            JSObject ret = new JSObject();
            ret.put("fullscreen", isImmersive);
            call.resolve(ret);
            return;
        }
        act.runOnUiThread(() -> {
            applyImmersiveMode(act, !isImmersive);
            JSObject ret = new JSObject();
            ret.put("fullscreen", isImmersive);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void isFullscreen(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("fullscreen", isImmersive);
        call.resolve(ret);
    }

    @PluginMethod
    public void setOrientation(PluginCall call) {
        final String mode = call.getString("orientation", "auto").trim().toLowerCase(Locale.ROOT);
        final Boolean immersiveOpt = call.getBoolean("immersive", null);
        Activity act = getActivity();
        if (act == null) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            call.resolve(ret);
            return;
        }
        act.runOnUiThread(() -> {
            try {
                if ("landscape".equals(mode)) {
                    act.setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
                } else if ("portrait".equals(mode)) {
                    act.setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_PORTRAIT);
                } else {
                    act.setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
                }
                if (immersiveOpt != null) {
                    applyImmersiveMode(act, immersiveOpt);
                }
            } catch (Exception ignored) {}
            JSObject ret = new JSObject();
            ret.put("ok", true);
            call.resolve(ret);
        });
    }

    // =========================================================================
    // Helpers
    // =========================================================================

    private static int clampPort(int port) {
        return (port > 0 && port <= 65535) ? port : 17890;
    }

    private static String readStreamUtf8(InputStream in, int maxBytes) throws IOException {
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int total = 0;
        int n;
        while ((n = in.read(buf)) > 0) {
            int take = Math.min(n, maxBytes - total);
            if (take > 0) {
                baos.write(buf, 0, take);
                total += take;
            }
            if (total >= maxBytes) break;
        }
        return new String(baos.toByteArray(), StandardCharsets.UTF_8);
    }
}
