package com.junepo.androidmusic;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.media.AudioAttributes;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.util.Log;
import android.view.View;
import android.widget.RemoteViews;

import org.json.JSONObject;

import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * Media card + system media session for the APK.
 * Two layers work together:
 * 1. A custom notification card (RemoteViews) with a visible seek bar, time
 *    labels, album line (hidden when empty) and prev / play-pause / next buttons.
 * 2. The system MediaSession metadata and playback state. This gives the phone's
 *    control panel, lock screen and Bluetooth the title, artist, album, cover,
 *    play/pause state and a working seek bar.
 * The WebView keeps playing the audio; this service keeps the process alive
 * while playing and sends button presses back to JS.
 */
public class PlaybackService extends Service {
    private static final String TAG = "AndroidMusic";
    private static final String CHANNEL_ID = "playback";
    private static final int NOTIF_ID = 4211;
    private static final String DEFAULT_TITLE = "Android's music";
    private static final int ACCENT = 0xFF4DA3FF;

    public static final String ACTION_UPDATE = "com.junepo.androidmusic.action.UPDATE";
    public static final String ACTION_PREV = "com.junepo.androidmusic.action.PREV";
    public static final String ACTION_TOGGLE = "com.junepo.androidmusic.action.TOGGLE";
    public static final String ACTION_NEXT = "com.junepo.androidmusic.action.NEXT";
    public static final String ACTION_SEEK = "com.junepo.androidmusic.action.SEEK";
    public static final String ACTION_CLOSE = "com.junepo.androidmusic.action.CLOSE";

    private static volatile boolean running = false;

    private MediaSession session;
    private NotificationManager nm;
    private PowerManager.WakeLock wakeLock;
    private final Handler main = new Handler(Looper.getMainLooper());
    private boolean foreground = false;
    private boolean shown = false;
    private String notifiedKey = "";

    private String title = "";
    private String artist = "";
    private String album = "";
    private String artworkUrl = "";
    private boolean playing = false;
    private boolean live = false;
    private long durationMs = 0;
    private long positionMs = 0;
    private long positionAt = 0; // System clock time when positionMs was received
    private Bitmap art = null;
    private String artForUrl = "";
    private Thread artThread;

    /** Send a new player state from the WebView. Missing keys keep their old value. */
    public static void update(Context ctx, JSONObject data) {
        try {
            Intent i = new Intent(ctx, PlaybackService.class);
            i.setAction(ACTION_UPDATE);
            i.putExtra("data", data.toString());
            if (Build.VERSION.SDK_INT >= 26 && !running) {
                i.putExtra("fgs", true);
                ctx.startForegroundService(i);
            } else {
                ctx.startService(i);
            }
        } catch (Exception e) {
            Log.w(TAG, "playback service start failed", e);
        }
    }

