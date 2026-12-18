package hu.jobbmintatv.app;

import android.annotation.SuppressLint;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.os.Message;
import android.util.Base64;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import androidx.annotation.NonNull;
import androidx.appcompat.app.AlertDialog;
import androidx.mediarouter.media.MediaRouteSelector;
import androidx.mediarouter.media.MediaRouter;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.gms.cast.CastDevice;
import com.google.android.gms.cast.CastMediaControlIntent;
import com.google.android.gms.cast.HlsSegmentFormat;
import com.google.android.gms.cast.HlsVideoSegmentFormat;
import com.google.android.gms.cast.MediaInfo;
import com.google.android.gms.cast.MediaLoadRequestData;
import com.google.android.gms.cast.MediaMetadata;
import com.google.android.gms.cast.MediaSeekOptions;
import com.google.android.gms.cast.MediaStatus;
import com.google.android.gms.cast.framework.CastContext;
import com.google.android.gms.cast.framework.CastSession;
import com.google.android.gms.cast.framework.SessionManager;
import com.google.android.gms.cast.framework.SessionManagerListener;
import com.google.android.gms.cast.framework.media.RemoteMediaClient;
import com.google.android.gms.common.images.WebImage;
import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.Inet6Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLSocketFactory;
import org.json.JSONArray;
import org.json.JSONObject;

@CapacitorPlugin(name = "JobbMintaCast")
public class JobbMintaCastPlugin extends Plugin {

    private interface SessionCallback {
        void onConnected(@NonNull CastSession session);
    }

    private interface StreamCallback {
        void onFound(String url, String mimeType);
    }

    private interface ErrorCallback {
        void onError(String message);
    }

    private static final String PREFS_NAME = "jobbmintatv_cast_state";
    private MediaRouteSelector castSelector;
    private boolean discoveryActive = false;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private RemoteMediaClient observedClient = null;
    private boolean persistentSessionListenerRegistered = false;

    private String lastUrl = "";
    private String lastTitle = "JobbMintATv";
    private String lastSubtitle = "";
    private String lastPosterUrl = "";
    private String lastMimeType = "video/mp4";
    private int lastDurationSeconds = 0;
    private int lastKnownPositionSeconds = 0;
    private String lastRouteId = "";
    private String lastDeviceName = "";

    private boolean castActive = false;
    private boolean explicitlyStopped = false;
    private boolean reconnecting = false;
    private int consecutiveAutoRetries = 0;
    private long lastAutoRetryAtMs = 0L;
    private long playingHealthySinceMs = 0L;
    private Runnable pendingNativeFallbackRunnable = null;
    private Runnable pendingReconnectRunnable = null;

    private final MediaRouter.Callback discoveryCallback = new MediaRouter.Callback() {
        @Override
        public void onRouteAdded(@NonNull MediaRouter router, @NonNull MediaRouter.RouteInfo route) {}

        @Override
        public void onRouteRemoved(@NonNull MediaRouter router, @NonNull MediaRouter.RouteInfo route) {}

        @Override
        public void onRouteChanged(@NonNull MediaRouter router, @NonNull MediaRouter.RouteInfo route) {}
    };

    private final RemoteMediaClient.Callback remoteMediaCallback = new RemoteMediaClient.Callback() {
        @Override
        public void onStatusUpdated() {
            handleRemoteMediaStatusUpdated();
        }
    };

    private final SessionManagerListener<CastSession> persistentSessionListener = new SessionManagerListener<CastSession>() {
        @Override
        public void onSessionStarting(@NonNull CastSession session) {}

        @Override
        public void onSessionStarted(@NonNull CastSession session, @NonNull String sessionId) {
            attachRemoteMediaObserver(session);
            reconnecting = false;
        }

        @Override
        public void onSessionStartFailed(@NonNull CastSession session, int error) {}

        @Override
        public void onSessionEnding(@NonNull CastSession session) {}

        @Override
        public void onSessionEnded(@NonNull CastSession session, int error) {
            detachRemoteMediaObserver();
            if (castActive && !explicitlyStopped && error != 0 && !lastUrl.isEmpty()) {
                int resumePos = Math.max(0, lastKnownPositionSeconds - 3);
                long now = System.currentTimeMillis();
                if (consecutiveAutoRetries < 3 && (now - lastAutoRetryAtMs) > 4000L) {
                    consecutiveAutoRetries++;
                    lastAutoRetryAtMs = now;
                    reconnecting = true;
                    playingHealthySinceMs = 0L;
                    persistCastSnapshot();

                    JSObject data = new JSObject();
                    data.put("reason", "SESSION_ENDED");
                    data.put("positionSeconds", resumePos);
                    data.put("attempt", consecutiveAutoRetries);
                    data.put("error", error);
                    notifyListeners("castRecoveryNeeded", data);

                    scheduleNativeReconnectAndReload(resumePos);
                } else if (consecutiveAutoRetries >= 3) {
                    castActive = false;
                    reconnecting = false;
                    persistCastSnapshot();
                    JSObject statusData = new JSObject();
                    statusData.put("connected", false);
                    statusData.put("playerState", "IDLE");
                    statusData.put("idleReason", "INTERRUPTED");
                    statusData.put("lastKnownPositionSeconds", resumePos);
                    statusData.put("recoveryExhausted", true);
                    notifyListeners("castStatus", statusData);
                }
            } else {
                reconnecting = false;
                if (explicitlyStopped) {
                    castActive = false;
                    persistCastSnapshot();
                }
            }
        }

        @Override
        public void onSessionResuming(@NonNull CastSession session, @NonNull String sessionId) {
            if (castActive && !explicitlyStopped) {
                reconnecting = true;
            }
        }

        @Override
        public void onSessionResumed(@NonNull CastSession session, boolean wasSuspended) {
            attachRemoteMediaObserver(session);
            if (!castActive || explicitlyStopped || lastUrl.isEmpty()) {
                reconnecting = false;
                return;
            }
            RemoteMediaClient client = session.getRemoteMediaClient();
            int ps = client != null ? client.getPlayerState() : MediaStatus.PLAYER_STATE_IDLE;
            if (client == null || client.getMediaInfo() == null || ps == MediaStatus.PLAYER_STATE_IDLE) {
                int resumePos = Math.max(0, lastKnownPositionSeconds - 3);
                reconnecting = true;
                String devName = session.getCastDevice() != null && session.getCastDevice().getFriendlyName() != null
                    ? session.getCastDevice().getFriendlyName()
                    : (!lastDeviceName.isEmpty() ? lastDeviceName : "Chromecast / Android TV");
                loadRemoteMediaInternal(
                    session,
                    lastUrl,
                    lastTitle,
                    lastSubtitle,
                    lastPosterUrl,
                    lastMimeType,
                    resumePos,
                    lastDurationSeconds,
                    devName,
                    (ok, statusCode, resolvedName) -> {
                        reconnecting = false;
                        if (ok) {
                            JSObject statusData = new JSObject();
                            statusData.put("connected", true);
                            statusData.put("playerState", "PLAYING");
                            statusData.put("reconnecting", false);
                            statusData.put("lastKnownPositionSeconds", resumePos);
                            notifyListeners("castStatus", statusData);
                        }
                    }
                );
            } else {
                reconnecting = false;
            }
        }

        @Override
        public void onSessionResumeFailed(@NonNull CastSession session, int error) {
            detachRemoteMediaObserver();
            if (castActive && !explicitlyStopped && !lastUrl.isEmpty() && consecutiveAutoRetries < 3) {
                int resumePos = Math.max(0, lastKnownPositionSeconds - 3);
                consecutiveAutoRetries++;
                lastAutoRetryAtMs = System.currentTimeMillis();
                reconnecting = true;
                JSObject data = new JSObject();
                data.put("reason", "SESSION_RESUME_FAILED");
                data.put("positionSeconds", resumePos);
                data.put("attempt", consecutiveAutoRetries);
                notifyListeners("castRecoveryNeeded", data);
                scheduleNativeReconnectAndReload(resumePos);
            } else {
                reconnecting = false;
            }
        }

        @Override
        public void onSessionSuspended(@NonNull CastSession session, int reason) {
            if (castActive && !explicitlyStopped) {
                reconnecting = true;
                persistCastSnapshot();
            }
        }
    };

    private void clearRecoveryTimers() {
        if (pendingNativeFallbackRunnable != null) {
            mainHandler.removeCallbacks(pendingNativeFallbackRunnable);
            pendingNativeFallbackRunnable = null;
        }
        if (pendingReconnectRunnable != null) {
            mainHandler.removeCallbacks(pendingReconnectRunnable);
            pendingReconnectRunnable = null;
        }
    }

    private void attachRemoteMediaObserver(CastSession session) {
        if (session == null) return;
        RemoteMediaClient client = session.getRemoteMediaClient();
        if (client == observedClient) return;
        detachRemoteMediaObserver();
        if (client != null) {
            observedClient = client;
            try {
                client.registerCallback(remoteMediaCallback);
            } catch (Exception ignored) {}
        }
    }

    private void detachRemoteMediaObserver() {
        if (observedClient != null) {
            try {
                observedClient.unregisterCallback(remoteMediaCallback);
            } catch (Exception ignored) {}
            observedClient = null;
        }
    }

    private void persistCastSnapshot() {
        try {
            SharedPreferences prefs = getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            prefs.edit()
                .putString("lastUrl", lastUrl)
                .putString("lastTitle", lastTitle)
                .putString("lastSubtitle", lastSubtitle)
                .putString("lastPosterUrl", lastPosterUrl)
                .putString("lastMimeType", lastMimeType)
                .putInt("lastDurationSeconds", lastDurationSeconds)
                .putInt("lastKnownPositionSeconds", lastKnownPositionSeconds)
                .putString("lastRouteId", lastRouteId)
                .putString("lastDeviceName", lastDeviceName)
                .putBoolean("castActive", castActive)
                .apply();
        } catch (Exception ignored) {}
    }

    private void restoreCastSnapshot() {
        try {
            SharedPreferences prefs = getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            lastUrl = prefs.getString("lastUrl", "");
            lastTitle = prefs.getString("lastTitle", "JobbMintATv");
            lastSubtitle = prefs.getString("lastSubtitle", "");
            lastPosterUrl = prefs.getString("lastPosterUrl", "");
            lastMimeType = prefs.getString("lastMimeType", "video/mp4");
            lastDurationSeconds = prefs.getInt("lastDurationSeconds", 0);
            lastKnownPositionSeconds = prefs.getInt("lastKnownPositionSeconds", 0);
            lastRouteId = prefs.getString("lastRouteId", "");
            lastDeviceName = prefs.getString("lastDeviceName", "");
            castActive = prefs.getBoolean("castActive", false);
        } catch (Exception ignored) {}
    }

