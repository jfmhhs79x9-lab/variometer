package app.variometer;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.List;
import java.util.Locale;
import java.util.Base64;
import java.util.Map;
import java.util.HashMap;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.SynchronousQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Lets a computer on the same Wi-Fi follow the session. The phone serves the page and the live data itself; nothing goes
 * through the internet. Runs only while the person has it switched on, and every stream and command needs the 6-digit code.
 * Plain Java with no Android classes, so it can be tested on any computer.
 */
final class LinkServer {
    interface Host {
        InputStream asset(String path) throws IOException;
        void command(String json);
        void viewers(int count);
    }
    private static final class Viewer {
        final BlockingQueue<byte[]> queue = new LinkedBlockingQueue<>(400);
        final boolean audio; final Socket socket;
        Viewer(Socket s, boolean a) { socket = s; audio = a; }
    }
    private static final int MAX_WRONG = 20;

    final String code = String.format(Locale.US, "%06d", new SecureRandom().nextInt(1000000));
    private final Host host;
    private final ServerSocket server;
    private final ExecutorService pool = new ThreadPoolExecutor(0, 40, 20, TimeUnit.SECONDS, new SynchronousQueue<>());
    private final List<Viewer> viewers = new CopyOnWriteArrayList<>();
    private final AtomicInteger wrong = new AtomicInteger();
    private final Map<Integer, CompletableFuture<byte[]>> asked = new ConcurrentHashMap<>();
    private final AtomicInteger asks = new AtomicInteger();
    private volatile boolean on = true;

    LinkServer(Host h) throws IOException {
        host = h;
        ServerSocket s = null;
        for (int p = 8420; p < 8430 && s == null; p++) try { s = new ServerSocket(p, 20); } catch (IOException e) { /* taken, try the next */ }
        server = s != null ? s : new ServerSocket(0, 20);
        Thread t = new Thread(this::accept, "link");
        t.setDaemon(true); t.start();
    }
    int port() { return server.getLocalPort(); }
    boolean wantsAudio() { for (Viewer v : viewers) if (v.audio) return true; return false; }

    void close() {
        on = false;
        try { server.close(); } catch (IOException e) { /* closing anyway */ }
        for (Viewer v : viewers) quiet(v.socket);
        pool.shutdownNow();
    }
    private static void quiet(Socket s) { try { s.close(); } catch (IOException e) { /* already gone */ } }

    /** Sends to every viewer. One that can't keep up is dropped; its page reconnects by itself. */
    void send(String event, String data) {
        boolean audio = event.equals("pcm");
        byte[] b = ("event: " + event + "\ndata: " + data.replace("\n", " ").replace("\r", " ") + "\n\n").getBytes(StandardCharsets.UTF_8);
        for (Viewer v : viewers) if (v.audio == audio && !v.queue.offer(b)) quiet(v.socket);
    }

    /** The app's answer to question n, as base64. Null means there is no such thing. */
    void answer(int n, String b64) {
        CompletableFuture<byte[]> f = asked.remove(n);
        if (f != null) try { f.complete(b64 == null ? null : Base64.getDecoder().decode(b64)); } catch (IllegalArgumentException e) { f.complete(null); }
    }
    /** Asks the app for saved data and waits for it. The fields must already be safe to put inside JSON. */
    private void ask(OutputStream out, String fields, String type) throws IOException {
        int n = asks.incrementAndGet();
        CompletableFuture<byte[]> f = new CompletableFuture<>();
        asked.put(n, f);
        host.command("{\"do\":\"read\",\"n\":" + n + "," + fields + "}");
        try { byte[] b = f.get(30, TimeUnit.SECONDS); reply(out, b == null ? 404 : 200, type, b == null ? new byte[0] : b); }
        catch (TimeoutException | ExecutionException e) { reply(out, 504, "text/plain", new byte[0]); }
        catch (InterruptedException e) { /* switched off */ }
        finally { asked.remove(n); }
    }

    private void accept() {
        while (on) {
            try {
                Socket s = server.accept();
                try { pool.execute(() -> { try { serve(s); } catch (IOException | RuntimeException e) { /* that visitor left */ } finally { quiet(s); } }); }
                catch (RuntimeException full) { quiet(s); }
            } catch (IOException e) { if (on) try { Thread.sleep(100); } catch (InterruptedException x) { return; } }
        }
    }