    /** Remove the notification and stop the service (app closed). */
    public static void close(Context ctx) {
        try {
            ctx.stopService(new Intent(ctx, PlaybackService.class));
        } catch (Exception e) {
            Log.w(TAG, "playback service stop failed", e);
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        running = true;
        nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        try { ensureChannel(); } catch (Throwable ignored) { }

        session = new MediaSession(this, "AndroidMusic");
        session.setFlags(MediaSession.FLAG_HANDLES_MEDIA_BUTTONS | MediaSession.FLAG_HANDLES_TRANSPORT_CONTROLS);
        session.setPlaybackToLocal(new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                .build());
        session.setCallback(new MediaSession.Callback() {
            @Override public void onPlay() { try { MainActivity.dispatchMediaAction("play", -1); } catch (Throwable ignored) { } }
            @Override public void onPause() { try { MainActivity.dispatchMediaAction("pause", -1); } catch (Throwable ignored) { } }
            @Override public void onStop() { try { MainActivity.dispatchMediaAction("pause", -1); } catch (Throwable ignored) { } }
            @Override public void onSkipToNext() { try { MainActivity.dispatchMediaAction("next", -1); } catch (Throwable ignored) { } }
            @Override public void onSkipToPrevious() { try { MainActivity.dispatchMediaAction("prev", -1); } catch (Throwable ignored) { } }
            @Override public void onSeekTo(long pos) { try { MainActivity.dispatchMediaAction("seek", pos); } catch (Throwable ignored) { } }
        });
        try { session.setActive(true); } catch (Throwable ignored) { }

        PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
        if (pm != null) {
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "AndroidMusic:playback");
            wakeLock.setReferenceCounted(false);
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : null;

        if (ACTION_CLOSE.equals(action)) {
            stopSelf();
            return START_NOT_STICKY;
        }
        if (ACTION_PREV.equals(action)) {
            MainActivity.dispatchMediaAction("prev", -1);
            return START_NOT_STICKY;
        }
        if (ACTION_NEXT.equals(action)) {
            MainActivity.dispatchMediaAction("next", -1);
            return START_NOT_STICKY;
        }
        if (ACTION_TOGGLE.equals(action)) {
            MainActivity.dispatchMediaAction("toggle", -1);
            return START_NOT_STICKY;
        }
        if (ACTION_SEEK.equals(action)) {
            MainActivity.dispatchMediaAction("seek", intent.getLongExtra("position", 0));
            return START_NOT_STICKY;
        }

        if (ACTION_UPDATE.equals(action)) {
            parse(intent.getStringExtra("data"));
            ensureArt();
            updateSession();

            boolean forceFgs = intent.getBooleanExtra("fgs", false);
            String key = buildNotifKey();
            boolean dirty = !key.equals(notifiedKey) || !shown;
            try {
                Notification n = buildNotification();
                if (n == null) n = fallbackNotification();
                if (n == null) { restartTick(); return START_NOT_STICKY; }
                if (playing) {
                    if (!foreground) {
                        try {
                            startForeground(NOTIF_ID, n);
                            foreground = true;
                            shown = true;
                            notifiedKey = key;
                        } catch (Exception fe) {
                            // Background start limit (Android 12+): still show the card.
                            Log.w(TAG, "startForeground failed", fe);
                            foreground = false;
                            if (dirty) {
                                nm.notify(NOTIF_ID, n);
                                shown = true;
                                notifiedKey = key;
                            }
                        }
                    } else if (dirty) {
                        nm.notify(NOTIF_ID, n);
                        shown = true;
                        notifiedKey = key;
                    }
                    if (wakeLock != null && !wakeLock.isHeld()) {
                        wakeLock.acquire(6 * 60 * 60 * 1000L);
                    }
                } else {
                    // Paused: keep the card in the control panel, but let the foreground go.
                    if (forceFgs && !foreground) {
                        // A service started with startForegroundService must enter foreground.
                        try {
                            startForeground(NOTIF_ID, n);
                            shown = true;
                            notifiedKey = key;
                        } catch (Exception fe) {
                            Log.w(TAG, "startForeground failed", fe);
                        }
                    } else if (dirty) {
                        nm.notify(NOTIF_ID, n);
                        shown = true;
                        notifiedKey = key;
                    }
                    if (foreground) {
                        stopForeground(STOP_FOREGROUND_DETACH);
                        foreground = false;
                    }
                    if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
                }
            } catch (Exception e) {
                Log.w(TAG, "notification update failed", e);
                try {
                    getSharedPreferences("diag", Context.MODE_PRIVATE).edit().putString("lastNotifError", String.valueOf(e)).apply();
                } catch (Throwable ignored) { }
            }
            restartTick();
        }
        return START_NOT_STICKY;
    }

    @Override
    public void onDestroy() {
        running = false;
        main.removeCallbacks(tick);
        try {
            if (nm != null) nm.cancel(NOTIF_ID);
            if (session != null) {
                session.setActive(false);
                session.release();
                session = null;
            }
            if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        } catch (Exception ignored) { }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    /* ---------- progress tick ---------- */

    /** Re-post the card every second while playing so the seek bar moves. */
    private final Runnable tick = new Runnable() {
        @Override public void run() {
            main.removeCallbacks(this);
            if (!running || !playing || !shown || nm == null || session == null) return;
            try {
                updateSession();
                if (!(title.isEmpty() && artist.isEmpty())) {
                    Notification bn = buildNotification();
                    if (bn != null) nm.notify(NOTIF_ID, bn);
                }
            } catch (Throwable e) {
                Log.w(TAG, "progress tick failed", e);
            }
            if (running && playing && shown) main.postDelayed(this, 1000);
        }
    };

    private void restartTick() {
        main.removeCallbacks(tick);
        if (playing && shown) main.postDelayed(tick, 1000);
    }

    /* ---------- state ---------- */

    private void parse(String raw) {
        try {
            JSONObject o = new JSONObject(raw == null ? "{}" : raw);
            if (o.has("title")) title = clean(o.optString("title", ""));
            if (o.has("artist")) artist = clean(o.optString("artist", ""));
            if (o.has("album")) album = clean(o.optString("album", ""));
            if (o.has("playing")) playing = o.optBoolean("playing", false);
            if (o.has("live")) live = o.optBoolean("live", false);
            if (o.has("duration")) durationMs = Math.max(0, Math.round(o.optDouble("duration", 0) * 1000));
            if (o.has("position")) {
                positionMs = Math.max(0, Math.round(o.optDouble("position", 0) * 1000));
                positionAt = System.currentTimeMillis();
            }
            if (o.has("artwork")) {
                String u = o.optString("artwork", "");
                String next = (u != null && (u.startsWith("http://") || u.startsWith("https://"))) ? u : "";
                if (!next.equals(artworkUrl)) {
                    artworkUrl = next;
                    art = null;
                    artForUrl = "";
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "bad media state", e);
        }
    }

    private static String clean(String s) {
        return s == null ? "" : s.trim();
    }

    /** Position to show now: the last value from JS plus the time since then. */
    private long displayPositionMs() {
        long pos = positionMs;
        if (playing && !live && positionAt > 0) {
            long elapsed = System.currentTimeMillis() - positionAt;
            if (elapsed > 0 && elapsed < 15000) pos += elapsed;
        }
        if (!live && durationMs > 0) pos = Math.min(pos, durationMs);
        return Math.max(0, pos);
    }

    private static String formatTime(long ms) {
        long total = Math.max(0, ms / 1000);
        long h = total / 3600;
        long m = (total / 60) % 60;
        long s = total % 60;
        if (h > 0) return String.format(java.util.Locale.US, "%d:%02d:%02d", h, m, s);
        return String.format(java.util.Locale.US, "%d:%02d", m, s);
    }

    private String buildNotifKey() {
        return title + "\u0001" + artist + "\u0001" + album + "\u0001"
                + (playing ? "1" : "0") + "\u0001" + artworkUrl + "\u0001" + (art != null ? "1" : "0");
    }

    private void ensureChannel() {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "Music playback", NotificationManager.IMPORTANCE_DEFAULT);
        ch.setDescription("Playback controls for Android's music");
        ch.setShowBadge(false);
        ch.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        ch.enableVibration(false);
        ch.setSound(null, null);
        nm.createNotificationChannel(ch);
        try {
            if (Build.VERSION.SDK_INT >= 24 && nm != null && !nm.areNotificationsEnabled()) {
                getSharedPreferences("diag", Context.MODE_PRIVATE).edit().putString("lastNotifError", "notifications_disabled").apply();
            }
        } catch (Throwable ignored) { }
    }

    private void updateSession() {
        if (session == null) return;
        try {
            MediaMetadata.Builder mb = new MediaMetadata.Builder()
                    .putString(MediaMetadata.METADATA_KEY_TITLE, title.isEmpty() ? DEFAULT_TITLE : title)
                    .putString(MediaMetadata.METADATA_KEY_ARTIST, artist)
                    .putLong(MediaMetadata.METADATA_KEY_DURATION, live ? 0 : durationMs);
            if (!album.isEmpty()) {
                mb.putString(MediaMetadata.METADATA_KEY_ALBUM, album);
            }
            if (art != null && !art.isRecycled()) {
                mb.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, art);
                mb.putBitmap(MediaMetadata.METADATA_KEY_ART, art);
            }
            session.setMetadata(mb.build());

            long actions = PlaybackState.ACTION_PLAY
                    | PlaybackState.ACTION_PAUSE
                    | PlaybackState.ACTION_PLAY_PAUSE
                    | PlaybackState.ACTION_SKIP_TO_NEXT
                    | PlaybackState.ACTION_SKIP_TO_PREVIOUS
                    | PlaybackState.ACTION_SEEK_TO;
            int state = playing ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED;
            boolean known = !live && durationMs > 0;
            long pos = known ? displayPositionMs() : PlaybackState.PLAYBACK_POSITION_UNKNOWN;
            PlaybackState.Builder pb = new PlaybackState.Builder()
                    .setActions(actions)
                    .setState(state, pos, playing ? 1f : 0f)
                    .setBufferedPosition(pos);
            session.setPlaybackState(pb.build());
        } catch (Throwable e) {
            Log.w(TAG, "session update failed", e);
        }
    }

    private Notification buildNotification() {
        try {
        Notification.Builder b = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);
        String line = artist;
        String cleanAlbum = (album.isEmpty() || album.equalsIgnoreCase(artist)) ? "" : album;
        if (!cleanAlbum.isEmpty()) {
            line = line.isEmpty() ? cleanAlbum : line + " \u00b7 " + cleanAlbum;
        }
        b.setSmallIcon(android.R.drawable.ic_media_play)
                .setContentTitle(title.isEmpty() ? DEFAULT_TITLE : title)
                .setContentText(line)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setCategory(Notification.CATEGORY_TRANSPORT)
                .setShowWhen(false)
                .setOnlyAlertOnce(true)
                .setOngoing(playing)
                .setColor(ACCENT)
                .setContentIntent(openAppIntent());
        if (art != null && !art.isRecycled()) b.setLargeIcon(art);
        b.addAction(android.R.drawable.ic_media_previous, "Previous", actionIntent(ACTION_PREV, 0));
        b.addAction(playing ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play,
                playing ? "Pause" : "Play", actionIntent(ACTION_TOGGLE, 1));
        b.addAction(android.R.drawable.ic_media_next, "Next", actionIntent(ACTION_NEXT, 2));

        Notification.MediaStyle style = new Notification.MediaStyle()
                .setMediaSession(session.getSessionToken())
                .setShowActionsInCompactView(0, 1, 2);
        b.setStyle(style);

        // Custom card with a visible seek bar and time labels.
        String pkg = getPackageName();
        long pos = displayPositionMs();
        int progressInt = durationMs > 0 ? (int) Math.max(0, Math.min(1000, (pos * 1000L) / durationMs)) : 0;
        String shownTitle = title.isEmpty() ? DEFAULT_TITLE : title;
        int toggleIcon = playing ? R.drawable.ic_notif_pause : R.drawable.ic_notif_play;
        PendingIntent openIt = openAppIntent();
        PendingIntent prevIt = actionIntent(ACTION_PREV, 0);
        PendingIntent toggleIt = actionIntent(ACTION_TOGGLE, 1);
        PendingIntent nextIt = actionIntent(ACTION_NEXT, 2);

        if (Build.VERSION.SDK_INT >= 24) {
            RemoteViews big = new RemoteViews(pkg, R.layout.notification_player);
            if (art != null) big.setImageViewBitmap(R.id.notif_art, art);
            else big.setImageViewResource(R.id.notif_art, R.mipmap.ic_launcher);
            big.setTextViewText(R.id.notif_title, shownTitle);
            big.setTextViewText(R.id.notif_artist, artist);
            if (cleanAlbum.isEmpty()) {
                big.setViewVisibility(R.id.notif_album, View.GONE);
            } else {
                big.setViewVisibility(R.id.notif_album, View.VISIBLE);
                big.setTextViewText(R.id.notif_album, cleanAlbum);
            }
            if (live) {
                big.setViewVisibility(R.id.notif_seek_box, View.GONE);
            } else {
                big.setViewVisibility(R.id.notif_seek_box, View.VISIBLE);
                big.setProgressBar(R.id.seek, 1000, progressInt, false);
                big.setTextViewText(R.id.notif_cur, formatTime(pos));
                big.setTextViewText(R.id.notif_dur, formatTime(durationMs));
            }
            big.setOnClickPendingIntent(R.id.notif_open, openIt);
            big.setOnClickPendingIntent(R.id.notif_prev, prevIt);
            big.setOnClickPendingIntent(R.id.notif_toggle, toggleIt);
            big.setOnClickPendingIntent(R.id.notif_next, nextIt);
            big.setImageViewResource(R.id.notif_toggle, toggleIcon);

            RemoteViews small = new RemoteViews(pkg, R.layout.notification_player_compact);
            if (art != null) small.setImageViewBitmap(R.id.notif_open_c, art);
            else small.setImageViewResource(R.id.notif_open_c, R.mipmap.ic_launcher);
            small.setTextViewText(R.id.notif_title_c, shownTitle);
            small.setTextViewText(R.id.notif_artist_c, artist);
            if (live) {
                small.setViewVisibility(R.id.seek_c, View.GONE);
            } else {
                small.setViewVisibility(R.id.seek_c, View.VISIBLE);
                small.setProgressBar(R.id.seek_c, 1000, progressInt, false);
            }
            small.setOnClickPendingIntent(R.id.notif_open_c, openIt);
            small.setOnClickPendingIntent(R.id.notif_prev_c, prevIt);
            small.setOnClickPendingIntent(R.id.notif_toggle_c, toggleIt);
            small.setOnClickPendingIntent(R.id.notif_next_c, nextIt);
            small.setImageViewResource(R.id.notif_toggle_c, toggleIcon);

            b.setCustomContentView(small);
            b.setCustomBigContentView(big);
        }
        return b.build();
        } catch (Throwable e) {
            Log.w(TAG, "buildNotification failed", e);
            try { getSharedPreferences("diag", Context.MODE_PRIVATE).edit().putString("lastNotifError", String.valueOf(e)).apply(); } catch (Throwable ignored) { }
            try {
                Notification.Builder fb = Build.VERSION.SDK_INT >= 26
                        ? new Notification.Builder(this, CHANNEL_ID)
                        : new Notification.Builder(this);
                fb.setSmallIcon(android.R.drawable.ic_media_play)
                        .setContentTitle(title.isEmpty() ? DEFAULT_TITLE : title)
                        .setContentText(artist)
                        .setVisibility(Notification.VISIBILITY_PUBLIC);
                return fb.build();
            } catch (Throwable ignored) {
                return null;
            }
        }
    }