    private void handleRemoteMediaStatusUpdated() {
        RemoteMediaClient client = observedClient;
        if (client == null) return;
        int ps = client.getPlayerState();
        MediaStatus status = client.getMediaStatus();

        if (ps == MediaStatus.PLAYER_STATE_PLAYING || ps == MediaStatus.PLAYER_STATE_PAUSED || ps == MediaStatus.PLAYER_STATE_BUFFERING) {
            reconnecting = false;
            int pos = (int) (client.getApproximateStreamPosition() / 1000L);
            if (pos > 0) {
                lastKnownPositionSeconds = pos;
                persistCastSnapshot();
            }
            if (ps == MediaStatus.PLAYER_STATE_PLAYING) {
                long now = System.currentTimeMillis();
                if (playingHealthySinceMs == 0L) {
                    playingHealthySinceMs = now;
                } else if (now - playingHealthySinceMs > 15000L) {
                    consecutiveAutoRetries = 0;
                }
            } else {
                playingHealthySinceMs = 0L;
            }
            return;
        }

        if (ps == MediaStatus.PLAYER_STATE_IDLE && castActive && !explicitlyStopped) {
            playingHealthySinceMs = 0L;
            int idleReason = status != null ? status.getIdleReason() : MediaStatus.IDLE_REASON_NONE;
            if (idleReason == MediaStatus.IDLE_REASON_FINISHED) {
                castActive = false;
                reconnecting = false;
                clearRecoveryTimers();
                if (lastDurationSeconds > 0) {
                    lastKnownPositionSeconds = lastDurationSeconds;
                }
                persistCastSnapshot();
                JSObject data = new JSObject();
                data.put("connected", true);
                data.put("playerState", "IDLE");
                data.put("idleReason", "FINISHED");
                data.put("lastKnownPositionSeconds", lastKnownPositionSeconds);
                notifyListeners("castStatus", data);
            } else if (idleReason == MediaStatus.IDLE_REASON_CANCELED) {
                castActive = false;
                reconnecting = false;
                clearRecoveryTimers();
                persistCastSnapshot();
                JSObject data = new JSObject();
                data.put("connected", true);
                data.put("playerState", "IDLE");
                data.put("idleReason", "CANCELED");
                data.put("lastKnownPositionSeconds", lastKnownPositionSeconds);
                notifyListeners("castStatus", data);
            } else if (idleReason == MediaStatus.IDLE_REASON_ERROR || idleReason == MediaStatus.IDLE_REASON_INTERRUPTED) {
                long now = System.currentTimeMillis();
                if ((now - lastAutoRetryAtMs) < 5000L) {
                    return;
                }
                int resumePos = Math.max(0, lastKnownPositionSeconds - 3);
                String reasonStr = idleReason == MediaStatus.IDLE_REASON_ERROR ? "ERROR" : "INTERRUPTED";

                if (consecutiveAutoRetries < 3 && !lastUrl.isEmpty()) {
                    consecutiveAutoRetries++;
                    lastAutoRetryAtMs = now;
                    reconnecting = true;
                    persistCastSnapshot();

                    JSObject recData = new JSObject();
                    recData.put("reason", reasonStr);
                    recData.put("positionSeconds", resumePos);
                    recData.put("attempt", consecutiveAutoRetries);
                    notifyListeners("castRecoveryNeeded", recData);

                    scheduleNativeStreamFallback(resumePos);
                } else {
                    castActive = false;
                    reconnecting = false;
                    persistCastSnapshot();
                    JSObject data = new JSObject();
                    data.put("connected", true);
                    data.put("playerState", "IDLE");
                    data.put("idleReason", reasonStr);
                    data.put("lastKnownPositionSeconds", resumePos);
                    data.put("recoveryExhausted", true);
                    notifyListeners("castStatus", data);
                }
            }
        }
    }

    private void scheduleNativeStreamFallback(int resumePos) {
        if (pendingNativeFallbackRunnable != null) {
            mainHandler.removeCallbacks(pendingNativeFallbackRunnable);
        }
        pendingNativeFallbackRunnable = () -> {
            pendingNativeFallbackRunnable = null;
            if (!castActive || explicitlyStopped || lastUrl.isEmpty()) {
                reconnecting = false;
                return;
            }
            try {
                CastSession session = CastContext.getSharedInstance(getContext()).getSessionManager().getCurrentCastSession();
                if (session != null && session.isConnected() && session.getRemoteMediaClient() != null) {
                    String devName = session.getCastDevice() != null && session.getCastDevice().getFriendlyName() != null
                        ? session.getCastDevice().getFriendlyName()
                        : (!lastDeviceName.isEmpty() ? lastDeviceName : "Chromecast / Android TV");
                    loadRemoteMediaInternal(
                        session,
                        lastUrl,
                        lastTitle,
                        lastSubtitle,
                        lastPosterUrl,
                        lastMimeType,
                        resumePos,
                        lastDurationSeconds,
                        devName,
                        (success, statusCode, resolvedName) -> {
                            reconnecting = false;
                            if (!success) {
                                castActive = false;
                                persistCastSnapshot();
                                JSObject data = new JSObject();
                                data.put("connected", true);
                                data.put("playerState", "IDLE");
                                data.put("idleReason", "ERROR");
                                data.put("lastKnownPositionSeconds", resumePos);
                                data.put("recoveryExhausted", true);
                                notifyListeners("castStatus", data);
                            }
                        }
                    );
                } else {
                    scheduleNativeReconnectAndReload(resumePos);
                }
            } catch (Exception ignored) {
                reconnecting = false;
            }
        };
        // Wait 3.5s so WebView JS gets first shot at fetching fresh Videa URL; if phone screen is locked, Java reloads natively.
        mainHandler.postDelayed(pendingNativeFallbackRunnable, 3500L);
    }

    private MediaRouter.RouteInfo findMatchingRoute(List<MediaRouter.RouteInfo> routes) {
        if (routes == null || routes.isEmpty()) return null;
        if (!lastRouteId.isEmpty()) {
            for (MediaRouter.RouteInfo r : routes) {
                if (lastRouteId.equals(r.getId())) return r;
            }
        }
        if (!lastDeviceName.isEmpty()) {
            for (MediaRouter.RouteInfo r : routes) {
                if (lastDeviceName.equals(r.getName())) return r;
            }
        }
        return null;
    }

    private void scheduleNativeReconnectAndReload(int resumePos) {
        if (pendingReconnectRunnable != null) {
            mainHandler.removeCallbacks(pendingReconnectRunnable);
        }
        pendingReconnectRunnable = new Runnable() {
            int attempt = 0;
            @Override
            public void run() {
                if (!castActive || explicitlyStopped || lastUrl.isEmpty()) {
                    reconnecting = false;
                    pendingReconnectRunnable = null;
                    return;
                }
                ensureDiscoveryStarted();
                try {
                    CastContext castContext = CastContext.getSharedInstance(getContext());
                    CastSession existing = castContext.getSessionManager().getCurrentCastSession();
                    if (existing != null && existing.isConnected() && existing.getRemoteMediaClient() != null) {
                        pendingReconnectRunnable = null;
                        String devName = existing.getCastDevice() != null && existing.getCastDevice().getFriendlyName() != null
                            ? existing.getCastDevice().getFriendlyName()
                            : (!lastDeviceName.isEmpty() ? lastDeviceName : "Chromecast / Android TV");
                        loadRemoteMediaInternal(
                            existing,
                            lastUrl,
                            lastTitle,
                            lastSubtitle,
                            lastPosterUrl,
                            lastMimeType,
                            resumePos,
                            lastDurationSeconds,
                            devName,
                            (ok, code, name) -> reconnecting = false
                        );
                        return;
                    }

                    MediaRouter.RouteInfo target = findMatchingRoute(collectCastRoutes());
                    if (target != null) {
                        pendingReconnectRunnable = null;
                        silentConnectToRoute(castContext, target, session -> {
                            String devName = session.getCastDevice() != null && session.getCastDevice().getFriendlyName() != null
                                ? session.getCastDevice().getFriendlyName()
                                : (!lastDeviceName.isEmpty() ? lastDeviceName : "Chromecast / Android TV");
                            loadRemoteMediaInternal(
                                session,
                                lastUrl,
                                lastTitle,
                                lastSubtitle,
                                lastPosterUrl,
                                lastMimeType,
                                resumePos,
                                lastDurationSeconds,
                                devName,
                                (ok, code, name) -> reconnecting = false
                            );
                        }, err -> {
                            reconnecting = false;
                            castActive = false;
                            persistCastSnapshot();
                        });
                        return;
                    }
                } catch (Exception ignored) {}

                attempt++;
                if (attempt < 8) {
                    mainHandler.postDelayed(this, 1500L);
                } else {
                    pendingReconnectRunnable = null;
                    reconnecting = false;
                    castActive = false;
                    persistCastSnapshot();
                    JSObject data = new JSObject();
                    data.put("connected", false);
                    data.put("playerState", "IDLE");
                    data.put("idleReason", "INTERRUPTED");
                    data.put("lastKnownPositionSeconds", resumePos);
                    data.put("recoveryExhausted", true);
                    notifyListeners("castStatus", data);
                }
            }
        };
        mainHandler.postDelayed(pendingReconnectRunnable, 2000L);
    }