    private static String line(InputStream in) throws IOException {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        for (int c; (c = in.read()) != '\n'; ) { if (c < 0 || b.size() > 4096) throw new IOException("bad request"); if (c != '\r') b.write(c); }
        return b.toString("UTF-8");
    }
    private void serve(Socket s) throws IOException {
        s.setSoTimeout(15000); s.setTcpNoDelay(true);
        InputStream in = new BufferedInputStream(s.getInputStream());
        OutputStream out = s.getOutputStream();
        String[] first = line(in).split(" ");
        if (first.length < 2) return;
        Map<String, String> head = new HashMap<>();
        for (String l; !(l = line(in)).isEmpty(); ) { int c = l.indexOf(':'); if (c > 0 && head.size() < 60) head.put(l.substring(0, c).trim().toLowerCase(Locale.US), l.substring(c + 1).trim()); }
        // Only answer to a bare address. A web site that points its own name at this phone gets nothing.
        String name = head.getOrDefault("host", "").replaceAll(":\\d+$", "");
        if (!name.matches("[0-9.]+|\\[[0-9a-fA-F:.%]+\\]|localhost")) { reply(out, 403, "text/plain", "Use the address shown on the phone.".getBytes(StandardCharsets.UTF_8)); return; }

        String target = first[1], query = "";
        int q = target.indexOf('?');
        if (q >= 0) { query = target.substring(q + 1); target = target.substring(0, q); }
        boolean get = first[0].equals("GET"), post = first[0].equals("POST");

        if (get && (target.equals("/events") || target.equals("/check") || target.equals("/read")) || post && (target.equals("/cmd") || target.equals("/save"))) {
            if (wrong.get() >= MAX_WRONG) { reply(out, 429, "text/plain", new byte[0]); return; }
            String given = ""; boolean audio = false;
            for (String p : query.split("&")) { if (p.startsWith("code=")) given = p.substring(5); if (p.equals("audio=1")) audio = true; }
            if (!MessageDigest.isEqual(given.getBytes(StandardCharsets.UTF_8), code.getBytes(StandardCharsets.UTF_8))) {
                wrong.incrementAndGet();
                try { Thread.sleep(400); } catch (InterruptedException e) { return; }
                reply(out, 403, "text/plain", new byte[0]); return;
            }
            if (target.equals("/check")) { reply(out, 200, "text/plain", "ok".getBytes(StandardCharsets.UTF_8)); return; }
            if (post) {
                // The extra header can't be sent by another web site without this server's leave, which it never gives.
                int n; try { n = Integer.parseInt(head.getOrDefault("content-length", "0")); } catch (NumberFormatException e) { n = -1; }
                if (n < 0 || n > (target.equals("/save") ? 1000000 : 2000) || !head.containsKey("x-variometer")) { reply(out, 400, "text/plain", new byte[0]); return; }
                byte[] b = new byte[n]; for (int i = 0; i < n; ) { int k = in.read(b, i, n - i); if (k < 0) return; i += k; }
                if (target.equals("/save")) { ask(out, "\"op\":\"save\",\"body\":\"" + Base64.getEncoder().encodeToString(b) + "\"", "application/json"); return; }
                host.command(new String(b, StandardCharsets.UTF_8)); reply(out, 200, "text/plain", new byte[0]); return;
            }
            if (target.equals("/read")) {
                StringBuilder f = new StringBuilder("\"from\":0");
                for (String p : query.split("&")) {
                    if (p.matches("(op|kind)=[a-z]{1,10}")) f.append(",\"").append(p.replace("=", "\":\"")).append('"');
                    else if (p.matches("(id|from)=(0|[1-9]\\d{0,14})")) f.append(",\"").append(p.replace("=", "\":"));
                }
                ask(out, f.toString(), "application/octet-stream"); return;
            }
            stream(s, out, audio); return;
        }
        String path = target.equals("/") ? "viewer.html" : target.substring(1);
        if (get && path.matches("(?:viewer|index)\\.html|styles\\.css|js/[a-z0-9-]+\\.js|fonts/[A-Za-z0-9-]+\\.woff|icons/[a-z0-9-]+\\.png")) {
            try (InputStream a = host.asset(path)) {
                ByteArrayOutputStream b = new ByteArrayOutputStream(); byte[] buf = new byte[8192];
                for (int n; (n = a.read(buf)) > 0; ) b.write(buf, 0, n);
                reply(out, 200, path.endsWith(".html") ? "text/html; charset=utf-8" : path.endsWith(".css") ? "text/css; charset=utf-8" : path.endsWith(".js") ? "text/javascript; charset=utf-8" : path.endsWith(".png") ? "image/png" : "font/woff", b.toByteArray());
                return;
            } catch (IOException e) { /* no such file */ }
        }
        reply(out, 404, "text/plain", new byte[0]);
    }
    private static void reply(OutputStream out, int status, String type, byte[] body) throws IOException {
        out.write(("HTTP/1.1 " + status + (status == 200 ? " OK" : " Refused") + "\r\nContent-Type: " + type + "\r\nContent-Length: " + body.length
            + "\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nX-Frame-Options: DENY\r\nReferrer-Policy: no-referrer"
            + "\r\nContent-Security-Policy: default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' blob:; frame-ancestors 'none'\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.UTF_8));
        out.write(body); out.flush();
    }
    private void stream(Socket s, OutputStream out, boolean audio) throws IOException {
        out.write("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-store\r\nConnection: close\r\n\r\nretry: 1500\n\n".getBytes(StandardCharsets.UTF_8)); out.flush();
        Viewer v = new Viewer(s, audio);
        viewers.add(v); count();
        if (!audio) host.command("{\"do\":\"hello\"}");
        try {
            while (on) {
                byte[] b = v.queue.poll(5, TimeUnit.SECONDS);
                out.write(b != null ? b : ": still here\n\n".getBytes(StandardCharsets.UTF_8)); out.flush();
            }
        } catch (InterruptedException e) { /* switched off */ }
        finally { viewers.remove(v); count(); }
    }
    private void count() { int n = 0; for (Viewer v : viewers) if (!v.audio) n++; host.viewers(n); }
}
