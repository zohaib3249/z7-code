package io.github.zohaib3249.z7code;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.net.ConnectivityManager;
import android.net.LinkProperties;
import android.net.Network;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.SslErrorHandler;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebStorage;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.TextView;
import android.widget.Toast;
import androidx.webkit.ProxyConfig;
import androidx.webkit.ProxyController;
import androidx.webkit.WebViewFeature;
import com.journeyapps.barcodescanner.CaptureActivity;
import java.io.ByteArrayInputStream;
import java.util.ArrayList;
import java.util.List;

/**
 * The page of the user's computer, and the few screens until it is there: sign in, scan, no answer. What the page may
 * do is decided on the computer (backend/src/link). See "The Android app" in docs/design.md.
 */
public final class MainActivity extends Activity {
    private static final int SCAN = 1;
    private static final int FILES = 2;
    private static final String TAILSCALE = "com.tailscale.ipn";
    private static final String DEVICES = "https://login.tailscale.com/admin/machines";

    private SharedPreferences kept;
    private Helper helper;
    private ConnectivityManager networks;
    private WebView web;
    private View words;
    /** The computer this phone is connected to; also read by the page's own threads. */
    private volatile String host;
    /** The page to open next, when not the first one of the computer. */
    private String next;
    /** What was opened and has not come yet; tried again with it, as the end of a link would be lost. */
    private String loading;
    /** The port all pages of this app go through, and the one that was asked for last; 0 = none. */
    private static int through;
    private static int wanted;
    private boolean opened;
    private Failure failure;
    private ValueCallback<Uri[]> files;

    private enum Failure { SILENT, UNSAFE, OLD }

    private final ConnectivityManager.NetworkCallback network = new ConnectivityManager.NetworkCallback() {
        @Override
        public void onAvailable(Network n) {
            moved();
        }

        @Override
        public void onLinkPropertiesChanged(Network n, LinkProperties about) {
            helper.moved();
        }
    };

    @Override
    protected void onCreate(Bundle before) {
        super.onCreate(before);
        kept = getSharedPreferences("z7", MODE_PRIVATE);
        host = kept.getString("host", null);
        helper = Helper.of(this);
        networks = getSystemService(ConnectivityManager.class);
        setContentView(R.layout.main);
        words = findViewById(R.id.words);
        findViewById(R.id.more).setOnClickListener((v) -> more());
        makePage();
        String at = before == null ? null : before.getString("at");
        if (Rules.isOf(at, host)) next = at;
        helper.listen(this::show);
        if (inside()) helper.start(host);
        if (before == null) fromOutside(getIntent());
        show();
        networks.registerDefaultNetworkCallback(network, new Handler(Looper.getMainLooper()));
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        fromOutside(intent);
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
        if (helper.is == Helper.Is.PROBLEM || failure == Failure.SILENT) again();
    }

    @Override
    protected void onPause() {
        super.onPause();
        web.onPause();
        // Else a new sign-in could be lost when Android ends the app.
        CookieManager.getInstance().flush();
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        if (opened) out.putString("at", web.getUrl());
    }