    private void silentConnectToRoute(
        CastContext castContext,
        MediaRouter.RouteInfo chosen,
        SessionCallback onReady,
        ErrorCallback onError
    ) {
        SessionManager sessionManager = castContext.getSessionManager();
        MediaRouter mediaRouter = MediaRouter.getInstance(getContext());
        AtomicBoolean finished = new AtomicBoolean(false);
        final SessionManagerListener<CastSession>[] listenerHolder = new SessionManagerListener[1];

        Runnable cleanupListener = () -> {
            if (listenerHolder[0] != null) {
                try {
                    sessionManager.removeSessionManagerListener(listenerHolder[0], CastSession.class);
                } catch (Exception ignored) {}
                listenerHolder[0] = null;
            }
        };

        Runnable timeoutTask = () -> {
            if (!finished.compareAndSet(false, true)) return;
            cleanupListener.run();
            CastSession fallback = sessionManager.getCurrentCastSession();
            if (fallback != null && fallback.isConnected()) {
                onReady.onConnected(fallback);
            } else {
                onError.onError("A TV nem válaszolt az újracsatlakozásra.");
            }
        };

        listenerHolder[0] = new SessionManagerListener<CastSession>() {
            @Override
            public void onSessionStarting(@NonNull CastSession session) {}

            @Override
            public void onSessionStarted(@NonNull CastSession session, @NonNull String sessionId) {
                if (!finished.compareAndSet(false, true)) return;
                mainHandler.removeCallbacks(timeoutTask);
                cleanupListener.run();
                onReady.onConnected(session);
            }

            @Override
            public void onSessionStartFailed(@NonNull CastSession session, int error) {
                if (!finished.compareAndSet(false, true)) return;
                mainHandler.removeCallbacks(timeoutTask);
                cleanupListener.run();
                onError.onError("Újracsatlakozási hiba (" + error + ").");
            }

            @Override
            public void onSessionEnding(@NonNull CastSession session) {}

            @Override
            public void onSessionEnded(@NonNull CastSession session, int error) {}

            @Override
            public void onSessionResuming(@NonNull CastSession session, @NonNull String sessionId) {}

            @Override
            public void onSessionResumed(@NonNull CastSession session, boolean wasSuspended) {
                if (!finished.compareAndSet(false, true)) return;
                mainHandler.removeCallbacks(timeoutTask);
                cleanupListener.run();
                onReady.onConnected(session);
            }

            @Override
            public void onSessionResumeFailed(@NonNull CastSession session, int error) {
                if (!finished.compareAndSet(false, true)) return;
                mainHandler.removeCallbacks(timeoutTask);
                cleanupListener.run();
                onError.onError("A TV-kapcsolat megszakadt (" + error + ").");
            }

            @Override
            public void onSessionSuspended(@NonNull CastSession session, int reason) {}
        };

        sessionManager.addSessionManagerListener(listenerHolder[0], CastSession.class);
        mainHandler.postDelayed(timeoutTask, 10000);

        if (chosen.isSelected()) {
            mediaRouter.unselect(MediaRouter.UNSELECT_REASON_STOPPED);
            mainHandler.postDelayed(() -> {
                if (!finished.get()) {
                    mediaRouter.selectRoute(chosen);
                }
            }, 220);
        } else {
            mediaRouter.selectRoute(chosen);
        }
    }

    private MediaRouteSelector getCastSelector() {
        if (castSelector == null) {
            castSelector = new MediaRouteSelector.Builder()
                .addControlCategory(CastMediaControlIntent.categoryForCast(
                    CastMediaControlIntent.DEFAULT_MEDIA_RECEIVER_APPLICATION_ID))
                .build();
        }
        return castSelector;
    }

    private void ensureDiscoveryStarted() {
        try {
            MediaRouter router = MediaRouter.getInstance(getContext());
            if (discoveryActive) {
                router.removeCallback(discoveryCallback);
                discoveryActive = false;
            }
            router.addCallback(
                getCastSelector(),
                discoveryCallback,
                MediaRouter.CALLBACK_FLAG_REQUEST_DISCOVERY | MediaRouter.CALLBACK_FLAG_PERFORM_ACTIVE_SCAN
            );
            discoveryActive = true;
        } catch (Exception ignored) {}
    }

    private void stopDiscovery() {
        try {
            if (discoveryActive) {
                MediaRouter.getInstance(getContext()).removeCallback(discoveryCallback);
                discoveryActive = false;
            }
        } catch (Exception ignored) {}
    }

    @Override
    public void load() {
        restoreCastSnapshot();
        getActivity().runOnUiThread(() -> {
            try {
                CastContext castContext = CastContext.getSharedInstance(getContext());
                if (!persistentSessionListenerRegistered) {
                    castContext.getSessionManager().addSessionManagerListener(persistentSessionListener, CastSession.class);
                    persistentSessionListenerRegistered = true;
                }
                CastSession existing = castContext.getSessionManager().getCurrentCastSession();
                if (existing != null && existing.isConnected()) {
                    attachRemoteMediaObserver(existing);
                }
                ensureDiscoveryStarted();
            } catch (Exception ignored) {}
        });
    }

    @Override
    protected void handleOnStart() {
        getActivity().runOnUiThread(() -> {
            ensureDiscoveryStarted();
            try {
                CastSession existing = CastContext.getSharedInstance(getContext()).getSessionManager().getCurrentCastSession();
                if (existing != null && existing.isConnected()) {
                    attachRemoteMediaObserver(existing);
                }
            } catch (Exception ignored) {}
        });
    }

    @Override
    protected void handleOnResume() {
        getActivity().runOnUiThread(() -> {
            ensureDiscoveryStarted();
            try {
                CastSession existing = CastContext.getSharedInstance(getContext()).getSessionManager().getCurrentCastSession();
                if (existing != null && existing.isConnected()) {
                    attachRemoteMediaObserver(existing);
                }
            } catch (Exception ignored) {}
        });
    }

    @Override
    protected void handleOnStop() {
        getActivity().runOnUiThread(this::stopDiscovery);
    }

    @Override
    protected void handleOnDestroy() {
        getActivity().runOnUiThread(() -> {
            clearRecoveryTimers();
            detachRemoteMediaObserver();
            if (persistentSessionListenerRegistered) {
                try {
                    CastContext.getSharedInstance(getContext())
                        .getSessionManager()
                        .removeSessionManagerListener(persistentSessionListener, CastSession.class);
                } catch (Exception ignored) {}
                persistentSessionListenerRegistered = false;
            }
            stopDiscovery();
        });
    }

    private void resetStaleCastState() {
        clearRecoveryTimers();
        detachRemoteMediaObserver();
        try {
            CastContext castContext = CastContext.getSharedInstance(getContext());
            castContext.getSessionManager().endCurrentSession(true);
        } catch (Exception ignored) {}
        try {
            MediaRouter router = MediaRouter.getInstance(getContext());
            MediaRouter.RouteInfo selected = router.getSelectedRoute();
            if (!selected.isDefault()) {
                router.unselect(MediaRouter.UNSELECT_REASON_STOPPED);
            }
        } catch (Exception ignored) {}
        ensureDiscoveryStarted();
    }

    private List<MediaRouter.RouteInfo> collectCastRoutes() {
        MediaRouter mediaRouter = MediaRouter.getInstance(getContext());
        MediaRouteSelector selector = getCastSelector();
        List<MediaRouter.RouteInfo> routes = new ArrayList<>();
        for (MediaRouter.RouteInfo route : mediaRouter.getRoutes()) {
            if (route.matchesSelector(selector) && !route.isDefault() && route.isEnabled()) {
                routes.add(route);
            }
        }
        return routes;
    }

    private void resolveCastSession(PluginCall call, boolean forceDevicePicker, SessionCallback onReady) {
        getActivity().runOnUiThread(() -> {
            try {
                ensureDiscoveryStarted();
                CastContext castContext = CastContext.getSharedInstance(getContext());
                SessionManager sessionManager = castContext.getSessionManager();

                if (forceDevicePicker) {
                    resetStaleCastState();
                } else {
                    CastSession existing = sessionManager.getCurrentCastSession();
                    if (existing != null && existing.isConnected() && existing.getRemoteMediaClient() != null) {
                        onReady.onConnected(existing);
                        return;
                    }
                    if (existing != null) {
                        resetStaleCastState();
                    }
                }

                scanRoutesWithRetry(call, castContext, 0, onReady);
            } catch (Exception e) {
                call.reject("Cast hiba: " + e.getMessage());
            }
        });
    }

    private void scanRoutesWithRetry(
        PluginCall call,
        CastContext castContext,
        int attempt,
        SessionCallback onReady
    ) {
        List<MediaRouter.RouteInfo> routes = collectCastRoutes();
        if (!routes.isEmpty()) {
            showDevicePickerDialog(call, castContext, routes, onReady);
            return;
        }
        if (attempt >= 7) {
            JSObject res = new JSObject();
            res.put("connected", false);
            call.resolve(res);
            return;
        }
        if (attempt == 0 || attempt == 3) {
            ensureDiscoveryStarted();
        }
        new Handler(Looper.getMainLooper()).postDelayed(
            () -> scanRoutesWithRetry(call, castContext, attempt + 1, onReady),
            400
        );
    }

    private void showDevicePickerDialog(
        PluginCall call,
        CastContext castContext,
        List<MediaRouter.RouteInfo> routes,
        SessionCallback onReady
    ) {
        String[] names = new String[routes.size()];
        for (int i = 0; i < routes.size(); i++) {
            names[i] = routes.get(i).getName();
        }

        new AlertDialog.Builder(getActivity())
            .setTitle("TV / Chromecast kiválasztása")
            .setItems(names, (dialog, which) -> {
                MediaRouter mediaRouter = MediaRouter.getInstance(getContext());
                MediaRouter.RouteInfo chosen = routes.get(which);
                connectToSelectedRoute(call, castContext, mediaRouter, chosen, onReady);
            })
            .setNegativeButton("Mégse", (d, w) -> {
                JSObject res = new JSObject();
                res.put("connected", false);
                call.resolve(res);
            })
            .setOnCancelListener(d -> {
                JSObject res = new JSObject();
                res.put("connected", false);
                call.resolve(res);
            })
            .show();
    }

