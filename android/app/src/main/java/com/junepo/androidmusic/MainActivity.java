package com.junepo.androidmusic;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.os.StatFs;
import android.util.Log;
import android.view.KeyEvent;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import com.junepo.androidmusic.browser.EmbeddedBrowserActivity;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.lang.ref.WeakReference;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;

public class MainActivity extends Activity {
    private static final String TAG = "AndroidMusic";
    private static final String START_URL = "https://junepo9.github.io/android-music/";
    private static final String HOST = "junepo9.github.io";
    private static final String BASE_PATH = "/android-music/";
    private static final String OFFLINE_PATH = BASE_PATH + "__offline__/";

    private static WeakReference<MainActivity> current;
    private WebView wv;
    private final Handler main = new Handler(Looper.getMainLooper());
    private SharedPreferences prefs;
    private File musicDir;
    private final Object lock = new Object();
    private final Map<String, String> audioCache = new HashMap<>();
    private volatile boolean pageReady = false;
    private String pendingOAuth = null;
    private static final int REQ_AUTH_BROWSER = 4217;
    private static boolean crashHandlerInstalled = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        current = new WeakReference<>(this);
        if (!crashHandlerInstalled) {
            crashHandlerInstalled = true;
            final Thread.UncaughtExceptionHandler prev = Thread.getDefaultUncaughtExceptionHandler();
            final MainActivity self = this;
            Thread.setDefaultUncaughtExceptionHandler(new Thread.UncaughtExceptionHandler() {
                @Override public void uncaughtException(Thread t, Throwable e) {
                    try {
                        java.io.StringWriter sw = new java.io.StringWriter();
                        e.printStackTrace(new java.io.PrintWriter(sw));
                        java.io.File f = new java.io.File(self.getCacheDir(), "last_crash.txt");
                        java.io.FileWriter fw = new java.io.FileWriter(f);
                        fw.write(sw.toString());
                        fw.close();
                    } catch (Throwable ignored) { }
                    if (prev != null) prev.uncaughtException(t, e);
                    else System.exit(1);
                }
            });
        }
        // Show the last crash (if any) so the user can report it.
        try {
            java.io.File f = new java.io.File(getCacheDir(), "last_crash.txt");
            if (f.exists()) {
                StringBuilder sb = new StringBuilder();
                java.io.BufferedReader br = new java.io.BufferedReader(new java.io.FileReader(f));
                String line;
                while ((line = br.readLine()) != null) { sb.append(line).append('\n'); if (sb.length() > 4000) break; }
                br.close();
                f.delete();
                final String trace = sb.toString();
                new android.app.AlertDialog.Builder(this)
                        .setTitle("Android's music crashed")
                        .setMessage(trace)
                        .setPositiveButton("OK", null)
                        .show();
            }
        } catch (Throwable ignored) { }
        askNotificationPermission();
        prefs = getSharedPreferences("offline", MODE_PRIVATE);
        musicDir = new File(getExternalFilesDir(Environment.DIRECTORY_MUSIC), "AndroidMusic");
        if (!musicDir.exists()) musicDir.mkdirs();

        wv = new WebView(this);
        wv.setBackgroundColor(Color.parseColor("#05050A"));
        setContentView(wv);

        WebSettings s = wv.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(true);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setJavaScriptCanOpenWindowsAutomatically(true);

