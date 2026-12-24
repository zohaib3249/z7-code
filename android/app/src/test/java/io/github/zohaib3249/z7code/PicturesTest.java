package io.github.zohaib3249.z7code;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

import android.app.Activity;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.os.Looper;
import android.view.View;
import android.widget.Button;
import android.widget.TextView;
import java.io.File;
import java.io.FileOutputStream;
import java.time.Duration;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.android.controller.ActivityController;
import org.robolectric.Shadows;
import org.robolectric.annotation.Config;
import org.robolectric.annotation.GraphicsMode;

/** Every screen of the app, drawn by day and by night into app/build/pictures: GitHub keeps them with the run. */
@RunWith(RobolectricTestRunner.class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = 34, qualifiers = "w390dp-h844dp-xhdpi")
public class PicturesTest {
    private static final String HOST = "z7-code.example.ts.net";

    private Activity open(int layout, int theme) {
        ActivityController<Activity> made = Robolectric.buildActivity(Activity.class);
        Activity a = made.get();
        a.setTheme(theme);
        made.create();
        a.setContentView(layout);
        // Really on the screen: only then what waits runs, and what turns is drawn.
        made.start().resume().visible();
        return a;
    }

    private void draw(Activity a, String name) throws Exception {
        View root = a.findViewById(android.R.id.content);
        float dp = a.getResources().getDisplayMetrics().density;
        int width = Math.round(a.getResources().getConfiguration().screenWidthDp * dp);
        int height = Math.round(a.getResources().getConfiguration().screenHeightDp * dp);
        for (int i = 0; i < 2; i++) {
            root.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(height, View.MeasureSpec.EXACTLY));
            root.layout(0, 0, width, height);
            Shadows.shadowOf(Looper.getMainLooper()).idle();
        }
        Bitmap picture = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888);
        root.draw(new Canvas(picture));
        File folder = new File("build/pictures");
        assertTrue(folder.isDirectory() || folder.mkdirs());
        try (FileOutputStream out = new FileOutputStream(new File(folder, name + ".png"))) {
            assertTrue(picture.compress(Bitmap.CompressFormat.PNG, 100, out));
        }
    }

    private void all(String when) throws Exception {
        for (Words.Screen s : Words.Screen.values()) {
            Activity a = open(R.layout.main, R.style.Z7);
            boolean known = s.ordinal() >= Words.Screen.REACHING.ordinal();
            new Words(a.findViewById(R.id.root)).say(s, known ? HOST : null, false, () -> {});
            draw(a, when + "-" + s.name().toLowerCase());
        }
    }

    @Test
    public void byDay() throws Exception {
        all("day");
    }

    @Test
    public void byNight() throws Exception {
        RuntimeEnvironment.setQualifiers("+night");
        all("night");
    }

    @Test
    public void onASmallPhoneWithLargeLetters() throws Exception {
        RuntimeEnvironment.setQualifiers("w320dp-h568dp-xhdpi");
        RuntimeEnvironment.setFontScale(1.3f);
        all("small");
    }

    @Test
    public void scanner() throws Exception {
        Activity a = open(R.layout.scan, R.style.Z7_Scan);
        ((TextView) a.findViewById(R.id.zxing_status_view)).setText(R.string.scan_prompt);
        assertNotNull(a.findViewById(R.id.zxing_viewfinder_view));
        draw(a, "scan");
    }

    @Test
    public void whatTakesLongSaysSoAndCanBeTriedAgain() throws Exception {
        Activity a = open(R.layout.main, R.style.Z7);
        Words words = new Words(a.findViewById(R.id.root));
        int[] tried = {0};
        words.say(Words.Screen.REACHING, HOST, false, () -> tried[0]++);
        Button main = a.findViewById(R.id.main);
        assertEquals(View.INVISIBLE, main.getVisibility());
        Shadows.shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(13));
        assertEquals(View.VISIBLE, main.getVisibility());
        main.performClick();
        assertEquals(1, tried[0]);
        draw(a, "day-slow");
        words.anew();
        words.say(Words.Screen.REACHING, HOST, false, () -> {});
        assertEquals(View.INVISIBLE, main.getVisibility());
        words.hide();
        Shadows.shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(1));
        assertFalse(words.isShown());
    }
}