    @Override
    protected void onDestroy() {
        networks.unregisterNetworkCallback(network);
        helper.listen(() -> {});
        ((ViewGroup) web.getParent()).removeView(web);
        web.destroy();
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        if (words.getVisibility() != View.VISIBLE && web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }

    // Which screen

    /** This phone is in the private network by itself. Else the Tailscale app does it. */
    private boolean inside() {
        return !kept.getBoolean("tailscale-app", false);
    }

    private void show() {
        if (isDestroyed()) return;
        if (failure == Failure.OLD) {
            say(R.string.old_title, R.string.old_text, R.string.again, this::again);
            return;
        }
        if (inside()) {
            switch (helper.is) {
                case SIGN_IN:
                    say(R.string.sign_in_title, R.string.sign_in_text, R.string.sign_in_button, () -> outside(helper.url));
                    return;
                case APPROVE:
                    say(R.string.approve_title, R.string.approve_text, R.string.approve_button, () -> outside(DEVICES));
                    return;
                case READY:
                    break;
                case PROBLEM:
                    // The page says itself that it lost the computer, and goes on when it is back.
                    if (!opened) say(R.string.network_title, R.string.network_text, R.string.again, this::again);
                    return;
                default:
                    if (!opened) say(R.string.starting_title, R.string.starting_text, 0, null);
                    return;
            }
        }
        if (host == null) {
            say(R.string.scan_title, R.string.scan_text, R.string.scan_button, this::scan);
        } else if (failure == Failure.UNSAFE) {
            say(R.string.unsafe_title, R.string.unsafe_text, R.string.again, this::again);
        } else if (failure == Failure.SILENT) {
            say(R.string.silent_title, inside() ? R.string.silent_text_account : R.string.silent_text, R.string.again, this::again);
        } else {
            open();
        }
    }

    private void say(int title, int text, int button, Runnable work) {
        ((TextView) findViewById(R.id.title)).setText(title);
        ((TextView) findViewById(R.id.text)).setText(text);
        Button main = findViewById(R.id.main);
        main.setVisibility(work == null ? View.GONE : View.VISIBLE);
        if (work != null) {
            main.setText(button);
            main.setOnClickListener((v) -> work.run());
        }
        words.setVisibility(View.VISIBLE);
        web.setVisibility(View.INVISIBLE);
    }

    private void more() {
        List<Integer> names = new ArrayList<>();
        List<Runnable> work = new ArrayList<>();
        if (!inside() || helper.is == Helper.Is.READY) {
            names.add(R.string.more_scan);
            work.add(this::scan);
        }
        if (inside()) {
            names.add(R.string.more_account);
            work.add(() -> {
                fresh();
                helper.leave(true);
                show();
            });
        }
        names.add(inside() ? R.string.more_app : R.string.more_inside);
        work.add(inside() ? this::useApp : this::useInside);
        CharSequence[] texts = new CharSequence[names.size()];
        for (int i = 0; i < texts.length; i++) texts[i] = getText(names.get(i));
        new AlertDialog.Builder(this).setTitle(R.string.more).setItems(texts, (d, i) -> work.get(i).run()).setNegativeButton(R.string.cancel, null).show();
    }

    private void useApp() {
        Intent app = getPackageManager().getLaunchIntentForPackage(TAILSCALE);
        new AlertDialog.Builder(this)
            .setTitle(R.string.app_title)
            .setMessage(R.string.app_text)
            .setNegativeButton(R.string.cancel, null)
            .setPositiveButton(app == null ? R.string.app_get : R.string.app_open, (d, i) -> {
                kept.edit().putBoolean("tailscale-app", true).apply();
                helper.leave(false);
                fresh();
                if (app == null) outside("https://tailscale.com/download/android");
                else startActivity(app);
                show();
            })
            .show();
    }

    private void useInside() {
        kept.edit().putBoolean("tailscale-app", false).apply();
        fresh();
        helper.start(host);
        show();
    }

    /** The page is loaded anew the next time. */
    private void fresh() {
        failure = null;
        opened = false;
    }

    private void again() {
        fresh();
        if (inside()) helper.start(host);
        show();
    }

    private void moved() {
        helper.moved();
        if (helper.is == Helper.Is.PROBLEM || failure == Failure.SILENT) again();
    }

    // Connecting

    private void scan() {
        startActivityForResult(
            new Intent(this, CaptureActivity.class)
                .setAction("com.google.zxing.client.android.SCAN")
                .putExtra("SCAN_FORMATS", "QR_CODE")
                .putExtra("SCAN_ORIENTATION_LOCKED", false)
                .putExtra("BEEP_ENABLED", false)
                .putExtra("PROMPT_MESSAGE", getString(R.string.scan_prompt)),
            SCAN);
    }

    /** A link from another app. Any website could send one, so the user is asked before another computer is opened. */
    private void fromOutside(Intent intent) {
        if (intent == null || !Intent.ACTION_VIEW.equals(intent.getAction()) || (intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return;
        String text = intent.getDataString();
        Rules.Link link = Rules.link(text);
        if (link == null) {
            // Another page in the private network, which came here because of its name.
            if (Rules.where(text, null) == Rules.Where.OUTSIDE) inBrowser(text);
        } else if (link.host.equals(host)) {
            connect(link);
        } else {
            new AlertDialog.Builder(this)
                .setTitle(R.string.ask_title)
                .setMessage(getString(R.string.ask_text, link.host))
                .setNegativeButton(R.string.cancel, null)
                .setPositiveButton(R.string.ask_yes, (d, i) -> connect(link))
                .show();
        }
    }

    private void connect(Rules.Link link) {
        if (!link.host.equals(host)) {
            // Nothing of the computer before goes along.
            CookieManager.getInstance().removeAllCookies(null);
            WebStorage.getInstance().deleteAllData();
            host = link.host;
            kept.edit().putString("host", host).apply();
        }
        next = link.page();
        loading = null;
        fresh();
        if (inside()) helper.start(host);
        show();
    }

    private void open() {
        if (inside() && !WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE)) {
            failure = Failure.OLD;
            show();
            return;
        }
        int port = inside() ? helper.port : 0;
        if (port == through) {
            load();
        } else if (port != wanted) {
            wanted = port;
            Runnable set = () -> {
                if (wanted != port) return;
                through = port;
                show();
            };
            // No way around it: without the private network nothing is loaded.
            if (port == 0) ProxyController.getInstance().clearProxyOverride(getMainExecutor(), set);
            else ProxyController.getInstance().setProxyOverride(new ProxyConfig.Builder().addProxyRule("http://127.0.0.1:" + port).build(), getMainExecutor(), set);
        }
    }

    private void load() {
        web.setVisibility(View.VISIBLE);
        words.setVisibility(View.GONE);
        if (opened) return;
        opened = true;
        loading = next != null ? next : "https://" + host + "/";
        next = null;
        web.loadUrl(loading);
    }

    private void failed(Failure how) {
        // Said twice for one page: first why, then that it did not load.
        if (failure != Failure.UNSAFE) failure = how;
        opened = false;
        if (loading != null) next = loading;
        show();
    }

    // The page

    @SuppressLint("SetJavaScriptEnabled")
    private void makePage() {
        // Also off when a future Android switches it on by itself.
        WebView.setWebContentsDebuggingEnabled((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0);
        web = new WebView(this);
        web.setBackgroundColor(getColor(R.color.page));
        web.setVisibility(View.INVISIBLE);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setGeolocationEnabled(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        // Read by backend/src/link: its name in the list of devices, and the button for the scanner.
        s.setUserAgentString(s.getUserAgentString() + " Z7CodeApp");
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        web.setWebViewClient(new Client());
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> done, FileChooserParams how) {
                if (files != null) files.onReceiveValue(null);
                files = done;
                Intent pick = how.createIntent();
                if (how.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) pick.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                try {
                    startActivityForResult(pick, FILES);
                } catch (ActivityNotFoundException e) {
                    files = null;
                    toast(R.string.no_app);
                    return false;
                }
                return true;
            }
        });
        web.setDownloadListener((url, agent, disposition, type, length) -> toast(R.string.no_saving));
        ((FrameLayout) findViewById(R.id.root)).addView(web, 0, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
    }

    private final class Client extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            String address = request.getUrl().toString();
            switch (Rules.where(address, host)) {
                case HERE:
                    return false;
                case SCANNER:
                    if (request.isForMainFrame()) scan();
                    return true;
                case OUTSIDE:
                    if (request.isForMainFrame()) outside(address);
                    return true;
                default:
                    return true;
            }
        }

        @Override
        public void onPageCommitVisible(WebView view, String address) {
            if (failure == null) loading = null;
        }

        /** Pictures and the like from elsewhere are not loaded either. */
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            String scheme = request.getUrl().getScheme();
            if (Rules.isOf(request.getUrl().toString(), host) || "data".equals(scheme) || "blob".equals(scheme)) return null;
            return new WebResourceResponse("text/plain", "utf-8", 403, "Not allowed", null, new ByteArrayInputStream(new byte[0]));
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (request.isForMainFrame()) failed(Failure.SILENT);
        }