    private void connectToSelectedRoute(
        PluginCall call,
        CastContext castContext,
        MediaRouter mediaRouter,
        MediaRouter.RouteInfo chosen,
        SessionCallback onReady
    ) {
        SessionManager sessionManager = castContext.getSessionManager();
        Handler mainHandler = new Handler(Looper.getMainLooper());
        AtomicBoolean finished = new AtomicBoolean(false);
        final SessionManagerListener<CastSession>[] listenerHolder = new SessionManagerListener[1];

        Runnable cleanupListener = () -> {
            if (listenerHolder[0] != null) {
                try {
                    sessionManager.removeSessionManagerListener(listenerHolder[0], CastSession.class);
                } catch (Exception ignored) {}
                listenerHolder[0] = null;
            }
        };

        Runnable timeoutTask = () -> {
            if (!finished.compareAndSet(false, true)) return;
            cleanupListener.run();
            CastSession fallback = sessionManager.getCurrentCastSession();
            if (fallback != null && fallback.isConnected()) {
                onReady.onConnected(fallback);
            } else {
                resetStaleCastState();
                call.reject("A TV nem válaszolt időben. Próbáld újra!");
            }
        };

        listenerHolder[0] = new SessionManagerListener<CastSession>() {
            @Override
            public void onSessionStarting(@NonNull CastSession session) {}

            @Override
            public void onSessionStarted(@NonNull CastSession session, @NonNull String sessionId) {
                if (!finished.compareAndSet(false, true)) return;
                mainHandler.removeCallbacks(timeoutTask);
                cleanupListener.run();
                onReady.onConnected(session);
            }

            @Override
            public void onSessionStartFailed(@NonNull CastSession session, int error) {
                if (!finished.compareAndSet(false, true)) return;
                mainHandler.removeCallbacks(timeoutTask);
                cleanupListener.run();
                resetStaleCastState();
                call.reject("Nem sikerült csatlakozni a TV-hez (hibakód: " + error + ").");
            }

            @Override
            public void onSessionEnding(@NonNull CastSession session) {}

            @Override
            public void onSessionEnded(@NonNull CastSession session, int error) {}

            @Override
            public void onSessionResuming(@NonNull CastSession session, @NonNull String sessionId) {}

            @Override
            public void onSessionResumed(@NonNull CastSession session, boolean wasSuspended) {
                if (!finished.compareAndSet(false, true)) return;
                mainHandler.removeCallbacks(timeoutTask);
                cleanupListener.run();
                onReady.onConnected(session);
            }

            @Override
            public void onSessionResumeFailed(@NonNull CastSession session, int error) {
                if (!finished.compareAndSet(false, true)) return;
                mainHandler.removeCallbacks(timeoutTask);
                cleanupListener.run();
                resetStaleCastState();
                call.reject("A TV-kapcsolat megszakadt (hibakód: " + error + ").");
            }

            @Override
            public void onSessionSuspended(@NonNull CastSession session, int reason) {}
        };

        sessionManager.addSessionManagerListener(listenerHolder[0], CastSession.class);
        mainHandler.postDelayed(timeoutTask, 12000);

        if (chosen.isSelected()) {
            mediaRouter.unselect(MediaRouter.UNSELECT_REASON_STOPPED);
            mainHandler.postDelayed(() -> {
                if (!finished.get()) {
                    mediaRouter.selectRoute(chosen);
                }
            }, 220);
        } else {
            mediaRouter.selectRoute(chosen);
        }
    }

