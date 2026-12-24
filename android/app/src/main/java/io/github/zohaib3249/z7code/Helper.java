package io.github.zohaib3249.z7code;

import android.content.Context;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import java.io.BufferedReader;
import java.io.File;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Brings this phone into the user's private network, with a program of ours that runs beside the app (remote/phone).
 * It ends when its input closes, so also when Android ends the app. All of this is called on the main thread.
 */
final class Helper {
    enum Is { OFF, STARTING, SIGN_IN, APPROVE, READY, PROBLEM }

    private static final long[] AGAIN_MS = {2_000, 5_000, 15_000, 60_000};
    private static Helper only;

    private final Context app;
    private final Handler main = new Handler(Looper.getMainLooper());
    private Process process;
    /** It is signing out, and ends then. */
    private Process leaving;
    private int failures;
    private Runnable changed = () -> {};
    private boolean again;
    private String host = "";

    Is is = Is.OFF;
    /** Where to sign in. */
    String url;
    /** Of the proxy on this phone that leads to the computer. */
    int port;

    private Helper(Context app) {
        this.app = app;
    }

    /** One for the app: it outlives a screen that is made anew. */
    static Helper of(Context context) {
        if (only == null) only = new Helper(context.getApplicationContext());
        return only;
    }

    void listen(Runnable changed) {
        this.changed = changed;
    }

    /** Starts it unless it runs, and leads to this computer. */
    void start(String host) {
        this.host = host == null ? "" : host;
        if (leaving != null) {
            again = true;
            return;
        }
        if (process != null) {
            write("host", this.host);
            return;
        }
        File dir = dir();
        is = Is.STARTING;
        url = null;
        port = 0;
        try {
            if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("no folder");
            ProcessBuilder b = new ProcessBuilder(new File(app.getApplicationInfo().nativeLibraryDir, "libz7phone.so").getPath());
            Map<String, String> env = b.environment();
            env.put("HOME", dir.getPath());
            env.put("TMPDIR", app.getCacheDir().getPath());
            env.put("TS_NO_LOGS_NO_SUPPORT", "true");
            Process p = b.directory(dir).redirectError(new File("/dev/null")).start();
            process = p;
            send(new JSONObject().put("dir", dir.getPath()).put("name", Rules.nameOf(Build.MODEL)).put("host", this.host));
            Thread reads = new Thread(() -> read(p), "z7-network");
            reads.setDaemon(true);
            reads.start();
        } catch (IOException | JSONException e) {
            is = Is.PROBLEM;
        }
    }

    /** This phone went from one network to another. */
    void moved() {
        write("do", "moved");
    }

    /** Out of the private network; then a new sign-in if wished. */
    void leave(boolean again) {
        this.again = again;
        Process p = process;
        if (p == null) {
            left();
            return;
        }
        is = Is.STARTING;
        write("do", "leave");
        // Also when it could not say goodbye: without its key it never comes back in.
        main.postDelayed(() -> {
            if (process == p) p.destroyForcibly();
        }, 12_000);
        leaving = p;
    }

    private void left() {
        leaving = null;
        process = null;
        is = Is.OFF;
        remove(dir());
        if (again) start(host);
        changed.run();
    }

    private File dir() {
        return new File(app.getNoBackupFilesDir(), "tailscale");
    }

    private void read(Process p) {
        try (BufferedReader in = new BufferedReader(new InputStreamReader(p.getInputStream(), StandardCharsets.UTF_8))) {
            for (String line; (line = in.readLine()) != null; ) {
                String said = line;
                main.post(() -> heard(p, said));
            }
        } catch (IOException e) {
            // Then it has ended, too.
        }
        main.post(() -> ended(p));
    }

    private void heard(Process p, String line) {
        if (process != p || leaving == p) return;
        try {
            JSONObject said = new JSONObject(line);
            if (said.has("port")) {
                port = said.getInt("port");
                return;
            }
            String address = said.optString("url");
            switch (said.optString("is")) {
                case "sign-in":
                    if (!Rules.isSignIn(address)) return;
                    url = address;
                    is = Is.SIGN_IN;
                    break;
                case "approve":
                    is = Is.APPROVE;
                    break;
                case "ready":
                    is = Is.READY;
                    failures = 0;
                    break;
                case "problem":
                    is = Is.PROBLEM;
                    break;
                default:
                    is = Is.STARTING;
            }
        } catch (JSONException e) {
            return;
        }
        changed.run();
    }

    private void ended(Process p) {
        if (process != p) return;
        if (leaving == p) {
            left();
            return;
        }
        process = null;
        is = Is.PROBLEM;
        changed.run();
        main.postDelayed(() -> {
            if (process != null || is != Is.PROBLEM) return;
            start(host);
            changed.run();
        }, AGAIN_MS[Math.min(failures++, AGAIN_MS.length - 1)]);
    }

    private void write(String name, String value) {
        if (process == null) return;
        try {
            send(new JSONObject().put(name, value));
        } catch (JSONException | IOException e) {
            // It has ended; `ended` says so.
        }
    }

    private void send(JSONObject order) throws IOException {
        OutputStream out = process.getOutputStream();
        out.write((order + "\n").getBytes(StandardCharsets.UTF_8));
        out.flush();
    }

    private static void remove(File f) {
        File[] inside = f.listFiles();
        if (inside != null) for (File one : inside) remove(one);
        f.delete();
    }
}