    private PendingIntent openAppIntent() {
        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getActivity(this, 0, open, flags);
    }

    private PendingIntent actionIntent(String action, int requestCode) {
        Intent i = new Intent(this, PlaybackService.class);
        i.setAction(action);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getService(this, 100 + requestCode, i, flags);
    }

    /* ---------- artwork ---------- */

    private void ensureArt() {
        if (artworkUrl.isEmpty() || artworkUrl.equals(artForUrl)) return;
        final String url = artworkUrl;
        artForUrl = url;
        if (artThread != null && artThread.isAlive()) artThread.interrupt();
        artThread = new Thread(new Runnable() {
            @Override public void run() {
                final Bitmap bm = fetchArt(url);
                if (bm == null) return;
                main.post(new Runnable() {
                    @Override public void run() {
                        if (!url.equals(artworkUrl)) return;
                        art = bm;
                        refreshNow();
                    }
                });
            }
        });
        artThread.start();
    }

    private void refreshNow() {
        if (nm == null || session == null) return;
        updateSession();
        try {
            if (title.isEmpty() && artist.isEmpty()) return;
            nm.notify(NOTIF_ID, buildNotification());
            shown = true;
            notifiedKey = buildNotifKey();
            restartTick();
        } catch (Exception ignored) { }
    }