        @Override
        public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse answer) {
            if (request.isForMainFrame()) failed(Failure.SILENT);
        }

        @Override
        public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
            handler.cancel();
            failed(Failure.UNSAFE);
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            // The part that draws the page ended, maybe for want of memory. Else the whole app would go with it.
            recreate();
            return true;
        }
    }

    // To other apps, and back

    private void outside(String address) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(address)).addCategory(Intent.CATEGORY_BROWSABLE));
        } catch (ActivityNotFoundException e) {
            toast(R.string.no_app);
        }
    }

    /** Never back to this app, as it also takes addresses in private networks. */
    private void inBrowser(String address) {
        try {
            startActivity(Intent.makeMainSelectorActivity(Intent.ACTION_MAIN, Intent.CATEGORY_APP_BROWSER).setData(Uri.parse(address)));
        } catch (ActivityNotFoundException e) {
            toast(R.string.no_app);
        }
    }

    @Override
    protected void onActivityResult(int asked, int result, Intent data) {
        super.onActivityResult(asked, result, data);
        if (asked == FILES) {
            if (files != null) files.onReceiveValue(result == RESULT_OK ? picked(data) : null);
            files = null;
        } else if (asked == SCAN && result == RESULT_OK && data != null) {
            Rules.Link link = Rules.link(data.getStringExtra("SCAN_RESULT"));
            if (link != null) connect(link);
            else tell(R.string.scan_wrong);
        } else if (asked == SCAN && checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            tell(R.string.scan_no_camera);
        }
    }

    private static Uri[] picked(Intent data) {
        if (data == null) return null;
        ClipData many = data.getClipData();
        if (many == null) return data.getData() == null ? null : new Uri[] {data.getData()};
        Uri[] all = new Uri[many.getItemCount()];
        for (int i = 0; i < all.length; i++) all[i] = many.getItemAt(i).getUri();
        return all;
    }

    /** For what is too long for a toast. */
    private void tell(int text) {
        new AlertDialog.Builder(this).setMessage(text).setPositiveButton(R.string.ok, null).show();
    }

    private void toast(int text) {
        Toast.makeText(this, text, Toast.LENGTH_LONG).show();
    }
}