        wv.addJavascriptInterface(new Bridge(), "AndroidMusic");
        wv.setWebChromeClient(new WebChromeClient());
        wv.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri != null && HOST.equals(uri.getHost())) {
                    String path = uri.getPath() == null ? "" : uri.getPath();
                    if (path.startsWith(OFFLINE_PATH)) {
                        String key = Uri.decode(path.substring(OFFLINE_PATH.length()));
                        WebResourceResponse r = serveOffline(key, request.getRequestHeaders());
                        if (r != null) return r;
                        return super.shouldInterceptRequest(view, request);
                    }
                    if (path.startsWith(BASE_PATH)) {
                        String rel = path.substring(BASE_PATH.length());
                        if (rel.isEmpty()) rel = "index.html";
                        WebResourceResponse r = serveAsset(rel);
                        if (r != null) return r;
                    }
                }
                return super.shouldInterceptRequest(view, request);
            }

            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                pageReady = false;
                super.onPageStarted(view, url, favicon);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                pageReady = true;
                super.onPageFinished(view, url);
                String link = pendingOAuth;
                if (link != null) {
                    pendingOAuth = null;
                    deliverOAuth(link);
                }
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request != null && request.isForMainFrame()) showFallback();
            }
        });
        wv.loadUrl(START_URL);
        handleOAuthIntent(getIntent());
    }

    /** Deep link from the sign-in callback page: androidmusic://oauth/callback?... */
    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleOAuthIntent(intent);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQ_AUTH_BROWSER) return;
        if (resultCode != RESULT_OK || data == null) {
            // Resolve the pending embedded-login promise so the button never stays waiting.
            main.post(new Runnable() {
                @Override public void run() {
                    if (wv == null) return;
                    try {
                        wv.evaluateJavascript("window.handleEmbeddedLogin && window.handleEmbeddedLogin({cancelled:true})", null);
                    } catch (Throwable ignored) { }
                }
            });
            return;
        }
        final String url = data.getStringExtra(EmbeddedBrowserActivity.EXTRA_RESULT_URL);
        final String provider = data.getStringExtra(EmbeddedBrowserActivity.EXTRA_PROVIDER);
        final String cookies = data.getStringExtra(EmbeddedBrowserActivity.EXTRA_COOKIES);
        final String token = data.getStringExtra(EmbeddedBrowserActivity.EXTRA_TOKEN);
        final String loginJson = data.getStringExtra(EmbeddedBrowserActivity.EXTRA_LOGIN_JSON);
        main.post(new Runnable() {
            @Override public void run() {
                if (wv == null) return;
                // New direct (cookie/token) login result from the embedded browser.
                if (provider != null && (cookies != null || token != null || loginJson != null)) {
                    try {
                        JSONObject o = new JSONObject();
                        o.put("provider", provider);
                        if (url != null) o.put("url", url);
                        if (cookies != null) o.put("cookies", cookies);
                        if (token != null) o.put("token", token);
                        if (loginJson != null) {
                            try {
                                JSONObject lj = new JSONObject(loginJson);
                                if (lj.has("accessToken")) o.put("accessToken", lj.optString("accessToken"));
                                if (lj.has("clientId")) o.put("clientId", lj.optString("clientId"));
                                if (lj.has("sp_dc")) o.put("sp_dc", lj.optString("sp_dc"));
                                if (lj.has("sp_key")) o.put("sp_key", lj.optString("sp_key"));
                                if (lj.has("clientToken")) o.put("clientToken", lj.optString("clientToken"));
                                if (lj.has("expirationTimestampMs")) o.put("expiresAt", lj.optLong("expirationTimestampMs"));
                                if (lj.has("profileId")) o.put("profileId", lj.optString("profileId"));
                                if (lj.has("profileName")) o.put("profileName", lj.optString("profileName"));
                                if (lj.has("profileEmail")) o.put("profileEmail", lj.optString("profileEmail"));
                                if (lj.has("profileImage")) o.put("profileImage", lj.optString("profileImage"));
                            } catch (Throwable ignored2) { o.put("loginJson", loginJson); }
                        }
                        // also pass through client_id / expires_at extras if present
                        String cid = data.getStringExtra("client_id");
                        if (cid != null) o.put("clientId", cid);
                        long exp = data.getLongExtra("expires_at", 0L);
                        if (exp > 0) o.put("expiresAt", exp);
                        String js = "window.handleEmbeddedLogin && window.handleEmbeddedLogin(" + o.toString() + ")";
                        wv.evaluateJavascript(js, null);
                    } catch (Throwable ignored) { }
                }
                // Legacy OAuth callback URL (if any).
                if (url != null) {
                    String js = "window.handleNativeOAuthCallback && window.handleNativeOAuthCallback(" + JSONObject.quote(url) + ")";
                    wv.evaluateJavascript(js, null);
                }
            }
        });
    }

    private void handleOAuthIntent(Intent intent) {
        if (intent == null || intent.getData() == null) return;
        Uri data = intent.getData();
        if (!"androidmusic".equals(data.getScheme())) return;
        String link = data.toString();
        if (pageReady) deliverOAuth(link);
        else pendingOAuth = link;
    }

    private void deliverOAuth(final String link) {
        if (wv == null) return;
        main.post(new Runnable() {
            @Override public void run() {
                if (wv != null) {
                    wv.evaluateJavascript("window.__androidOAuth && window.__androidOAuth(" + JSONObject.quote(link) + ")", null);
                }
            }
        });
    }

    private void askNotificationPermission() {
        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            try {
                requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 101);
            } catch (Exception ignored) { }
        }
    }

    @Override
    protected void onDestroy() {
        if (current != null && current.get() == this) current = null;
        if (isFinishing()) PlaybackService.close(this);
        super.onDestroy();
    }

    /** Called by PlaybackService when a media button or the notification is used. */
    static void dispatchMediaAction(final String action, final long positionMs) {
        try {
            final MainActivity a = current != null ? current.get() : null;
            if (a == null) return;
            a.main.post(new Runnable() {
                @Override public void run() {
                    try {
                        if (a.wv == null) return;
                        StringBuilder js = new StringBuilder("window.__androidMedia && window.__androidMedia({action:")
                                .append(JSONObject.quote(action));
                        if ("seek".equals(action)) {
                            js.append(",position:").append(positionMs / 1000.0);
                        }
                        js.append("})");
                        a.wv.evaluateJavascript(js.toString(), null);
                    } catch (Throwable ignored) { }
                }
            });
        } catch (Throwable ignored) { }
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_BACK && wv != null && wv.canGoBack()) {
            wv.goBack();
            return true;
        }
        return super.onKeyDown(keyCode, event);
    }

    private void showFallback() {
        String html = "<!doctype html><html><body style=\"margin:0;height:100vh;display:flex;align-items:center;justify-content:center;"
                + "background:#05050a;color:#fff;font-family:sans-serif;text-align:center\">"
                + "<div><h2>Cannot load Android's music</h2><p>Check your internet connection, then try again.</p>"
                + "<button onclick=\"location.href='" + START_URL + "'\" style=\"padding:12px 26px;border:0;border-radius:999px;"
                + "background:#0a84ff;color:#fff;font-size:16px\">Try again</button></div></body></html>";
        wv.loadDataWithBaseURL(START_URL, html, "text/html", "utf-8", null);
    }

    /* ---------- bundled assets ---------- */

    private WebResourceResponse serveAsset(String rel) {
        try {
            String clean = Uri.decode(rel);
            if (clean.contains("..")) return null;
            InputStream is = getAssets().open("www/" + clean);
            String mime = guessMime(clean);
            String enc = isText(mime) ? "utf-8" : null;
            Map<String, String> headers = new HashMap<>();
            headers.put("Cache-Control", "no-cache");
            return new WebResourceResponse(mime, enc, 200, "OK", headers, is);
        } catch (IOException e) {
            return null;
        }
    }

    private boolean isText(String mime) {
        return mime.startsWith("text/") || mime.contains("javascript") || mime.contains("json") || mime.contains("manifest") || mime.contains("svg");
    }

    private String guessMime(String name) {
        String n = name.toLowerCase();
        if (n.endsWith(".html") || n.endsWith(".htm")) return "text/html";
        if (n.endsWith(".css")) return "text/css";
        if (n.endsWith(".js") || n.endsWith(".mjs")) return "application/javascript";
        if (n.endsWith(".json") || n.endsWith(".webmanifest")) return "application/manifest+json";
        if (n.endsWith(".png")) return "image/png";
        if (n.endsWith(".jpg") || n.endsWith(".jpeg")) return "image/jpeg";
        if (n.endsWith(".webp")) return "image/webp";
        if (n.endsWith(".svg")) return "image/svg+xml";
        if (n.endsWith(".ico")) return "image/x-icon";
        if (n.endsWith(".mp3")) return "audio/mpeg";
        if (n.endsWith(".m4a")) return "audio/mp4";
        if (n.endsWith(".ogg") || n.endsWith(".oga")) return "audio/ogg";
        if (n.endsWith(".flac")) return "audio/flac";
        if (n.endsWith(".wav")) return "audio/wav";
        return "application/octet-stream";
    }

    /* ---------- offline playback with range support ---------- */

    private File fileForKey(String key) {
        try {
            JSONArray arr = new JSONArray(prefs.getString("tracks", "[]"));
            for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.getJSONObject(i);
                if (key.equals(o.optString("key"))) {
                    return new File(musicDir, o.optString("file"));
                }
            }
        } catch (Exception ignored) { }
        return null;
    }

    private WebResourceResponse serveOffline(String key, Map<String, String> reqHeaders) {
        File f = fileForKey(key);
        if (f == null || !f.exists()) {
            return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found",
                    new HashMap<String, String>(), new ByteArrayInputStream("Not found".getBytes(StandardCharsets.UTF_8)));
        }
        try {
            long total = f.length();
            long start = 0;
            long end = total - 1;
            boolean partial = false;
            String range = null;
            if (reqHeaders != null) {
                for (Map.Entry<String, String> e : reqHeaders.entrySet()) {
                    if ("range".equalsIgnoreCase(e.getKey())) { range = e.getValue(); break; }
                }
            }
            if (range != null && range.startsWith("bytes=")) {
                String spec = range.substring(6).trim();
                String[] parts = spec.split("-", -1);
                if (parts.length == 2) {
                    if (!parts[0].isEmpty()) {
                        start = Long.parseLong(parts[0]);
                        if (!parts[1].isEmpty()) end = Math.min(Long.parseLong(parts[1]), total - 1);
                    } else if (!parts[1].isEmpty()) {
                        start = Math.max(0, total - Long.parseLong(parts[1]));
                    }
                    partial = true;
                }
            }
            if (start < 0) start = 0;
            if (end >= total) end = total - 1;
            if (start > end || total == 0) {
                Map<String, String> h = new HashMap<>();
                h.put("Content-Range", "bytes */" + total);
                return new WebResourceResponse(guessMime(f.getName()), null, 416, "Range Not Satisfiable",
                        h, new ByteArrayInputStream(new byte[0]));
            }
            FileInputStream fis = new FileInputStream(f);
            long skipped = 0;
            while (skipped < start) {
                long n = fis.skip(start - skipped);
                if (n <= 0) break;
                skipped += n;
            }
            long len = end - start + 1;
            InputStream is = new BoundedInputStream(fis, len);
            Map<String, String> h = new HashMap<>();
            h.put("Accept-Ranges", "bytes");
            h.put("Content-Length", String.valueOf(len));
            h.put("Access-Control-Allow-Origin", "*");
            h.put("Cache-Control", "no-store");
            String mime = guessMime(f.getName());
            if (partial) {
                h.put("Content-Range", "bytes " + start + "-" + end + "/" + total);
                return new WebResourceResponse(mime, null, 206, "Partial Content", h, is);
            }
            return new WebResourceResponse(mime, null, 200, "OK", h, is);
        } catch (Exception e) {
            Log.w(TAG, "serveOffline failed", e);
            return null;
        }
    }

    private static class BoundedInputStream extends InputStream {
        private final InputStream in;
        private long remaining;
        BoundedInputStream(InputStream in, long limit) { this.in = in; this.remaining = limit; }
        @Override public int read() throws IOException {
            if (remaining <= 0) return -1;
            int b = in.read();
            if (b >= 0) remaining--;
            return b;
        }
        @Override public int read(byte[] b, int off, int len) throws IOException {
            if (remaining <= 0) return -1;
            int n = in.read(b, off, (int) Math.min(len, remaining));
            if (n > 0) remaining -= n;
            return n;
        }
        @Override public void close() throws IOException { in.close(); }
    }

    /* ---------- JS bridge ---------- */

    private void emit(String jsObject) {
        final String js = "window.__androidOffline && window.__androidOffline(" + jsObject + ")";
        main.post(new Runnable() {
            @Override public void run() {
                if (wv != null) wv.evaluateJavascript(js, null);
            }
        });
    }

    private JSONArray loadTracks() {
        try { return new JSONArray(prefs.getString("tracks", "[]")); }
        catch (Exception e) { return new JSONArray(); }
    }

    private void saveTracks(JSONArray arr) {
        prefs.edit().putString("tracks", arr.toString()).apply();
    }

    private class Bridge {
        @JavascriptInterface
        public String listSaved() {
            synchronized (lock) { return loadTracks().toString(); }
        }

        @JavascriptInterface
        public boolean isApk() { return true; }

        @JavascriptInterface
        public String getStorage() {
            try {
                StatFs sf = new StatFs(musicDir.getAbsolutePath());
                JSONObject o = new JSONObject();
                o.put("free", sf.getAvailableBytes());
                o.put("total", sf.getTotalBytes());
                o.put("dir", musicDir.getAbsolutePath());
                return o.toString();
            } catch (Exception e) { return "{}"; }
        }

        @JavascriptInterface
        public void saveTrack(final String key, final String url, final String trackJson) {
            if (key == null || url == null) return;
            new Thread(new Runnable() {
                @Override public void run() { download(key, url, trackJson); }
            }).start();
        }

        @JavascriptInterface
        public void deleteSaved(final String key) {
            if (key == null) return;
            synchronized (lock) {
                JSONArray arr = loadTracks();
                JSONArray keep = new JSONArray();
                for (int i = 0; i < arr.length(); i++) {
                    try {
                        JSONObject o = arr.getJSONObject(i);
                        if (key.equals(o.optString("key"))) {
                            File f = new File(musicDir, o.optString("file"));
                            if (f.exists()) f.delete();
                        } else {
                            keep.put(o);
                        }
                    } catch (Exception ignored) { }
                }
                saveTracks(keep);
            }
            emit("{\"type\":\"deleted\",\"key\":" + JSONObject.quote(key) + "}");
        }

        @JavascriptInterface
        public void updateMedia(final String json) {
            try {
                JSONObject o = new JSONObject(json == null ? "{}" : json);
                PlaybackService.update(MainActivity.this, o);
            } catch (Exception e) {
                Log.w(TAG, "updateMedia failed", e);
            }
        }

        /** Open an external https page (sign-in) in the system browser / Chrome Custom Tab. */
        @JavascriptInterface
        public boolean openUrl(final String url) {
            if (url == null || !(url.startsWith("https://") || url.startsWith("http://"))) return false;
            try {
                final Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                i.addCategory(Intent.CATEGORY_BROWSABLE);
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                if (i.resolveActivity(getPackageManager()) == null) return false;
                main.post(new Runnable() {
                    @Override public void run() {
                        try { startActivity(i); } catch (Exception e) { Log.w(TAG, "openUrl failed", e); }
                    }
                });
                return true;
            } catch (Exception e) {
                Log.w(TAG, "openUrl failed", e);
                return false;
            }
        }

        /** Open the embedded browser for sign-in (Spotify, Deezer, plugins). */
        @JavascriptInterface
        public boolean openAuthBrowser(final String url, final String provider) {
            if (url == null || !(url.startsWith("https://") || url.startsWith("http://"))) return false;
            try {
                final Intent i = new Intent(MainActivity.this, EmbeddedBrowserActivity.class);
                i.putExtra(EmbeddedBrowserActivity.EXTRA_START_URL, url);
                i.putExtra(EmbeddedBrowserActivity.EXTRA_PROVIDER, provider == null ? "" : provider);
                main.post(new Runnable() {
                    @Override public void run() {
                        try { startActivityForResult(i, REQ_AUTH_BROWSER); } catch (Exception e) { Log.w(TAG, "openAuthBrowser failed", e); }
                    }
                });
                return true;
            } catch (Exception e) {
                Log.w(TAG, "openAuthBrowser failed", e);
                return false;
            }
        }

        /** Track info for the media card. durationMs is in milliseconds. */
        @JavascriptInterface
        public void updateMetadata(final String title, final String artist, final String album,
                                   final String artwork, final double durationMs) {
            try {
                JSONObject o = new JSONObject();
                o.put("title", title == null ? "" : title);
                o.put("artist", artist == null ? "" : artist);
                o.put("album", album == null ? "" : album);
                o.put("artwork", artwork == null ? "" : artwork);
                o.put("duration", Math.max(0, durationMs) / 1000.0);
                PlaybackService.update(MainActivity.this, o);
            } catch (Exception e) {
                Log.w(TAG, "updateMetadata failed", e);
            }
        }

        /** Play/pause state and position for the media card and seek bar. Values are in milliseconds. */
        @JavascriptInterface
        public void updatePlaybackState(final boolean playing, final double positionMs, final double durationMs) {
            try {
                JSONObject o = new JSONObject();
                o.put("playing", playing);
                o.put("position", Math.max(0, positionMs) / 1000.0);
                o.put("duration", Math.max(0, durationMs) / 1000.0);
                PlaybackService.update(MainActivity.this, o);
            } catch (Exception e) {
                Log.w(TAG, "updatePlaybackState failed", e);
            }
        }

        @JavascriptInterface
        public void clearSaved() {
            synchronized (lock) {
                JSONArray arr = loadTracks();
                for (int i = 0; i < arr.length(); i++) {
                    try {
                        File f = new File(musicDir, arr.getJSONObject(i).optString("file"));
                        if (f.exists()) f.delete();
                    } catch (Exception ignored) { }
                }
                saveTracks(new JSONArray());
            }
            emit("{\"type\":\"cleared\"}");
        }

        @JavascriptInterface
        public void setYouTubeCookies(final String cookies) {
            try { prefs.edit().putString("ytcookies", cookies == null ? "" : cookies).apply(); } catch (Exception ignored) { }
        }

        @JavascriptInterface
        public String getYouTubeCookies() {
            try { return prefs.getString("ytcookies", ""); } catch (Exception e) { return ""; }
        }

        @JavascriptInterface
        public boolean isLowRamDevice() {
            try {
                android.app.ActivityManager am = (android.app.ActivityManager) getSystemService(ACTIVITY_SERVICE);
                if (am != null) return am.isLowRamDevice();
            } catch (Exception ignored) { }
            return false;
        }

        @JavascriptInterface
        public String youtubeMusicFetch(final String path, final String bodyJson) {
            try {
                String cookies = "";
                try { cookies = prefs.getString("ytcookies", ""); } catch (Exception ignored) { }
                // SAPISID
                String sapisid = extractCookie(cookies, "SAPISID");
                if (sapisid.isEmpty()) sapisid = extractCookie(cookies, "__Secure-3PAPISID");
                if (sapisid.isEmpty()) sapisid = extractCookie(cookies, "__Secure-1PAPISID");
                long ts = System.currentTimeMillis() / 1000L;
                String toHash = ts + " " + sapisid + " " + "https://music.youtube.com";
                String sha1 = sha1Hex(toHash);
                String auth = "SAPISIDHASH " + ts + "_" + sha1;

                String p = (path == null || path.isEmpty()) ? "/" : path;
                if (!p.startsWith("/")) p = "/" + p;
                java.net.URL u = new java.net.URL("https://music.youtube.com" + p);
                java.net.HttpURLConnection con = (java.net.HttpURLConnection) u.openConnection();
                con.setRequestMethod("POST");
                con.setDoOutput(true);
                con.setConnectTimeout(20000);
                con.setReadTimeout(20000);
                con.setRequestProperty("Content-Type", "application/json");
                con.setRequestProperty("Cookie", cookies);
                con.setRequestProperty("Authorization", auth);
                con.setRequestProperty("X-Goog-AuthUser", "0");
                con.setRequestProperty("Origin", "https://music.youtube.com");
                con.setRequestProperty("Referer", "https://music.youtube.com/");
                con.setRequestProperty("X-YouTube-Client-Name", "67");
                con.setRequestProperty("X-YouTube-Client-Version", "1.20261213.16.00");
                byte[] b = (bodyJson == null ? "{}" : bodyJson).getBytes(java.nio.charset.StandardCharsets.UTF_8);
                java.io.OutputStream os = con.getOutputStream();
                os.write(b);
                os.flush();
                os.close();
                int code = con.getResponseCode();
                java.io.InputStream is = (code >= 200 && code < 300) ? con.getInputStream() : con.getErrorStream();
                StringBuilder sb = new StringBuilder();
                if (is != null) {
                    java.io.BufferedReader br = new java.io.BufferedReader(new java.io.InputStreamReader(is, java.nio.charset.StandardCharsets.UTF_8));
                    String line;
                    while ((line = br.readLine()) != null) { sb.append(line); }
                    br.close();
                }
                con.disconnect();
                if (code >= 400) {
                    return "{\"status\":" + code + ",\"error\":\"HTTP " + code + "\"}";
                }
                if (sb.length() == 0) return "{}";
                return sb.toString();
            } catch (Exception e) {
                return "{\"error\":\"" + (e.getMessage() == null ? "fetch failed" : e.getMessage().replace("\"", "\\\"")) + "\"}";
            }
        }
    }

    /* ---------- YouTube audio-only stream resolution (no video stream/page) ---------- */

    private String httpText(String method, String url, String body, String ua, Map<String, String> headers, int timeoutMs) {
        HttpURLConnection con = null;
        try {
            con = (HttpURLConnection) new URL(url).openConnection();
            con.setRequestMethod(method);
            con.setConnectTimeout(timeoutMs);
            con.setReadTimeout(timeoutMs);
            con.setInstanceFollowRedirects(true);
            if (ua != null) con.setRequestProperty("User-Agent", ua);
            con.setRequestProperty("Accept", "application/json");
            if (headers != null) {
                for (Map.Entry<String, String> e : headers.entrySet()) con.setRequestProperty(e.getKey(), e.getValue());
            }
            if (body != null) {
                con.setDoOutput(true);
                con.setRequestProperty("Content-Type", "application/json");
                byte[] b = body.getBytes(StandardCharsets.UTF_8);
                OutputStream os = con.getOutputStream();
                os.write(b); os.flush(); os.close();
            }
            int code = con.getResponseCode();
            InputStream is = (code >= 200 && code < 300) ? con.getInputStream() : con.getErrorStream();
            StringBuilder sb = new StringBuilder();
            if (is != null) {
                java.io.BufferedReader br = new java.io.BufferedReader(new java.io.InputStreamReader(is, StandardCharsets.UTF_8));
                String line;
                while ((line = br.readLine()) != null) sb.append(line);
                br.close();
            }
            if (code < 200 || code >= 300 || sb.length() == 0) return null;
            return sb.toString();
        } catch (Exception e) {
            return null;
        } finally {
            if (con != null) con.disconnect();
        }
    }

    private String xmlEscape(String s) {
        return s == null ? "" : s.replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", " ").replace("\r", " ");
    }

    private String audioJson(String url, String mime, long bitrate, String source) {
        try {
            JSONObject o = new JSONObject();
            o.put("url", url == null ? "" : url);
            o.put("mimeType", mime == null || mime.isEmpty() ? "audio/mp4" : mime);
            o.put("bitrate", bitrate);
            o.put("source", source == null ? "Audio" : source);
            return o.toString();
        } catch (Exception e) {
            return "{\"error\":\"json\"}";
        }
    }

    private String pickAudioFromArray(JSONArray arr, String source, boolean typeField) {
        if (arr == null) return null;
        String bestUrl = null, bestMime = null;
        double bestScore = -1;
        for (int i = 0; i < arr.length(); i++) {
            JSONObject f = arr.optJSONObject(i);
            if (f == null) continue;
            String mime = typeField ? f.optString("type", "") : f.optString("mimeType", "");
            if (mime == null || !mime.toLowerCase().startsWith("audio/")) continue;
            String url = f.optString("url", "");
            if (url.isEmpty()) {
                String cipher = f.optString("signatureCipher", f.optString("cipher", ""));
                if (!cipher.isEmpty()) {
                    try {
                        String[] pairs = cipher.split("&");
                        String cu = "", cs = "";
                        for (String p : pairs) {
                            if (p.startsWith("url=")) cu = Uri.decode(p.substring(4));
                            else if (p.startsWith("s=")) cs = Uri.decode(p.substring(2));
                        }
                        if (!cu.isEmpty()) url = cu + (cs.isEmpty() ? "" : "&signature=" + Uri.encode(cs));
                    } catch (Exception ignored) { }
                }
            }
            if (url.isEmpty()) continue;
            double br = f.optDouble("bitrate", f.optDouble("averageBitrate", 0));
            double score = br > 0 ? br : 128000;
            // Prefer opus/webm slightly at similar bitrate.
            if (mime.toLowerCase().contains("opus") || mime.toLowerCase().contains("webm")) score *= 0.98;
            if (score > bestScore) { bestScore = score; bestUrl = url; bestMime = mime; }
        }
        if (bestUrl == null) return null;
        return audioJson(bestUrl, bestMime, bestScore > 0 ? Math.round(bestScore) : 0, source);
    }

    private String innerTubeAudio(String videoId) {
        // Audio-friendly clients. ANDROID_VR serves direct signed audio URLs without
        // cipher decoding or PO token; the others are fallbacks (all cookie-free).
        String[] names = {"ANDROID_VR", "ANDROID", "IOS_PRODUCER"};
        String[] versions = {"1.65.10", "21.26.364", "0.147.945"};
        String[] clientIds = {"28", "3", "5"};
        String[] uas = {
            "com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12; en_US) gzip",
            "com.google.android.youtube/21.26.364 (Linux; U; Android 11) gzip",
            "com.google.ios.youtube/0.147.945 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X; en_US)"
        };
        String endpoint = "https://www.youtube.com/youtubei/v1/player?key=AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8&prettyPrint=false";
        for (int i = 0; i < names.length; i++) {
            try {
                JSONObject client = new JSONObject();
                client.put("clientName", names[i]);
                client.put("clientVersion", versions[i]);
                client.put("hl", "en");
                client.put("gl", "US");
                if ("ANDROID_VR".equals(names[i])) {
                    client.put("deviceMake", "Oculus");
                    client.put("deviceModel", "Quest 3");
                    client.put("androidSdkVersion", 32);
                    client.put("osName", "Android");
                    client.put("osVersion", "12L");
                } else if ("ANDROID".equals(names[i])) {
                    client.put("androidSdkVersion", 30);
                    client.put("osName", "Android");
                    client.put("osVersion", "11");
                } else {
                    client.put("deviceMake", "Apple");
                    client.put("deviceModel", "iPhone16,2");
                    client.put("osName", "iPhone");
                    client.put("osVersion", "18.3.2.22D82");
                }
                JSONObject ctx = new JSONObject();
                ctx.put("client", client);
                JSONObject body = new JSONObject();
                body.put("context", ctx);
                body.put("videoId", videoId);
                body.put("contentCheckOk", true);
                body.put("racyCheckOk", true);
                Map<String, String> headers = new HashMap<>();
                headers.put("X-YouTube-Client-Name", clientIds[i]);
                headers.put("X-YouTube-Client-Version", versions[i]);
                headers.put("Accept-Language", "en-US,en;q=0.9");
                String txt = httpText("POST", endpoint, body.toString(), uas[i], headers, 7000);
                if (txt == null) continue;
                JSONObject data = new JSONObject(txt);
                JSONObject streaming = data.optJSONObject("streamingData");
                if (streaming == null) continue;
                // Ignore video formats and adPlacements/adSlots; use audio-only adaptive formats.
                String pick = pickAudioFromArray(streaming.optJSONArray("adaptiveFormats"), "InnerTube", false);
                if (pick != null) return pick;
            } catch (Exception ignored) { }
        }
        return null;
    }

    private String pipedAudio(String videoId) {
        String[] bases = {
            "https://pipedapi.kavin.rocks", "https://pipedapi.adminforge.de", "https://pipedapi.leptons.xyz",
            "https://pipedapi.ducks.party"
        };
        for (String base : bases) {
            try {
                String txt = httpText("GET", base + "/streams/" + Uri.encode(videoId), null, "Mozilla/5.0", null, 4500);
                if (txt == null) continue;
                JSONObject data = new JSONObject(txt);
                JSONArray streams = data.optJSONArray("audioStreams");
                if (streams == null) streams = data.optJSONArray("audio_streams");
                String pick = pickAudioFromArray(streams, "Piped", false);
                if (pick != null) return pick;
            } catch (Exception ignored) { }
        }
        return null;
    }

    private String invidiousAudio(String videoId) {
        String[] bases = {
            "https://inv.nadeko.net", "https://invidious.nerdvpn.de", "https://yewtu.be",
            "https://invidious.f5.si"
        };
        for (String base : bases) {
            try {
                String txt = httpText("GET", base + "/api/v1/videos/" + Uri.encode(videoId), null, "Mozilla/5.0", null, 4500);
                if (txt == null) continue;
                JSONObject data = new JSONObject(txt);
                JSONArray formats = data.optJSONArray("adaptiveFormats");
                String pick = pickAudioFromArray(formats, "Invidious", true);
                if (pick != null) return pick;
            } catch (Exception ignored) { }
        }
        return null;
    }

    @JavascriptInterface
    public String resolveYouTubeAudio(final String videoId) {
        String id = videoId == null ? "" : videoId.trim();
        if (!id.matches("[a-zA-Z0-9_-]{11}")) return "{\"error\":\"bad id\"}";
        synchronized (audioCache) {
            if (audioCache.containsKey(id)) return audioCache.get(id);
        }
        String out = innerTubeAudio(id);
        if (out == null) out = pipedAudio(id);
        if (out == null) out = invidiousAudio(id);
        if (out == null) out = "{\"error\":\"no audio stream\"}";
        synchronized (audioCache) {
            if (audioCache.size() > 60) audioCache.clear();
            audioCache.put(id, out);
        }
        return out;
    }

    private String extFor(String mime, String url) {
        String m = mime == null ? "" : mime.toLowerCase();
        if (m.contains("mpeg") || m.contains("mp3")) return ".mp3";
        if (m.contains("mp4") || m.contains("m4a") || m.contains("aac")) return ".m4a";
        if (m.contains("ogg") || m.contains("opus")) return ".ogg";
        if (m.contains("flac")) return ".flac";
        if (m.contains("wav")) return ".wav";
        String u = url == null ? "" : url.toLowerCase();
        if (u.contains(".m4a")) return ".m4a";
        if (u.contains(".ogg") || u.contains(".opus")) return ".ogg";
        if (u.contains(".flac")) return ".flac";
        if (u.contains(".wav")) return ".wav";
        return ".mp3";
    }

    private void download(String key, String url, String trackJson) {
        File tmp = null;
        HttpURLConnection con = null;
        try {
            synchronized (lock) {
                JSONArray arr = loadTracks();
                for (int i = 0; i < arr.length(); i++) {
                    if (key.equals(arr.getJSONObject(i).optString("key"))) {
                        emit("{\"type\":\"saved\",\"key\":" + JSONObject.quote(key) + "}");
                        return;
                    }
                }
            }
            String id = UUID.nameUUIDFromBytes(key.getBytes(StandardCharsets.UTF_8)).toString();
            tmp = new File(musicDir, id + ".part");

            con = (HttpURLConnection) new URL(url).openConnection();
            con.setInstanceFollowRedirects(true);
            con.setConnectTimeout(20000);
            con.setReadTimeout(60000);
            con.setRequestProperty("User-Agent", "AndroidMusic/1.0");
            con.setRequestProperty("Accept", "audio/*,*/*");
            int code = con.getResponseCode();
            if (code < 200 || code >= 300) throw new IOException("HTTP " + code);

            String mime = con.getContentType();
            long total = con.getContentLengthLong();
            InputStream in = con.getInputStream();
            OutputStream out = new FileOutputStream(tmp);
            byte[] buf = new byte[65536];
            long done = 0;
            long lastEmit = 0;
            int n;
            while ((n = in.read(buf)) > 0) {
                out.write(buf, 0, n);
                done += n;
                long now = System.currentTimeMillis();
                if (now - lastEmit > 600) {
                    lastEmit = now;
                    int pct = total > 0 ? (int) Math.min(100, (done * 100 / total)) : -1;
                    emit("{\"type\":\"progress\",\"key\":" + JSONObject.quote(key) + ",\"loaded\":" + done + ",\"total\":" + total + ",\"pct\":" + pct + "}");
                }
            }
            out.flush();
            out.close();
            in.close();

            String ext = extFor(mime, url);
            File dest = new File(musicDir, id + ext);
            if (dest.exists()) dest.delete();
            if (!tmp.renameTo(dest)) {
                // Cross-directory rename can fail; copy then delete.
                FileInputStream fin = new FileInputStream(tmp);
                FileOutputStream fout = new FileOutputStream(dest);
                byte[] b = new byte[65536];
                int r;
                while ((r = fin.read(b)) > 0) fout.write(b, 0, r);
                fin.close();
                fout.close();
                tmp.delete();
            }

            JSONObject entry = new JSONObject();
            entry.put("key", key);
            entry.put("file", dest.getName());
            entry.put("size", done);
            entry.put("savedAt", System.currentTimeMillis());
            try { entry.put("track", new JSONObject(trackJson)); } catch (Exception e) { entry.put("track", new JSONObject()); }
            synchronized (lock) {
                JSONArray arr = loadTracks();
                JSONArray next = new JSONArray();
                boolean replaced = false;
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject o = arr.getJSONObject(i);
                    if (key.equals(o.optString("key"))) { next.put(entry); replaced = true; }
                    else next.put(o);
                }
                if (!replaced) next.put(entry);
                saveTracks(next);
            }
            emit("{\"type\":\"saved\",\"key\":" + JSONObject.quote(key) + ",\"size\":" + done + "}");
        } catch (Exception e) {
            Log.w(TAG, "download failed", e);
            if (tmp != null && tmp.exists()) tmp.delete();
            emit("{\"type\":\"error\",\"key\":" + JSONObject.quote(key) + ",\"message\":" + JSONObject.quote(String.valueOf(e.getMessage())) + "}");
        } finally {
            if (con != null) con.disconnect();
        }
    }


    @JavascriptInterface
    public void postTestNotification() {
        try {
            org.json.JSONObject o = new org.json.JSONObject();
            o.put("title", "Test media notification");
            o.put("artist", "Android's music");
            o.put("album", "Diagnostics");
            o.put("playing", false);
            o.put("duration", 0);
            o.put("position", 0);
            PlaybackService.update(MainActivity.this, o);
        } catch (Exception e) {
            Log.w(TAG, "postTestNotification failed", e);
        }
    }

    @JavascriptInterface
    public boolean areNotificationsEnabled() {
        try {
            android.app.NotificationManager nm = (android.app.NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            if (nm != null) return nm.areNotificationsEnabled();
        } catch (Exception ignored) { }
        return true;
    }

    @JavascriptInterface
    public String getLastSpotifyStep() {
        try { return getSharedPreferences("diag", MODE_PRIVATE).getString("lastSpotifyStep", ""); }
        catch (Exception e) { return ""; }
    }

    @JavascriptInterface
    public String getLastSpotifyHttp() {
        try { return getSharedPreferences("diag", MODE_PRIVATE).getString("lastSpotifyHttp", ""); }
        catch (Exception e) { return ""; }
    }

    @JavascriptInterface
    public String getLastSpotifyError() {
        try { return getSharedPreferences("diag", MODE_PRIVATE).getString("lastSpotifyError", ""); }
        catch (Exception e) { return ""; }
    }

    @JavascriptInterface
    public String getLastGoogleStep() {
        try { return getSharedPreferences("diag", MODE_PRIVATE).getString("lastGoogleStep", ""); }
        catch (Exception e) { return ""; }
    }

    @JavascriptInterface
    public String getLastGoogleError() {
        try { return getSharedPreferences("diag", MODE_PRIVATE).getString("lastGoogleError", ""); }
        catch (Exception e) { return ""; }
    }

    @JavascriptInterface
    public String getLastError() {
        try { return getSharedPreferences("diag", MODE_PRIVATE).getString("lastNotifError", ""); }
        catch (Exception e) { return ""; }
    }

    @JavascriptInterface
    public String spotifyGetAccessToken(final String cookie) {
        try {
            String c = cookie == null ? "" : cookie;
            String clientToken = "";
            try {
                java.net.URL ctu = new java.net.URL("https://clienttoken.spotify.com/v1/clienttoken");
                java.net.HttpURLConnection ctc = (java.net.HttpURLConnection) ctu.openConnection();
                ctc.setRequestMethod("POST");
                ctc.setConnectTimeout(20000);
                ctc.setReadTimeout(20000);
                ctc.setRequestProperty("Content-Type", "application/json");
                ctc.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36");
                ctc.setDoOutput(true);
                byte[] ctb = "{\"client_data\":{\"client_version\":\"1.2.40.145.g0d0c5b3a\",\"client_id\":\"d8a5ed958d274c2e8ee717e6a4b097cd\",\"js_sdk_data\":{\"device_brand\":\"unknown\",\"device_model\":\"unknown\",\"os\":\"windows\",\"os_version\":\"NT 10.0\"}}}".getBytes(java.nio.charset.StandardCharsets.UTF_8);
                ctc.getOutputStream().write(ctb);
                if (ctc.getResponseCode() >= 200 && ctc.getResponseCode() < 300) {
                    StringBuilder ctsb = new StringBuilder();
                    java.io.BufferedReader ctbr = new java.io.BufferedReader(new java.io.InputStreamReader(ctc.getInputStream(), java.nio.charset.StandardCharsets.UTF_8));
                    String ctl; while ((ctl = ctbr.readLine()) != null) ctsb.append(ctl);
                    ctbr.close();
                    org.json.JSONObject cto = new org.json.JSONObject(ctsb.toString());
                    org.json.JSONObject granted = cto.optJSONObject("granted_token");
                    if (granted != null) clientToken = granted.optString("token", "");
                }
                ctc.disconnect();
            } catch (Exception ignored) { }
            java.net.URL u = new java.net.URL("https://open.spotify.com/get_access_token?reason=transport&productType=web_player");
            java.net.HttpURLConnection con = (java.net.HttpURLConnection) u.openConnection();
            con.setRequestMethod("GET");
            con.setConnectTimeout(20000);
            con.setReadTimeout(20000);
            con.setRequestProperty("Cookie", c);
            con.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36");
            con.setRequestProperty("Accept", "application/json");
            con.setRequestProperty("app-platform", "WebPlayer");
            con.setRequestProperty("origin", "https://open.spotify.com");
            con.setRequestProperty("referer", "https://open.spotify.com/");
            if (!clientToken.isEmpty()) con.setRequestProperty("client-token", clientToken);
            int code = con.getResponseCode();
            java.io.InputStream is = (code >= 200 && code < 300) ? con.getInputStream() : con.getErrorStream();
            StringBuilder sb = new StringBuilder();
            if (is != null) {
                java.io.BufferedReader br = new java.io.BufferedReader(new java.io.InputStreamReader(is, java.nio.charset.StandardCharsets.UTF_8));
                String line;
                while ((line = br.readLine()) != null) { sb.append(line); }
                br.close();
            }
            con.disconnect();
            if (code >= 400) return "{\"status\":" + code + ",\"error\":\"HTTP " + code + "\"}";
            if (sb.length() == 0) return "{}";
            return sb.toString();
        } catch (Exception e) {
            return "{\"error\":\"" + (e.getMessage() == null ? "fetch failed" : e.getMessage().replace("\"", "\\\"")) + "\"}";
        }
    }

    private String extractCookie(String cookies, String name) {
        if (cookies == null || name == null) return "";
        String[] parts = cookies.split(";");
        for (String part : parts) {
            String t = part.trim();
            if (t.toLowerCase().startsWith(name.toLowerCase() + "=")) {
                return t.substring(name.length() + 1).trim();
            }
        }
        return "";
    }

    private String sha1Hex(String input) {
        try {
            java.security.MessageDigest md = java.security.MessageDigest.getInstance("SHA-1");
            byte[] d = md.digest((input == null ? "" : input).getBytes(java.nio.charset.StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder();
            for (byte x : d) sb.append(String.format("%02x", x));
            return sb.toString();
        } catch (Exception e) { return ""; }
    }
}
