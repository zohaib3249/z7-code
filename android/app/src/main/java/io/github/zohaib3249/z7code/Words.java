package io.github.zohaib3249.z7code;

import android.view.View;
import android.widget.Button;
import android.widget.ImageView;
import android.widget.TextView;

/** The screens until the page is there. All look the same: what is going on, and how far it is in three steps. */
final class Words {
    private enum At { DONE, BUSY, NOW, BAD, LATER }

    enum Screen {
        STARTING(R.drawable.ic_shield, R.string.starting_title, R.string.starting_text, 0, At.BUSY, At.LATER, At.LATER),
        SIGN_IN(R.drawable.ic_shield, R.string.sign_in_title, R.string.sign_in_text, R.string.sign_in_button, At.NOW, At.LATER, At.LATER),
        APPROVE(R.drawable.ic_shield, R.string.approve_title, R.string.approve_text, R.string.approve_button, At.NOW, At.LATER, At.LATER),
        SCAN(R.drawable.ic_qr, R.string.scan_title, R.string.scan_text, R.string.scan_button, At.DONE, At.NOW, At.LATER),
        REACHING(R.drawable.ic_computer, R.string.reaching_title, R.string.starting_text, 0, At.DONE, At.BUSY, At.LATER),
        OPENING(R.drawable.ic_computer, R.string.opening_title, R.string.opening_text, 0, At.DONE, At.DONE, At.BUSY),
        NETWORK(R.drawable.ic_silent, R.string.network_title, R.string.network_text, R.string.again, At.BAD, At.LATER, At.LATER),
        SILENT(R.drawable.ic_silent, R.string.silent_title, R.string.silent_text, R.string.again, At.DONE, At.BAD, At.LATER),
        UNSAFE(R.drawable.ic_warning, R.string.unsafe_title, R.string.unsafe_text, R.string.again, At.DONE, At.BAD, At.LATER),
        OLD(R.drawable.ic_update, R.string.old_title, R.string.old_text, R.string.again, At.LATER, At.LATER, At.BAD);

        private final int picture;
        private final int title;
        private final int text;
        private final int button;
        private final At network;
        private final At computer;
        private final At open;

        Screen(int picture, int title, int text, int button, At network, At computer, At open) {
            this.picture = picture;
            this.title = title;
            this.text = text;
            this.button = button;
            this.network = network;
            this.computer = computer;
            this.open = open;
        }

        /** It goes on by itself. */
        boolean isBusy() {
            return button == 0;
        }
    }

    /** Longer than this and the user is told what to look at. */
    private static final long SLOW_MS = 12_000;

    private final View all;
    private final Runnable slow = this::slow;
    private Screen now;
    private Runnable again;

    Words(View root) {
        all = root.findViewById(R.id.words);
        // On a tablet or in landscape the lines stay short.
        float dp = all.getResources().getDisplayMetrics().density;
        all.addOnLayoutChangeListener((v, l, t, r, b, ol, ot, or, ob) -> {
            int side = Math.max((int) (24 * dp), (int) ((r - l - 440 * dp) / 2));
            for (int id : new int[] {R.id.middle, R.id.bottom}) {
                View part = all.findViewById(id);
                if (part.getPaddingLeft() != side) all.post(() -> part.setPadding(side, part.getPaddingTop(), side, part.getPaddingBottom()));
            }
        });
    }

    /** Tried again: what is said next begins from the start, also when it is the same. */
    void anew() {
        now = null;
    }

    boolean isShown() {
        return all.getVisibility() == View.VISIBLE;
    }

    /** `host` = the computer, null = none yet. `app` = the Tailscale app brings this phone into the network. `work` = of the button; for one that goes on by itself, to try it again. */
    void say(Screen screen, String host, boolean app, Runnable work) {
        again = work;
        if (now != screen) {
            now = screen;
            all.removeCallbacks(slow);
            if (screen.isBusy()) all.postDelayed(slow, SLOW_MS);
            boolean bad = screen.network == At.BAD || screen.computer == At.BAD || screen.open == At.BAD;
            ImageView picture = all.findViewById(R.id.picture);
            picture.setImageResource(screen.picture);
            picture.setBackgroundResource(bad ? R.drawable.tile_ask : R.drawable.tile_calm);
            text(R.id.title, screen.title);
            text(R.id.text, screen == Screen.SILENT && !app ? R.string.silent_text_account : screen.text);
            button(screen.button);
        }
        step(R.id.step_network, R.string.step_network, screen.network, all.getContext().getText(network(screen, app)));
        step(R.id.step_computer, R.string.step_computer, screen.computer, host != null ? host : all.getContext().getText(R.string.step_computer_none));
        step(R.id.step_open, R.string.step_open, screen.open, all.getContext().getText(screen == Screen.OLD ? R.string.step_open_old : R.string.step_open_about));
        all.animate().cancel();
        all.setAlpha(1);
        all.setVisibility(View.VISIBLE);
    }

    /** The page is there. */
    void hide() {
        if (!isShown()) return;
        now = null;
        all.removeCallbacks(slow);
        all.animate().alpha(0).setDuration(160).withEndAction(() -> all.setVisibility(View.GONE));
    }

    private void slow() {
        text(R.id.text, now == Screen.STARTING ? R.string.slow_network : R.string.slow_computer);
        button(R.string.again);
    }

    private static int network(Screen screen, boolean app) {
        switch (screen.network) {
            case DONE:
                return app ? R.string.step_network_app : R.string.step_network_done;
            case BUSY:
                return R.string.starting_title;
            case NOW:
                return screen == Screen.SIGN_IN ? R.string.step_network_sign_in : R.string.step_network_approve;
            case BAD:
                return R.string.step_network_bad;
            default:
                return R.string.step_network_later;
        }
    }

    private void step(int id, int name, At at, CharSequence about) {
        View row = all.findViewById(id);
        ((TextView) row.findViewById(R.id.step_name)).setText(name);
        ((TextView) row.findViewById(R.id.step_about)).setText(about);
        row.findViewById(R.id.step_busy).setVisibility(at == At.BUSY ? View.VISIBLE : View.GONE);
        ImageView mark = row.findViewById(R.id.step_mark);
        mark.setVisibility(at == At.BUSY ? View.GONE : View.VISIBLE);
        mark.setImageResource(at == At.DONE ? R.drawable.ic_step_done : at == At.BAD ? R.drawable.ic_step_bad : at == At.NOW ? R.drawable.ic_step_now : R.drawable.ic_step_later);
        row.setAlpha(at == At.LATER ? 0.62f : 1);
        int state = at == At.DONE ? R.string.is_done : at == At.BUSY ? R.string.is_busy : at == At.NOW ? R.string.is_now : at == At.BAD ? R.string.is_bad : R.string.is_later;
        row.setContentDescription(all.getContext().getString(R.string.step_read, all.getContext().getText(name), all.getContext().getText(state), about));
    }

    private void button(int name) {
        Button main = all.findViewById(R.id.main);
        main.setVisibility(name == 0 ? View.INVISIBLE : View.VISIBLE);
        if (name != 0) main.setText(name);
        main.setOnClickListener((v) -> again.run());
    }

    private void text(int id, int words) {
        ((TextView) all.findViewById(id)).setText(words);
    }
}
