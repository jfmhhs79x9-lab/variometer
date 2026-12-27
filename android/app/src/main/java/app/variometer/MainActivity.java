package app.variometer;

import android.Manifest;
import android.app.Activity;
import android.content.ClipData;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.media.audiofx.AcousticEchoCanceler;
import android.media.audiofx.AudioEffect;
import android.media.audiofx.AutomaticGainControl;
import android.media.audiofx.NoiseSuppressor;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.MediaStore;
import android.util.Base64;
import android.view.View;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/** Shows the bundled web app and feeds it the phone's real magnetometer, motion sensors and unprocessed microphone. */
public class MainActivity extends Activity implements SensorEventListener {
    private static final String HOST = "variometer.app.local", HOME = "https://" + HOST + "/index.html";
    private static final int MIC = 1, FRAMES = 2048;

    private final Handler ui = new Handler(Looper.getMainLooper());
    private WebView web;
    private SensorManager sensors;
    private HandlerThread sensorThread;
    private final Object lock = new Object();
    private final StringBuilder mag = new StringBuilder(), acc = new StringBuilder(), gyr = new StringBuilder();
    private long clockFix; // some phones stamp readings with a clock that stops in deep sleep
    private boolean clockKnown;
    private volatile AudioLoop audio;
    private volatile LinkServer link;
    private final Map<String, OutputStream> open = new HashMap<>();
    private int files;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        sensors = (SensorManager) getSystemService(Context.SENSOR_SERVICE);
        web = new WebView(this);
        web.setBackgroundColor(Color.rgb(207, 216, 216));
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setTextZoom(100);
        web.addJavascriptInterface(new Bridge(), "Native");
        web.setWebViewClient(new Assets());
        setContentView(web);
        web.loadUrl(HOME);
    }

    /* ---------- Pages come only from inside the app ---------- */

    private class Assets extends WebViewClient {
        @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
            Uri u = r.getUrl();
            String scheme = String.valueOf(u.getScheme());
            if (scheme.equals("blob") || scheme.equals("data")) return null;
            String path = u.getPath() == null ? "" : u.getPath().substring(1);
            if (HOST.equals(u.getHost()) && !path.contains("..")) {
                try {
                    Map<String, String> h = new HashMap<>();
                    h.put("Cache-Control", "no-store");
                    return new WebResourceResponse(mime(path), path.matches(".*\\.(png|woff)") ? null : "utf-8", 200, "OK", h, getAssets().open(path));
                } catch (IOException e) { /* falls through to not found */ }
            }
            return new WebResourceResponse("text/plain", "utf-8", 404, "Not found", new HashMap<>(), new ByteArrayInputStream(new byte[0]));
        }
        @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) { return !HOST.equals(r.getUrl().getHost()); }
    }
    private static String mime(String p) {
        if (p.endsWith(".html")) return "text/html";
        if (p.endsWith(".js")) return "text/javascript";
        if (p.endsWith(".css")) return "text/css";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".woff")) return "font/woff";
        return "application/octet-stream";
    }
    private void js(final String code) { ui.post(() -> { if (web != null) web.evaluateJavascript(code, null); }); }

    /* ---------- Sensors ---------- */

    private Sensor magnetometer() { return sensors.getDefaultSensor(Sensor.TYPE_MAGNETIC_FIELD); }

    @Override protected void onResume() {
        super.onResume();
        web.onResume();
        sensorThread = new HandlerThread("sensors");
        sensorThread.start();
        Handler h = new Handler(sensorThread.getLooper());
        listen(magnetometer(), 10000, h);
        listen(sensors.getDefaultSensor(Sensor.TYPE_ACCELEROMETER), 20000, h);
        listen(sensors.getDefaultSensor(Sensor.TYPE_GYROSCOPE), 20000, h);
        ui.post(pump);
    }
    private void listen(Sensor s, int micros, Handler h) { if (s != null) sensors.registerListener(this, s, micros, 0, h); }

    @Override protected void onPause() {
        sensors.unregisterListener(this);
        ui.removeCallbacks(pump);
        if (sensorThread != null) { sensorThread.quitSafely(); sensorThread = null; }
        if (audio != null) { audio.lost = "The app left the screen."; audio.on = false; }
        // The page keeps running so that it can finish saving the recording.
        super.onPause();
    }
    @Override protected void onDestroy() {
        if (audio != null) audio.on = false;
        if (link != null) { link.close(); link = null; }
        WebView w = web; web = null;
        if (w != null) w.destroy();
        super.onDestroy();
    }

    @Override public void onSensorChanged(SensorEvent e) {
        synchronized (lock) {
            if (!clockKnown) {
                long d = SystemClock.elapsedRealtimeNanos() - e.timestamp;
                clockFix = Math.abs(d) > 1000000000L ? d : 0; clockKnown = true;
            }
            StringBuilder b = e.sensor.getType() == Sensor.TYPE_MAGNETIC_FIELD ? mag : e.sensor.getType() == Sensor.TYPE_GYROSCOPE ? gyr : acc;
            if (b.length() > 200000) b.setLength(0); // the page stopped listening
            b.append(b.length() == 0 ? "" : ",").append(String.format(Locale.US, "%.4f,%.4f,%.4f,%.4f", (e.timestamp + clockFix) / 1e9, e.values[0], e.values[1], e.values[2]));
        }
    }
    @Override public void onAccuracyChanged(Sensor s, int a) { }

    private final Runnable pump = new Runnable() {
        @Override public void run() {
            String code = null;
            synchronized (lock) {
                if (mag.length() + acc.length() + gyr.length() > 0) {
                    code = String.format(Locale.US, "window.VN&&VN.push&&VN.push(%.4f,[%s],[%s],[%s])", SystemClock.elapsedRealtimeNanos() / 1e9, mag, acc, gyr);
                    mag.setLength(0); acc.setLength(0); gyr.setLength(0);
                }
            }
            if (code != null && web != null) web.evaluateJavascript(code, null);
            ui.postDelayed(this, 50);
        }
    };

    /* ---------- Microphone ---------- */

    private void beginAudio() {
        if (audio != null) { js("VN.audioFailed('NotReadableError','The microphone is still closing.')"); return; }
        AudioLoop a = new AudioLoop();
        audio = a;
        a.start();
    }
    @Override public void onRequestPermissionsResult(int code, String[] names, int[] results) {
        if (code != MIC) return;
        if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) beginAudio();
        else js("VN.audioFailed('NotAllowedError','Microphone access was refused')");
    }

    private class AudioLoop extends Thread {
        volatile boolean on = true;
        volatile String lost;

        private AudioRecord build(int source, int rate) {
            try {
                int min = AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
                if (min <= 0) return null;
                AudioRecord r = new AudioRecord(source, rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, Math.max(min, rate)); // half a second of slack
                if (r.getState() == AudioRecord.STATE_INITIALIZED) return r;
                r.release();
            } catch (IllegalArgumentException | SecurityException e) { /* try the next choice */ }
            return null;
        }
        /** Switches an effect off and reports what the phone says: false = off, true = still on, null = not on this phone. */
        private Object off(AudioEffect e, ArrayList<AudioEffect> keep) {
            if (e == null) return JSONObject.NULL;
            keep.add(e);
            try { e.setEnabled(false); return e.getEnabled(); } catch (IllegalStateException x) { return JSONObject.NULL; }
        }

        @Override public void run() {
            android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_URGENT_AUDIO);
            boolean raw = "true".equals(((AudioManager) getSystemService(Context.AUDIO_SERVICE)).getProperty(AudioManager.PROPERTY_SUPPORT_AUDIO_SOURCE_UNPROCESSED));
            // Android requires both of these sources to run without gain control or noise reduction.
            int[] sources = raw ? new int[]{MediaRecorder.AudioSource.UNPROCESSED, MediaRecorder.AudioSource.VOICE_RECOGNITION} : new int[]{MediaRecorder.AudioSource.VOICE_RECOGNITION};
            AudioRecord rec = null; int source = 0;
            for (int s : sources) for (int rate : new int[]{48000, 44100}) if (rec == null) { rec = build(s, rate); source = s; }
            ArrayList<AudioEffect> effects = new ArrayList<>();
            try {
                if (rec == null) { js("VN.audioFailed('NotReadableError','The microphone did not open')"); return; }
                int session = rec.getAudioSessionId();
                JSONObject info = new JSONObject();
                info.put("rate", rec.getSampleRate()).put("micRate", rec.getSampleRate()).put("device", Build.MODEL);
                info.put("source", source == MediaRecorder.AudioSource.UNPROCESSED ? "unprocessed" : "voice recognition");
                info.put("echoCancellation", AcousticEchoCanceler.isAvailable() ? off(AcousticEchoCanceler.create(session), effects) : false);
                info.put("noiseSuppression", NoiseSuppressor.isAvailable() ? off(NoiseSuppressor.create(session), effects) : false);
                info.put("autoGainControl", AutomaticGainControl.isAvailable() ? off(AutomaticGainControl.create(session), effects) : false);
                rec.startRecording();
                if (rec.getRecordingState() != AudioRecord.RECORDSTATE_RECORDING) { js("VN.audioFailed('NotReadableError','Another app is using the microphone')"); return; }
                js("VN.audioStarted(" + info + ")");
                short[] buf = new short[FRAMES];
                byte[] out = new byte[FRAMES * 2];
                while (on) {
                    int n = 0;
                    while (n < FRAMES && on) {
                        int k = rec.read(buf, n, FRAMES - n);
                        if (k < 0) { lost = "The microphone stopped."; on = false; break; }
                        n += k;
                    }
                    for (int i = 0; i < n; i++) { out[2 * i] = (byte) buf[i]; out[2 * i + 1] = (byte) (buf[i] >> 8); }
                    if (n > 0) {
                        String b = Base64.encodeToString(out, 0, n * 2, Base64.NO_WRAP);
                        js("VN.pcm('" + b + "')");
                        LinkServer l = link;
                        if (l != null && l.wantsAudio()) l.send("pcm", "{\"r\":" + rec.getSampleRate() + ",\"d\":\"" + b + "\"}");
                    }
                }
                rec.stop();
            } catch (Exception e) {
                js("VN.audioFailed('NotReadableError'," + JSONObject.quote(String.valueOf(e.getMessage())) + ")");
            } finally {
                for (AudioEffect e : effects) e.release();
                if (rec != null) rec.release();
                audio = null;
                js((lost != null ? "VN.audioLost&&VN.audioLost(" + JSONObject.quote(lost) + ");" : "") + "VN.audioEnded&&VN.audioEnded()");
            }
        }
    }

    /* ---------- What the page may ask for ---------- */

    private class Bridge {
        @JavascriptInterface public String info() {
            JSONObject o = new JSONObject();
            try {
                Sensor m = magnetometer();
                o.put("model", Build.MODEL).put("android", Build.VERSION.RELEASE).put("mag", m != null).put("gyro", sensors.getDefaultSensor(Sensor.TYPE_GYROSCOPE) != null);
                if (m != null) o.put("magName", m.getName()).put("magVendor", m.getVendor()).put("magStep", m.getResolution()).put("magMax", m.getMaximumRange());
            } catch (org.json.JSONException e) { /* plain values cannot fail */ }
            return o.toString();
        }
        @JavascriptInterface public void startAudio() {
            ui.post(() -> {
                if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) beginAudio();
                else requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, MIC);
            });
        }
        @JavascriptInterface public void stopAudio() { AudioLoop a = audio; if (a != null) a.on = false; }

        @JavascriptInterface public String saveStart(String name, String type) {
            ContentValues v = new ContentValues();
            v.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
            v.put(MediaStore.MediaColumns.MIME_TYPE, type);
            v.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Variometer");
            v.put(MediaStore.MediaColumns.IS_PENDING, 1);
            try {
                Uri u = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
                if (u == null) return "";
                OutputStream o = getContentResolver().openOutputStream(u);
                if (o == null) return "";
                synchronized (open) { open.put(u.toString(), o); }
                return u.toString();
            } catch (IOException | RuntimeException e) { return ""; }
        }
        @JavascriptInterface public boolean saveChunk(String id, String data) {
            OutputStream o; synchronized (open) { o = open.get(id); }
            if (o == null) return false;
            try { o.write(Base64.decode(data, Base64.DEFAULT)); return true; }
            catch (IOException e) {
                synchronized (open) { open.remove(id); }
                try { o.close(); } catch (IOException x) { /* already failing */ }
                getContentResolver().delete(Uri.parse(id), null, null); // only the half-written file made above
                return false;
            }
        }
        @JavascriptInterface public String saveEnd(String id) {
            OutputStream o; synchronized (open) { o = open.remove(id); }
            if (o == null) return "";
            try { o.close(); } catch (IOException e) { return ""; }
            ContentValues v = new ContentValues();
            v.put(MediaStore.MediaColumns.IS_PENDING, 0);
            getContentResolver().update(Uri.parse(id), v, null, null);
            return id;
        }
        @JavascriptInterface public void share(String list, String title) {
            ui.post(() -> {
                try {
                    JSONArray a = new JSONArray(list);
                    ArrayList<Uri> uris = new ArrayList<>();
                    for (int i = 0; i < a.length(); i++) uris.add(Uri.parse(a.getString(i)));
                    if (uris.isEmpty()) return;
                    Intent in = new Intent(Intent.ACTION_SEND_MULTIPLE).setType("*/*").putExtra(Intent.EXTRA_SUBJECT, title);
                    in.putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris);
                    ClipData clip = ClipData.newRawUri(title, uris.get(0));
                    for (int i = 1; i < uris.size(); i++) clip.addItem(new ClipData.Item(uris.get(i)));
                    in.setClipData(clip);
                    in.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    startActivity(Intent.createChooser(in, title));
                } catch (org.json.JSONException e) { /* the page always sends a valid list */ }
            });
        }
        /** Switches the computer view on or off. Returns its address and code, or nothing when there is no local network. */
        @JavascriptInterface public String link(boolean on) {
            synchronized (MainActivity.this) {
                if (link != null) { link.close(); link = null; }
                if (!on) return "";
                String ip = address();
                if (ip == null) return "";
                try {
                    LinkServer l = new LinkServer(new LinkServer.Host() {
                        @Override public java.io.InputStream asset(String path) throws IOException { return getAssets().open(path); }
                        @Override public void command(String json) { js("VN.linkCommand&&VN.linkCommand(" + JSONObject.quote(json) + ")"); }
                        @Override public void viewers(int n) { js("VN.linkViewers&&VN.linkViewers(" + n + ")"); }
                    });
                    link = l;
                    return new JSONObject().put("url", "http://" + ip + ":" + l.port()).put("code", l.code).toString();
                } catch (IOException | org.json.JSONException e) { return ""; }
            }
        }
        @JavascriptInterface public void linkReply(int n, String b64) { LinkServer l = link; if (l != null) l.answer(n, b64); }
        @JavascriptInterface public void linkSend(String event, String data) { LinkServer l = link; if (l != null) l.send(event, data); }

        @JavascriptInterface public void bars(boolean dark) {
            ui.post(() -> {
                int c = dark ? Color.rgb(26, 4, 5) : Color.rgb(207, 216, 216);
                getWindow().setStatusBarColor(c); getWindow().setNavigationBarColor(c);
                getWindow().getDecorView().setSystemUiVisibility(dark ? 0 : View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
            });
        }
    }

    /** This phone's address on the Wi-Fi, or on its own hotspot. Never the mobile network's. */
    private static String address() {
        String best = null;
        try {
            for (java.net.NetworkInterface n : java.util.Collections.list(java.net.NetworkInterface.getNetworkInterfaces())) {
                if (!n.isUp() || n.isLoopback() || n.isPointToPoint() || n.getName().matches("(rmnet|ccmni|tun|ppp|dummy).*")) continue;
                for (java.net.InetAddress a : java.util.Collections.list(n.getInetAddresses()))
                    if (a instanceof java.net.Inet4Address && a.isSiteLocalAddress() && (best == null || n.getName().startsWith("wlan"))) best = a.getHostAddress();
            }
        } catch (java.net.SocketException e) { /* no network */ }
        return best;
    }

    @Override public void onBackPressed() {
        web.evaluateJavascript("window.VN&&VN.back?VN.back():false", handled -> { if (!"true".equals(handled)) moveTaskToBack(true); });
    }
}