    private Notification fallbackNotification() {
        try {
            Notification.Builder b = Build.VERSION.SDK_INT >= 26
                    ? new Notification.Builder(this, CHANNEL_ID)
                    : new Notification.Builder(this);
            b.setSmallIcon(android.R.drawable.ic_media_play)
                    .setContentTitle(title.isEmpty() ? DEFAULT_TITLE : title)
                    .setContentText(artist)
                    .setVisibility(Notification.VISIBILITY_PUBLIC)
                    .setOnlyAlertOnce(true);
            return b.build();
        } catch (Throwable e) {
            return null;
        }
    }

    private Bitmap fetchArt(String url) {
        HttpURLConnection con = null;
        InputStream in = null;
        try {
            con = (HttpURLConnection) new URL(url).openConnection();
            con.setInstanceFollowRedirects(true);
            con.setConnectTimeout(8000);
            con.setReadTimeout(12000);
            con.setRequestProperty("User-Agent", "AndroidMusic/1.0");
            con.setRequestProperty("Accept", "image/*");
            if (con.getResponseCode() < 200 || con.getResponseCode() >= 300) return null;
            in = con.getInputStream();
            BitmapFactory.Options bounds = new BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            BitmapFactory.decodeStream(in, null, bounds);
            try { in.close(); } catch (Exception ignored) { }
            con.disconnect();

            int sample = 1;
            int max = Math.max(bounds.outWidth, bounds.outHeight);
            while (max / sample > 128) sample *= 2;

            con = (HttpURLConnection) new URL(url).openConnection();
            con.setInstanceFollowRedirects(true);
            con.setConnectTimeout(8000);
            con.setReadTimeout(12000);
            con.setRequestProperty("User-Agent", "AndroidMusic/1.0");
            con.setRequestProperty("Accept", "image/*");
            if (con.getResponseCode() < 200 || con.getResponseCode() >= 300) return null;
            in = con.getInputStream();
            BitmapFactory.Options opts = new BitmapFactory.Options();
            opts.inSampleSize = sample;
            Bitmap decoded = BitmapFactory.decodeStream(in, null, opts);
            if (decoded == null) return null;
            // Hard cap: never hand a bitmap larger than 128x128 to MediaMetadata /
            // the notification (avoids TransactionTooLargeException and saves memory).
            int w = decoded.getWidth();
            int h = decoded.getHeight();
            int maxDim = Math.max(w, h);
            if (maxDim > 128) {
                float scale = 128f / (float) maxDim;
                int nw = Math.max(1, Math.round(w * scale));
                int nh = Math.max(1, Math.round(h * scale));
                Bitmap scaled = Bitmap.createScaledBitmap(decoded, nw, nh, true);
                if (scaled != decoded) decoded.recycle();
                decoded = scaled;
            }
            return decoded;
        } catch (Exception e) {
            return null;
        } finally {
            if (in != null) { try { in.close(); } catch (Exception ignored) { } }
            if (con != null) con.disconnect();
        }
    }
}