    @PluginMethod
    public void resetSession(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            explicitlyStopped = true;
            castActive = false;
            reconnecting = false;
            consecutiveAutoRetries = 0;
            persistCastSnapshot();
            resetStaleCastState();
            call.resolve();
        });
    }

    private void resolveCastSessionSilent(PluginCall call, int attempt, SessionCallback onReady) {
        getActivity().runOnUiThread(() -> {
            try {
                ensureDiscoveryStarted();
                CastContext castContext = CastContext.getSharedInstance(getContext());
                CastSession existing = castContext.getSessionManager().getCurrentCastSession();
                if (existing != null && existing.isConnected() && existing.getRemoteMediaClient() != null) {
                    onReady.onConnected(existing);
                    return;
                }
                MediaRouter.RouteInfo target = findMatchingRoute(collectCastRoutes());
                if (target != null) {
                    silentConnectToRoute(castContext, target, onReady, call::reject);
                    return;
                }
                if (attempt >= 8) {
                    JSObject res = new JSObject();
                    res.put("connected", false);
                    call.resolve(res);
                    return;
                }
                mainHandler.postDelayed(() -> resolveCastSessionSilent(call, attempt + 1, onReady), 500);
            } catch (Exception e) {
                call.reject("Cast újracsatlakozási hiba: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void discoverAndCast(PluginCall call) {
        String url = call.getString("url", "");
        String title = call.getString("title", "JobbMintATv");
        String subtitle = call.getString("subtitle", "");
        String posterUrl = call.getString("posterUrl", "");
        String mimeType = call.getString("mimeType", "video/mp4");
        int positionSeconds = call.getInt("positionSeconds", 0);
        int durationSeconds = call.getInt("durationSeconds", 0);
        boolean forcePicker = Boolean.TRUE.equals(call.getBoolean("forcePicker", false));
        boolean isAutoRetry = Boolean.TRUE.equals(call.getBoolean("isAutoRetry", false));

        if (url == null || url.isEmpty()) {
            call.reject("Hiányzó videó URL.");
            return;
        }

        mainHandler.post(this::clearRecoveryTimers);
        if (!isAutoRetry) {
            consecutiveAutoRetries = 0;
        }

        if (isAutoRetry && !forcePicker) {
            resolveCastSessionSilent(call, 0, session ->
                loadRemoteMedia(session, url, title, subtitle, posterUrl, mimeType, positionSeconds, durationSeconds, call, true)
            );
            return;
        }

        resolveCastSession(call, forcePicker, session ->
            loadRemoteMedia(session, url, title, subtitle, posterUrl, mimeType, positionSeconds, durationSeconds, call, false)
        );
    }

    private interface MediaLoadCallback {
        void onComplete(boolean success, int statusCode, String deviceName);
    }

    private static InetAddress resolveIpv4Address(String host) {
        try {
            InetAddress[] addrs = InetAddress.getAllByName(host);
            for (InetAddress a : addrs) {
                if (a instanceof Inet4Address) {
                    return a;
                }
            }
        } catch (Exception ignored) {}
        return null;
    }

    private static final SSLSocketFactory IPV4_SSL_FACTORY = createIpv4SslSocketFactory();

    private static SSLSocketFactory createIpv4SslSocketFactory() {
        final SSLSocketFactory base = (SSLSocketFactory) SSLSocketFactory.getDefault();
        return new SSLSocketFactory() {
            @Override
            public String[] getDefaultCipherSuites() {
                return base.getDefaultCipherSuites();
            }

            @Override
            public String[] getSupportedCipherSuites() {
                return base.getSupportedCipherSuites();
            }

            @Override
            public Socket createSocket(Socket s, String host, int port, boolean autoClose) throws IOException {
                if (s != null && s.getInetAddress() instanceof Inet6Address) {
                    InetAddress v4 = resolveIpv4Address(host);
                    if (v4 != null) {
                        Socket v4Socket = new Socket();
                        v4Socket.connect(new InetSocketAddress(v4, port), 7000);
                        if (autoClose) {
                            try {
                                s.close();
                            } catch (Exception ignored) {}
                        }
                        return base.createSocket(v4Socket, host, port, true);
                    }
                }
                return base.createSocket(s, host, port, autoClose);
            }

            @Override
            public Socket createSocket(String host, int port) throws IOException {
                InetAddress v4 = resolveIpv4Address(host);
                if (v4 != null) {
                    Socket v4Socket = new Socket();
                    v4Socket.connect(new InetSocketAddress(v4, port), 7000);
                    return base.createSocket(v4Socket, host, port, true);
                }
                return base.createSocket(host, port);
            }

            @Override
            public Socket createSocket(String host, int port, InetAddress localHost, int localPort) throws IOException {
                InetAddress v4 = resolveIpv4Address(host);
                if (v4 != null) {
                    Socket v4Socket = new Socket();
                    v4Socket.bind(new InetSocketAddress(localHost, localPort));
                    v4Socket.connect(new InetSocketAddress(v4, port), 7000);
                    return base.createSocket(v4Socket, host, port, true);
                }
                return base.createSocket(host, port, localHost, localPort);
            }

            @Override
            public Socket createSocket(InetAddress host, int port) throws IOException {
                if (host instanceof Inet6Address) {
                    InetAddress v4 = resolveIpv4Address(host.getHostName());
                    if (v4 != null) {
                        return base.createSocket(v4, port);
                    }
                }
                return base.createSocket(host, port);
            }

            @Override
            public Socket createSocket(InetAddress address, int port, InetAddress localAddress, int localPort) throws IOException {
                if (address instanceof Inet6Address) {
                    InetAddress v4 = resolveIpv4Address(address.getHostName());
                    if (v4 != null) {
                        return base.createSocket(v4, port, localAddress, localPort);
                    }
                }
                return base.createSocket(address, port, localAddress, localPort);
            }
        };
    }

    @PluginMethod
    public void castYouTube(PluginCall call) {
        String videoId = call.getString("videoId", "");
        String title = call.getString("title", "JobbMintATv");
        String subtitle = call.getString("subtitle", "");
        String posterUrl = call.getString("posterUrl", "");
        int positionSeconds = call.getInt("positionSeconds", 0);
        int durationSeconds = call.getInt("durationSeconds", 0);
        boolean forcePicker = Boolean.TRUE.equals(call.getBoolean("forcePicker", false));

        if (videoId == null || videoId.isEmpty()) {
            call.reject("Hiányzó YouTube videó azonosító.");
            return;
        }

        Handler mainHandler = new Handler(Looper.getMainLooper());
        resolveCastSession(call, forcePicker, session -> {
            // Must capture CastDevice info on the main thread before spawning worker threads.
            CastDevice castDevice = session.getCastDevice();
            InetAddress addr = castDevice != null ? castDevice.getInetAddress() : null;
            final String deviceHost = addr != null ? addr.getHostAddress() : null;
            final String deviceName = (castDevice != null && castDevice.getFriendlyName() != null)
                ? castDevice.getFriendlyName()
                : "Chromecast / Android TV";

            Runnable launchDialFallback = () -> mainHandler.post(() -> {
                resetStaleCastState();
                if (deviceHost == null || deviceHost.isEmpty()) {
                    call.reject("A YouTube videó közvetlen adatfolyama nem érhető el, és a TV IP-címe sem található.");
                    return;
                }
                mainHandler.postDelayed(() -> new Thread(() -> {
                    boolean dialOk = launchYouTubeDial(deviceHost, videoId, positionSeconds);
                    mainHandler.post(() -> {
                        if (dialOk) {
                            JSObject res = new JSObject();
                            res.put("connected", true);
                            res.put("dialLaunched", true);
                            res.put("deviceName", deviceName);
                            call.resolve(res);
                        } else {
                            call.reject("Nem sikerült elindítani a YouTube lejátszást a TV-n.");
                        }
                    });
                }).start(), 380);
            });

            new Thread(() -> {
                String directMp4 = fetchYoutubeDirectMp4(videoId);
                if (directMp4 != null && !directMp4.isEmpty()) {
                    mainHandler.post(() ->
                        loadRemoteMediaInternal(
                            session,
                            directMp4,
                            title,
                            subtitle,
                            posterUrl,
                            "video/mp4",
                            positionSeconds,
                            durationSeconds,
                            deviceName,
                            (success, statusCode, resolvedDevice) -> {
                                if (success) {
                                    JSObject res = new JSObject();
                                    res.put("connected", true);
                                    res.put("dialLaunched", false);
                                    res.put("deviceName", resolvedDevice);
                                    call.resolve(res);
                                } else if (deviceHost != null && !deviceHost.isEmpty()) {
                                    launchDialFallback.run();
                                } else {
                                    resetStaleCastState();
                                    call.reject("A TV nem tudta lejátszani a YouTube videót (" + statusCode + ").");
                                }
                            }
                        )
                    );
                    return;
                }
                launchDialFallback.run();
            }).start();
        });
    }

    private String fetchYoutubeDirectMp4(String videoId) {
        String[][] clients = new String[][] {
            {
                "ANDROID_VR",
                "1.60.19",
                "com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip",
                "Oculus",
                "Quest 3",
                "12L",
                "32"
            },
            {
                "ANDROID",
                "20.10.38",
                "com.google.android.youtube/20.10.38 (Linux; U; Android 14; Pixel 8) gzip",
                "Google",
                "Pixel 8",
                "14",
                "34"
            },
        };

        for (String[] client : clients) {
            HttpsURLConnection conn = null;
            try {
                URL apiUrl = new URL("https://www.youtube.com/youtubei/v1/player?prettyPrint=false");
                conn = (HttpsURLConnection) apiUrl.openConnection();
                conn.setSSLSocketFactory(IPV4_SSL_FACTORY);
                conn.setRequestMethod("POST");
                conn.setConnectTimeout(7000);
                conn.setReadTimeout(7000);
                conn.setDoOutput(true);
                conn.setRequestProperty("Content-Type", "application/json");
                conn.setRequestProperty("User-Agent", client[2]);

                JSONObject clientObj = new JSONObject();
                clientObj.put("clientName", client[0]);
                clientObj.put("clientVersion", client[1]);
                clientObj.put("deviceMake", client[3]);
                clientObj.put("deviceModel", client[4]);
                clientObj.put("osName", "Android");
                clientObj.put("osVersion", client[5]);
                clientObj.put("androidSdkVersion", Integer.parseInt(client[6]));
                clientObj.put("hl", "hu");
                clientObj.put("gl", "HU");

                JSONObject contextObj = new JSONObject();
                contextObj.put("client", clientObj);

                JSONObject payload = new JSONObject();
                payload.put("videoId", videoId);
                payload.put("context", contextObj);
                payload.put("contentCheckOk", true);
                payload.put("racyCheckOk", true);

                try (OutputStream os = conn.getOutputStream()) {
                    os.write(payload.toString().getBytes(StandardCharsets.UTF_8));
                }

                if (conn.getResponseCode() >= 200 && conn.getResponseCode() < 300) {
                    StringBuilder sb = new StringBuilder();
                    try (BufferedReader br = new BufferedReader(new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8))) {
                        String line;
                        while ((line = br.readLine()) != null) {
                            sb.append(line);
                        }
                    }
                    JSONObject json = new JSONObject(sb.toString());
                    JSONObject streaming = json.optJSONObject("streamingData");
                    if (streaming != null) {
                        JSONArray formats = streaming.optJSONArray("formats");
                        String bestUrl = null;
                        int bestScore = -1;
                        if (formats != null) {
                            for (int i = 0; i < formats.length(); i++) {
                                JSONObject f = formats.optJSONObject(i);
                                if (f == null) continue;
                                String u = f.optString("url", "");
                                String mime = f.optString("mimeType", "").toLowerCase(Locale.ROOT);
                                int h = f.optInt("height", 0);
                                if (!u.isEmpty() && mime.contains("video/mp4")) {
                                    boolean h264Compatible = mime.contains("avc1") ||
                                        (!mime.contains("av01") && !mime.contains("vp09") && !mime.contains("vp9"));
                                    int score = (h264Compatible ? 10000 : 0) + h;
                                    if (score > bestScore) {
                                        bestScore = score;
                                        bestUrl = u;
                                    }
                                }
                            }
                        }
                        if (bestUrl != null) {
                            return bestUrl;
                        }
                    }
                }
            } catch (Exception ignored) {
                // try next client
            } finally {
                if (conn != null) conn.disconnect();
            }
        }
        return null;
    }

    private boolean launchYouTubeDial(String host, String videoId, int positionSeconds) {
        HttpURLConnection conn = null;
        try {
            URL dialUrl = new URL("http://" + host + ":8008/apps/YouTube");
            conn = (HttpURLConnection) dialUrl.openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(6000);
            conn.setReadTimeout(6000);
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "text/plain; charset=UTF-8");
            String body = "v=" + Uri.encode(videoId);
            if (positionSeconds > 0) {
                body += "&t=" + positionSeconds;
            }
            try (OutputStream os = conn.getOutputStream()) {
                os.write(body.getBytes(StandardCharsets.UTF_8));
            }
            int code = conn.getResponseCode();
            return code >= 200 && code < 300;
        } catch (Exception ignored) {
            return false;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void extractStreamViaHiddenWebView(
        String embedUrl,
        String referer,
        StreamCallback onFound,
        ErrorCallback onError
    ) {
        Handler mainHandler = new Handler(Looper.getMainLooper());
        AtomicBoolean completed = new AtomicBoolean(false);
        WebView[] webViewHolder = new WebView[1];

        Runnable cleanup = () -> {
            WebView wv = webViewHolder[0];
            if (wv != null) {
                try {
                    wv.stopLoading();
                    ViewGroup parent = (ViewGroup) wv.getParent();
                    if (parent != null) parent.removeView(wv);
                    wv.destroy();
                } catch (Exception ignored) {}
                webViewHolder[0] = null;
            }
        };

        StreamCallback finishWithStream = (streamUrl, mimeType) -> {
            if (!completed.compareAndSet(false, true)) return;
            mainHandler.post(() -> {
                cleanup.run();
                onFound.onFound(streamUrl, mimeType);
            });
        };

        if (isVkEmbedUrl(embedUrl)) {
            new Thread(() -> {
                String[] vkResult = extractVkStreamFromEmbed(embedUrl);
                if (vkResult != null && vkResult.length == 2) {
                    finishWithStream.onFound(vkResult[0], vkResult[1]);
                } else {
                    mainHandler.post(() -> onError.onError("Nem sikerült közvetlen videófolyamot kinyerni a VK lejátszóból."));
                }
            }).start();
            return;
        }

        mainHandler.post(() -> {
            try {
                WebView wv = new WebView(getContext());
                webViewHolder[0] = wv;
                wv.setBackgroundColor(Color.TRANSPARENT);
                wv.setAlpha(0f);
                wv.setClickable(false);
                wv.setFocusable(false);
                wv.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);

                WebSettings settings = wv.getSettings();
                settings.setJavaScriptEnabled(true);
                settings.setDomStorageEnabled(true);
                settings.setDatabaseEnabled(true);
                settings.setMediaPlaybackRequiresUserGesture(false);
                settings.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
                settings.setSupportMultipleWindows(true);
                settings.setJavaScriptCanOpenWindowsAutomatically(false);
                // Keep real Android Chrome version/platform consistent (just strip "; wv") to pass DDoS-Guard JS checks.
                String defaultUa = settings.getUserAgentString();
                if (defaultUa != null && !defaultUa.isEmpty()) {
                    settings.setUserAgentString(defaultUa.replace("; wv", ""));
                }

                CookieManager cookieManager = CookieManager.getInstance();
                cookieManager.setAcceptCookie(true);
                cookieManager.setAcceptThirdPartyCookies(wv, true);

                String hookJs = "(function(){" +
                    "if(window.__jbmtHooked)return;window.__jbmtHooked=true;" +
                    "window.__jbmtStream='';" +
                    "function save(u){try{" +
                    "  if(!u||typeof u!=='string')return;" +
                    "  var abs=new URL(u,location.href).href;" +
                    "  var low=abs.toLowerCase();var path=low.split('?')[0];" +
                    "  if(low.indexOf('http')!==0)return;" +
                    "  if(low.indexOf('bigbuckbunny')!==-1||low.indexOf('test-videos')!==-1||low.indexOf('/av1/')!==-1||low.indexOf('doubleclick')!==-1||low.indexOf('vast')!==-1||low.indexOf('preroll')!==-1)return;" +
                    "  if(path.endsWith('.ts')||path.endsWith('.m4s')||path.endsWith('.vtt')||path.endsWith('.jpg')||path.endsWith('.png')||path.endsWith('.webp'))return;" +
                    "  if(path.endsWith('.m3u8')||low.indexOf('.m3u8?')!==-1||path.endsWith('.mp4')||low.indexOf('.mp4?')!==-1||path.endsWith('/master.txt')){" +
                    "    if(!window.__jbmtStream)window.__jbmtStream=abs;" +
                    "  }" +
                    "}catch(e){}}" +
                    "try{var origFetch=window.fetch;if(origFetch){window.fetch=function(r){try{save(typeof r==='string'?r:(r&&r.url));}catch(e){}return origFetch.apply(this,arguments);};}}catch(e){}" +
                    "try{var origOpen=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(m,u){try{save(u);}catch(e){}return origOpen.apply(this,arguments);};}catch(e){}" +
                    "try{var desc=Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype,'src');if(desc&&desc.set){Object.defineProperty(HTMLMediaElement.prototype,'src',{get:desc.get,set:function(v){save(v);return desc.set.call(this,v);},configurable:true});}}catch(e){}" +
                    "try{var origSetAttr=Element.prototype.setAttribute;Element.prototype.setAttribute=function(k,v){try{if(k&&String(k).toLowerCase()==='src')save(v);}catch(e){}return origSetAttr.apply(this,arguments);};}catch(e){}" +
                    "})();";

                wv.setWebChromeClient(new WebChromeClient() {
                    @Override
                    public boolean onCreateWindow(WebView view, boolean isDialog, boolean isUserGesture, Message resultMsg) {
                        // Silently block ad popups opened by VOE / Filemoon players.
                        return false;
                    }
                });

                wv.setWebViewClient(new WebViewClient() {
                    @Override
                    public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                        if (request == null || request.getUrl() == null) return true;
                        String scheme = request.getUrl().getScheme();
                        if (scheme == null || (!"http".equalsIgnoreCase(scheme) && !"https".equalsIgnoreCase(scheme))) {
                            return true;
                        }
                        String host = request.getUrl().getHost();
                        if (host != null && isBlockedAdHost(host)) {
                            return true;
                        }
                        return false;
                    }

                    @Override
                    public void onPageStarted(WebView view, String url, Bitmap favicon) {
                        try {
                            view.evaluateJavascript(hookJs, null);
                        } catch (Exception ignored) {}
                    }

                    @Override
                    public void onPageFinished(WebView view, String url) {
                        try {
                            view.evaluateJavascript(hookJs, null);
                        } catch (Exception ignored) {}
                    }

                    @Override
                    public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                        if (!completed.get() && request != null && request.getUrl() != null) {
                            String u = request.getUrl().toString();
                            String mime = classifyMediaStreamUrl(u);
                            if (mime != null) {
                                finishWithStream.onFound(u, mime);
                            }
                        }
                        return super.shouldInterceptRequest(view, request);
                    }
                });

                ViewGroup root = (ViewGroup) getActivity().getWindow().getDecorView();
                FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(320, 240);
                root.addView(wv, lp);

                Map<String, String> headers = new HashMap<>();
                String resolvedReferer = (referer != null && !referer.isEmpty())
                    ? referer
                    : "https://jobbmintatv.pro/";
                headers.put("Referer", resolvedReferer);
                wv.loadUrl(embedUrl, headers);

                Runnable[] poller = new Runnable[1];
                poller[0] = new Runnable() {
                    int ticks = 0;
                    @Override
                    public void run() {
                        if (completed.get() || webViewHolder[0] == null) return;
                        ticks++;
                        if (ticks > 42) {
                            if (completed.compareAndSet(false, true)) {
                                cleanup.run();
                                onError.onError("Nem sikerült közvetlen videófolyamot kinyerni a külső lejátszóból.");
                            }
                            return;
                        }
                        boolean shouldClick = ticks >= 3;
                        String probeJs = "(function(){" +
                            "try{" +
                            "if(window.__jbmtStream&&window.__jbmtStream.indexOf('http')===0)return window.__jbmtStream;" +
                            "var scripts=document.querySelectorAll('script[type=\"application/json\"]');" +
                            "for(var s=0;s<scripts.length;s++){" +
                            "  try{" +
                            "    var arr=JSON.parse(scripts[s].textContent||'');" +
                            "    if(Array.isArray(arr)&&typeof arr[0]==='string'&&arr[0].length>20){" +
                            "      var rot=arr[0].replace(/[a-zA-Z]/g,function(c){return String.fromCharCode((c<='Z'?90:122)>=(c=c.charCodeAt(0)+13)?c:c-26);});" +
                            "      var clean=rot.replace(/@\\$|\\^\\^|~@|#&|!!|\\*~|%\\?|_~/g,'_').replace(/_/g,'');" +
                            "      var b1=atob(clean);" +
                            "      var sh='';" +
                            "      for(var k=0;k<b1.length;k++) sh+=String.fromCharCode((b1.charCodeAt(k)-3+256)%256);" +
                            "      var rawJson=atob(sh.split('').reverse().join(''));" +
                            "      var utf8Json; try{utf8Json=decodeURIComponent(escape(rawJson));}catch(ue){utf8Json=rawJson;}" +
                            "      var d=JSON.parse(utf8Json);" +
                            "      if(d&&Array.isArray(d.fallback)){" +
                            "        for(var f=0;f<d.fallback.length;f++){" +
                            "          if(d.fallback[f]&&d.fallback[f].file&&d.fallback[f].file.indexOf('http')===0) return d.fallback[f].file;" +
                            "        }" +
                            "      }" +
                            "      if(d&&d.direct_access_url&&d.direct_access_url.indexOf('http')===0) return d.direct_access_url;" +
                            "      if(d&&d.source&&d.source.indexOf('http')===0) return d.source;" +
                            "    }" +
                            "  }catch(je){}" +
                            "}" +
                            "var v=document.querySelector('video');" +
                            "if(v){" +
                            "  var rawSrc=v.currentSrc||v.src||(v.querySelector('source')&&v.querySelector('source').getAttribute('src'))||'';" +
                            "  if(rawSrc){" +
                            "    try{var abs=new URL(rawSrc,location.href).href;var low=abs.toLowerCase();" +
                            "      if(abs.indexOf('http')===0 && low.indexOf('bigbuckbunny')===-1 && low.indexOf('test-videos')===-1 && low.indexOf('/av1/')===-1) return abs;" +
                            "    }catch(ue){}" +
                            "  }" +
                            "  v.muted=true; if(v.play) try{v.play().catch(function(){});}catch(e){}" +
                            "}" +
                            (shouldClick
                                ? "var els=document.querySelectorAll('.vjs-big-play-button,.jw-icon-display,.plyr__control--overlaid,.voe-play,[class*=\"play-btn\"],button[aria-label*=\"play\" i]');" +
                                  "for(var i=0;i<Math.min(els.length,4);i++){try{els[i].click();}catch(e){}}"
                                : "") +
                            "}catch(e){} return '';" +
                            "})();";
                        wv.evaluateJavascript(probeJs, val -> {
                            if (val != null && val.length() > 8 && !completed.get()) {
                                String clean = val.replaceAll("^\"|\"$", "").replace("\\/", "/");
                                String mime = classifyMediaStreamUrl(clean);
                                if (mime != null) {
                                    finishWithStream.onFound(clean, mime);
                                }
                            }
                        });
                        mainHandler.postDelayed(this, 850);
                    }
                };
                mainHandler.postDelayed(poller[0], 700);
            } catch (Exception e) {
                if (completed.compareAndSet(false, true)) {
                    cleanup.run();
                    onError.onError("Nem sikerült elindítani a belső lejátszót.");
                }
            }
        });
    }

    private boolean isBlockedAdHost(String rawHost) {
        String h = rawHost.toLowerCase(Locale.ROOT);
        return h.contains("doubleclick") || h.contains("googlesyndication") ||
            h.contains("popads") || h.contains("propellerads") ||
            h.contains("exoclick") || h.contains("adsterra") ||
            h.contains("juicyads") || h.contains("onclickads") ||
            h.contains("realsrv") || h.contains("highperformanceformat") ||
            h.contains("tsyndicate") || h.contains("trafficjunky");
    }

    @PluginMethod
    public void extractEmbedStream(PluginCall call) {
        String embedUrl = call.getString("embedUrl", "");
        String referer = call.getString("referer", "https://jobbmintatv.pro/");
        if (embedUrl == null || embedUrl.isEmpty()) {
            call.reject("Hiányzó beágyazási link.");
            return;
        }
        extractStreamViaHiddenWebView(
            embedUrl,
            referer,
            (streamUrl, mimeType) -> {
                JSObject res = new JSObject();
                res.put("url", streamUrl);
                res.put("mimeType", mimeType);
                call.resolve(res);
            },
            call::reject
        );
    }

    @SuppressLint("SetJavaScriptEnabled")
    @PluginMethod
    public void extractAndCastEmbed(PluginCall call) {
        String embedUrl = call.getString("embedUrl", "");
        String referer = call.getString("referer", "https://jobbmintatv.pro/");
        String title = call.getString("title", "JobbMintATv");
        String subtitle = call.getString("subtitle", "");
        String posterUrl = call.getString("posterUrl", "");
        int positionSeconds = call.getInt("positionSeconds", 0);
        int durationSeconds = call.getInt("durationSeconds", 0);
        boolean forcePicker = Boolean.TRUE.equals(call.getBoolean("forcePicker", false));
        boolean isAutoRetry = Boolean.TRUE.equals(call.getBoolean("isAutoRetry", false));

        if (embedUrl == null || embedUrl.isEmpty()) {
            call.reject("Hiányzó beágyazási link.");
            return;
        }

        mainHandler.post(this::clearRecoveryTimers);
        if (!isAutoRetry) {
            consecutiveAutoRetries = 0;
        }

        SessionCallback runExtract = session ->
            extractStreamViaHiddenWebView(
                embedUrl,
                referer,
                (streamUrl, mimeType) ->
                    loadRemoteMedia(session, streamUrl, title, subtitle, posterUrl, mimeType, positionSeconds, durationSeconds, call, isAutoRetry),
                errMsg -> {
                    if (!isAutoRetry) {
                        resetStaleCastState();
                    }
                    call.reject(errMsg);
                }
            );

        if (isAutoRetry && !forcePicker) {
            resolveCastSessionSilent(call, 0, runExtract);
        } else {
            resolveCastSession(call, forcePicker, runExtract);
        }
    }

    private String classifyMediaStreamUrl(String rawUrl) {
        if (rawUrl == null || !rawUrl.startsWith("http")) return null;
        String lower = rawUrl.toLowerCase(Locale.ROOT);
        String pathPart = lower.split("\\?")[0];
        if (lower.contains("doubleclick") || lower.contains("googlesyndication") ||
            lower.contains("googleadservices") || lower.contains("analytics") ||
            lower.contains("test-videos.co.uk") || lower.contains("bigbuckbunny") ||
            lower.contains("/av1/") || lower.contains("iframes-") || lower.contains("/iframes") ||
            pathPart.contains("thumb") || pathPart.contains("preview") || pathPart.contains("sprite") ||
            pathPart.contains("storyboard") || pathPart.contains("trickplay") ||
            lower.contains("preroll") || lower.contains("vast") || lower.contains("vpaid") ||
            lower.contains(".ads.") || lower.contains("/ads/")) {
            return null;
        }
        if (pathPart.endsWith(".ts") || pathPart.endsWith(".m4s") || pathPart.endsWith(".vtt") ||
            pathPart.endsWith(".jpg") || pathPart.endsWith(".png") || pathPart.endsWith(".webp") ||
            pathPart.endsWith(".css") || pathPart.endsWith(".js")) {
            return null;
        }
        if (pathPart.endsWith(".m3u8") || lower.contains(".m3u8?") || lower.contains("master.m3u8") || pathPart.endsWith("/master.txt")) {
            return "application/x-mpegURL";
        }
        if (pathPart.endsWith(".mp4") || lower.contains(".mp4?")) {
            return "video/mp4";
        }
        return null;
    }

    private void loadRemoteMedia(
        @NonNull CastSession session,
        String url,
        String title,
        String subtitle,
        String posterUrl,
        String mimeType,
        int positionSeconds,
        int durationSeconds,
        PluginCall call
    ) {
        loadRemoteMedia(session, url, title, subtitle, posterUrl, mimeType, positionSeconds, durationSeconds, call, false);
    }

    private void loadRemoteMedia(
        @NonNull CastSession session,
        String url,
        String title,
        String subtitle,
        String posterUrl,
        String mimeType,
        int positionSeconds,
        int durationSeconds,
        PluginCall call,
        boolean preserveSessionOnFailure
    ) {
        String deviceName = session.getCastDevice() != null
            ? session.getCastDevice().getFriendlyName()
            : "Chromecast / Android TV";

        loadRemoteMediaInternal(
            session,
            url,
            title,
            subtitle,
            posterUrl,
            mimeType,
            positionSeconds,
            durationSeconds,
            deviceName,
            (success, statusCode, resolvedName) -> {
                if (success) {
                    JSObject res = new JSObject();
                    res.put("connected", true);
                    res.put("deviceName", resolvedName);
                    call.resolve(res);
                } else {
                    if (!preserveSessionOnFailure && !session.isConnected()) {
                        resetStaleCastState();
                    }
                    call.reject("A TV nem tudta elindítani a videót (" + statusCode + "). Próbálj másik minőséget!");
                }
            }
        );
    }

    private void loadRemoteMediaInternal(
        @NonNull CastSession session,
        String url,
        String title,
        String subtitle,
        String posterUrl,
        String mimeType,
        int positionSeconds,
        int durationSeconds,
        String deviceName,
        MediaLoadCallback callback
    ) {
        RemoteMediaClient client = session.getRemoteMediaClient();
        if (client == null) {
            callback.onComplete(false, -1, deviceName);
            return;
        }

        clearRecoveryTimers();
        lastUrl = url != null ? url : "";
        lastTitle = title != null && !title.isEmpty() ? title : "JobbMintATv";
        lastSubtitle = subtitle != null ? subtitle : "";
        lastPosterUrl = posterUrl != null ? posterUrl : "";
        lastMimeType = (mimeType != null && !mimeType.isEmpty()) ? mimeType : "video/mp4";
        lastDurationSeconds = Math.max(0, durationSeconds);
        lastKnownPositionSeconds = Math.max(0, positionSeconds);
        lastDeviceName = deviceName != null ? deviceName : "Chromecast / Android TV";
        try {
            MediaRouter.RouteInfo selected = MediaRouter.getInstance(getContext()).getSelectedRoute();
            if (selected != null && !selected.isDefault()) {
                lastRouteId = selected.getId();
            }
        } catch (Exception ignored) {}

        castActive = true;
        explicitlyStopped = false;
        reconnecting = false;
        playingHealthySinceMs = 0L;
        persistCastSnapshot();
        attachRemoteMediaObserver(session);

        MediaMetadata metadata = new MediaMetadata(MediaMetadata.MEDIA_TYPE_MOVIE);
        metadata.putString(MediaMetadata.KEY_TITLE, lastTitle);
        if (!lastSubtitle.isEmpty()) {
            metadata.putString(MediaMetadata.KEY_SUBTITLE, lastSubtitle);
        }
        if (!lastPosterUrl.isEmpty()) {
            metadata.addImage(new WebImage(Uri.parse(lastPosterUrl)));
        }

        MediaInfo.Builder mediaBuilder = new MediaInfo.Builder(lastUrl)
            .setStreamType(MediaInfo.STREAM_TYPE_BUFFERED)
            .setContentType(lastMimeType)
            .setMetadata(metadata);

        String lowerMime = lastMimeType.toLowerCase(Locale.ROOT);
        String lowerUrl = lastUrl.toLowerCase(Locale.ROOT);
        if (lowerMime.contains("mpegurl") || lowerUrl.contains(".m3u8")) {
            mediaBuilder
                .setHlsSegmentFormat(HlsSegmentFormat.TS)
                .setHlsVideoSegmentFormat(HlsVideoSegmentFormat.MPEG2_TS);
        }

        if (durationSeconds > 0) {
            mediaBuilder.setStreamDuration((long) durationSeconds * 1000L);
        }
        MediaInfo mediaInfo = mediaBuilder.build();

        MediaLoadRequestData request = new MediaLoadRequestData.Builder()
            .setMediaInfo(mediaInfo)
            .setAutoplay(true)
            .setCurrentTime((long) Math.max(0, positionSeconds) * 1000L)
            .build();

        client.load(request).setResultCallback(result -> {
            if (result.getStatus().isSuccess()) {
                callback.onComplete(true, result.getStatus().getStatusCode(), lastDeviceName);
            } else {
                callback.onComplete(false, result.getStatus().getStatusCode(), lastDeviceName);
            }
        });
    }

    @PluginMethod
    public void control(PluginCall call) {
        String action = call.getString("action", "");
        int pos = call.getInt("positionSeconds", 0);
        Double volume = call.getDouble("volume");
        Boolean muted = call.getBoolean("muted");

        getActivity().runOnUiThread(() -> {
            try {
                if ("stop".equals(action)) {
                    explicitlyStopped = true;
                    castActive = false;
                    reconnecting = false;
                    consecutiveAutoRetries = 0;
                    persistCastSnapshot();
                    resetStaleCastState();
                    call.resolve();
                    return;
                }
                CastSession session = CastContext.getSharedInstance(getContext()).getSessionManager().getCurrentCastSession();
                if (session == null) {
                    call.resolve();
                    return;
                }
                RemoteMediaClient client = session.getRemoteMediaClient();
                if ("volume".equals(action) && volume != null) {
                    session.setVolume(Math.max(0.0, Math.min(1.0, volume)));
                } else if ("mute".equals(action) && muted != null) {
                    session.setMute(muted);
                } else if (client != null) {
                    if ("play".equals(action)) {
                        client.play();
                    } else if ("pause".equals(action)) {
                        client.pause();
                    } else if ("seek".equals(action)) {
                        lastKnownPositionSeconds = Math.max(0, pos);
                        persistCastSnapshot();
                        MediaSeekOptions seekOptions = new MediaSeekOptions.Builder()
                            .setPosition((long) Math.max(0, pos) * 1000L)
                            .setResumeState(MediaSeekOptions.RESUME_STATE_PLAY)
                            .build();
                        client.seek(seekOptions);
                    }
                }
                call.resolve();
            } catch (Exception e) {
                call.reject(e.getMessage());
            }
        });
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            try {
                CastSession session = CastContext.getSharedInstance(getContext()).getSessionManager().getCurrentCastSession();
                JSObject res = new JSObject();
                res.put("reconnecting", reconnecting);
                res.put("lastKnownPositionSeconds", lastKnownPositionSeconds);
                if (lastTitle != null && !lastTitle.isEmpty()) {
                    res.put("mediaTitle", lastTitle);
                }

                if (session == null || !session.isConnected()) {
                    res.put("connected", false);
                    if (castActive && !explicitlyStopped) {
                        res.put("idleReason", "INTERRUPTED");
                    } else {
                        res.put("idleReason", "NONE");
                    }
                    call.resolve(res);
                    return;
                }

                attachRemoteMediaObserver(session);
                res.put("connected", true);
                res.put("deviceName", session.getCastDevice() != null ? session.getCastDevice().getFriendlyName() : "Chromecast / Android TV");
                res.put("volume", session.getVolume());
                res.put("muted", session.isMute());

                RemoteMediaClient client = session.getRemoteMediaClient();
                if (client != null) {
                    int ps = client.getPlayerState();
                    String stateStr = "IDLE";
                    if (ps == MediaStatus.PLAYER_STATE_PLAYING) stateStr = "PLAYING";
                    else if (ps == MediaStatus.PLAYER_STATE_PAUSED) stateStr = "PAUSED";
                    else if (ps == MediaStatus.PLAYER_STATE_BUFFERING) stateStr = "BUFFERING";
                    res.put("playerState", stateStr);

                    MediaStatus mediaStatus = client.getMediaStatus();
                    int idleReasonCode = mediaStatus != null ? mediaStatus.getIdleReason() : MediaStatus.IDLE_REASON_NONE;
                    String idleReasonStr = "NONE";
                    if (idleReasonCode == MediaStatus.IDLE_REASON_FINISHED) idleReasonStr = "FINISHED";
                    else if (idleReasonCode == MediaStatus.IDLE_REASON_CANCELED) idleReasonStr = "CANCELED";
                    else if (idleReasonCode == MediaStatus.IDLE_REASON_INTERRUPTED) idleReasonStr = "INTERRUPTED";
                    else if (idleReasonCode == MediaStatus.IDLE_REASON_ERROR) idleReasonStr = "ERROR";
                    res.put("idleReason", idleReasonStr);

                    int approxPos = (int) (client.getApproximateStreamPosition() / 1000L);
                    if (ps != MediaStatus.PLAYER_STATE_IDLE && approxPos > 0) {
                        lastKnownPositionSeconds = approxPos;
                        res.put("currentTime", approxPos);
                        res.put("lastKnownPositionSeconds", approxPos);
                    } else {
                        res.put("currentTime", lastKnownPositionSeconds);
                    }

                    if (client.getMediaInfo() != null && client.getMediaInfo().getStreamDuration() > 0) {
                        int dur = (int) (client.getMediaInfo().getStreamDuration() / 1000L);
                        lastDurationSeconds = dur;
                        res.put("duration", dur);
                    } else if (lastDurationSeconds > 0) {
                        res.put("duration", lastDurationSeconds);
                    }
                } else {
                    res.put("playerState", "IDLE");
                    res.put("idleReason", "NONE");
                    res.put("currentTime", lastKnownPositionSeconds);
                    if (lastDurationSeconds > 0) {
                        res.put("duration", lastDurationSeconds);
                    }
                }
                call.resolve(res);
            } catch (Exception e) {
                call.reject(e.getMessage());
            }
        });
    }

    @PluginMethod
    public void openExternalPlayer(PluginCall call) {
        String url = call.getString("url", "");
        String title = call.getString("title", "JobbMintATv");
        String mimeType = call.getString("mimeType", "video/*");

        Intent intent = new Intent(Intent.ACTION_VIEW);
        intent.setDataAndType(Uri.parse(url), mimeType);
        intent.putExtra("title", title);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getActivity().startActivity(Intent.createChooser(intent, "Lejátszás megnyitása ezzel:"));
        call.resolve();
    }

    @PluginMethod
    public void openExternalUrl(PluginCall call) {
        String url = call.getString("url", "");
        String packageName = call.getString("packageName", "");
        if (url == null || (!url.startsWith("http://") && !url.startsWith("https://"))) {
            call.reject("Érvénytelen URL.");
            return;
        }
        getActivity().runOnUiThread(() -> {
            try {
                Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                if (packageName != null && !packageName.isEmpty()) {
                    intent.setPackage(packageName);
                    try {
                        getActivity().startActivity(intent);
                        call.resolve();
                        return;
                    } catch (Exception ignored) {
                        intent.setPackage(null);
                    }
                }
                getActivity().startActivity(intent);
                call.resolve();
            } catch (Exception e) {
                call.reject("Nem sikerült megnyitni a külső alkalmazást.");
            }
        });
    }

    private boolean isVkEmbedUrl(String rawUrl) {
        if (rawUrl == null) return false;
        try {
            String host = Uri.parse(rawUrl).getHost();
            if (host == null) return false;
            String lower = host.toLowerCase(Locale.ROOT);
            return lower.equals("vk.ru") || lower.endsWith(".vk.ru") ||
                lower.equals("vk.com") || lower.endsWith(".vk.com") ||
                lower.equals("vkvideo.ru") || lower.endsWith(".vkvideo.ru");
        } catch (Exception ignored) {
            return false;
        }
    }

    private String readIpv4HttpsText(String targetUrl, Map<String, String> headers) {
        HttpsURLConnection conn = null;
        try {
            URL u = new URL(targetUrl);
            conn = (HttpsURLConnection) u.openConnection();
            conn.setSSLSocketFactory(IPV4_SSL_FACTORY);
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(9000);
            conn.setReadTimeout(9000);
            conn.setInstanceFollowRedirects(true);
            if (headers != null) {
                for (Map.Entry<String, String> entry : headers.entrySet()) {
                    conn.setRequestProperty(entry.getKey(), entry.getValue());
                }
            }
            if (conn.getResponseCode() < 200 || conn.getResponseCode() >= 300) {
                return null;
            }
            StringBuilder sb = new StringBuilder();
            try (BufferedReader br = new BufferedReader(new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8))) {
                String line;
                while ((line = br.readLine()) != null) {
                    sb.append(line);
                }
            }
            return sb.toString();
        } catch (Exception ignored) {
            return null;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private String[] extractVkStreamFromEmbed(String embedUrl) {
        try {
            Uri uri = Uri.parse(embedUrl);
            String host = uri.getHost();
            if (host == null) return null;
            String oid = uri.getQueryParameter("oid");
            String id = uri.getQueryParameter("id");
            String hash = uri.getQueryParameter("hash");
            if ((oid == null || id == null) && uri.getPath() != null) {
                Matcher pm = Pattern.compile("/video(-?\\d+)_(\\d+)").matcher(uri.getPath());
                if (pm.find()) {
                    oid = pm.group(1);
                    id = pm.group(2);
                }
            }

            String hostOrigin = "https://" + host;
            String targetUrl = (uri.getPath() != null && uri.getPath().contains("video_ext.php")) || oid == null || id == null
                ? embedUrl
                : hostOrigin + "/video_ext.php?oid=" + Uri.encode(oid) + "&id=" + Uri.encode(id) +
                  (hash != null && !hash.isEmpty() ? "&hash=" + Uri.encode(hash) : "");

            String ua = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
            Map<String, String> pageHeaders = new HashMap<>();
            pageHeaders.put("User-Agent", ua);
            pageHeaders.put("Referer", "https://jobbmintatv.pro/");

            String html = readIpv4HttpsText(targetUrl, pageHeaders);
            if (html == null || html.isEmpty()) return null;

            if (oid == null || id == null) {
                Matcher vm = Pattern.compile("\"video\"\\s*:\\s*\"(-?\\d+)_(\\d+)\"").matcher(html);
                if (vm.find()) {
                    oid = vm.group(1);
                    id = vm.group(2);
                }
            }

            Matcher tokM = Pattern.compile("\"access_token\"\\s*:\\s*\"([^\"]+)\"").matcher(html);
            Matcher domM = Pattern.compile("\"apiDomain\"\\s*:\\s*\"([^\"]+)\"").matcher(html);

            if (tokM.find() && oid != null && id != null) {
                String token = tokM.group(1);
                String apiDomain = domM.find() ? domM.group(1) : ("api." + host);
                String videoKey = oid + "_" + id + (hash != null && !hash.isEmpty() ? "_" + hash : "");
                String apiUrl = "https://" + apiDomain + "/method/video.get?videos=" + Uri.encode(videoKey) +
                    "&extended=1&access_token=" + Uri.encode(token) + "&v=5.291";

                Map<String, String> apiHeaders = new HashMap<>();
                apiHeaders.put("User-Agent", ua);
                apiHeaders.put("Origin", hostOrigin);
                apiHeaders.put("Referer", hostOrigin + "/");

                String apiResp = readIpv4HttpsText(apiUrl, apiHeaders);
                if (apiResp != null) {
                    JSONObject json = new JSONObject(apiResp);
                    JSONObject respObj = json.optJSONObject("response");
                    JSONArray items = respObj != null ? respObj.optJSONArray("items") : null;
                    JSONObject item = items != null && items.length() > 0 ? items.optJSONObject(0) : null;
                    JSONObject files = item != null ? item.optJSONObject("files") : null;
                    if (files != null) {
                        String[] mp4Keys = new String[] { "mp4_1080", "mp4_720", "mp4_480", "mp4_360", "mp4_240" };
                        for (String key : mp4Keys) {
                            String u = files.optString(key, "");
                            if (u.startsWith("http")) {
                                return new String[] { u, "video/mp4" };
                            }
                        }
                        String hls = files.optString("hls", "");
                        if (hls.startsWith("http")) {
                            return new String[] { hls, "application/x-mpegURL" };
                        }
                    }
                }
            }

            for (int h : new int[] { 1080, 720, 480, 360 }) {
                Matcher mp4M = Pattern.compile("\"(?:url" + h + "|mp4_" + h + ")\"\\s*:\\s*\"([^\"]+)\"").matcher(html);
                if (mp4M.find()) {
                    String u = mp4M.group(1).replace("\\/", "/");
                    if (u.startsWith("http")) {
                        return new String[] { u, "video/mp4" };
                    }
                }
            }
            Matcher hlsM = Pattern.compile("\"hls\"\\s*:\\s*\"([^\"]+)\"").matcher(html);
            if (hlsM.find()) {
                String u = hlsM.group(1).replace("\\/", "/");
                if (u.startsWith("http")) {
                    return new String[] { u, "application/x-mpegURL" };
                }
            }
        } catch (Exception ignored) {}
        return null;
    }

    @PluginMethod
    public void httpFetch(PluginCall call) {
        String rawUrl = call.getString("url", "");
        String method = call.getString("method", "GET");
        String reqBody = call.getString("body", null);
        JSObject headersObj = call.getObject("headers", new JSObject());
        Integer timeoutObj = call.getInt("timeoutMs", 12000);
        int timeoutMs = timeoutObj != null ? timeoutObj : 12000;
        boolean forceIpv4 = Boolean.TRUE.equals(call.getBoolean("forceIpv4", false));
        boolean manualRedirect = Boolean.TRUE.equals(call.getBoolean("manualRedirect", false));

        if (rawUrl == null || (!rawUrl.startsWith("http://") && !rawUrl.startsWith("https://"))) {
            call.reject("Érvénytelen HTTP URL.");
            return;
        }

        final String httpMethod = "POST".equalsIgnoreCase(method) ? "POST" : "GET";

        new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                String currentUrl = rawUrl;
                JSArray setCookies = new JSArray();
                int redirects = 0;

                while (true) {
                    URL u = new URL(currentUrl);
                    conn = (HttpURLConnection) u.openConnection();
                    if (forceIpv4 && conn instanceof HttpsURLConnection) {
                        ((HttpsURLConnection) conn).setSSLSocketFactory(IPV4_SSL_FACTORY);
                    }
                    conn.setInstanceFollowRedirects(false);
                    conn.setRequestMethod(httpMethod);
                    conn.setConnectTimeout(timeoutMs);
                    conn.setReadTimeout(timeoutMs);

                    if (headersObj != null) {
                        Iterator<String> keys = headersObj.keys();
                        while (keys.hasNext()) {
                            String key = keys.next();
                            if (!headersObj.isNull(key)) {
                                String val = headersObj.optString(key);
                                if (val != null && !val.isEmpty()) {
                                    conn.setRequestProperty(key, val);
                                }
                            }
                        }
                    }

                    if ("POST".equals(httpMethod) && reqBody != null) {
                        conn.setDoOutput(true);
                        try (OutputStream os = conn.getOutputStream()) {
                            os.write(reqBody.getBytes(StandardCharsets.UTF_8));
                        }
                    }

                    int status = conn.getResponseCode();
                    Map<String, List<String>> respHeaders = conn.getHeaderFields();
                    if (respHeaders != null) {
                        for (Map.Entry<String, List<String>> entry : respHeaders.entrySet()) {
                            if ("set-cookie".equalsIgnoreCase(entry.getKey()) && entry.getValue() != null) {
                                for (String c : entry.getValue()) {
                                    setCookies.put(c);
                                }
                            }
                        }
                    }

                    String locationHeader = "";
                    if (status >= 300 && status < 400) {
                        String loc = conn.getHeaderField("Location");
                        if (loc != null && !loc.isEmpty()) {
                            locationHeader = new URL(u, loc).toString();
                            if (!manualRedirect && redirects < 5) {
                                currentUrl = locationHeader;
                                conn.disconnect();
                                conn = null;
                                redirects++;
                                continue;
                            }
                        }
                    }

                    InputStream is = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
                    ByteArrayOutputStream baos = new ByteArrayOutputStream();
                    if (is != null) {
                        byte[] buf = new byte[8192];
                        int n;
                        while ((n = is.read(buf)) != -1) {
                            baos.write(buf, 0, n);
                        }
                        is.close();
                    }

                    String contentType = conn.getContentType();
                    String videaXs = conn.getHeaderField("x-videa-xs");
                    String bodyBase64 = Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP);

                    JSObject res = new JSObject();
                    res.put("status", status);
                    res.put("ok", status >= 200 && status < 300);
                    res.put("contentType", contentType != null ? contentType : "");
                    res.put("videaXs", videaXs != null ? videaXs : "");
                    res.put("bodyBase64", bodyBase64);
                    res.put("setCookies", setCookies);
                    res.put("finalUrl", currentUrl);
                    if (!locationHeader.isEmpty()) {
                        res.put("location", locationHeader);
                    }
                    call.resolve(res);
                    return;
                }
            } catch (Exception e) {
                call.reject("Hálózati hiba: " + (e.getMessage() != null ? e.getMessage() : "ismeretlen hiba"));
            } finally {
                if (conn != null) {
                    conn.disconnect();
                }
            }
        }).start();
    }

    @PluginMethod
    public void exitApp(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            call.resolve();
            getActivity().finish();
        });
    }
}
