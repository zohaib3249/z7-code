package io.github.zohaib3249.z7code;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class RulesTest {
    private static final String HOST = "z7-code.tail1a2b3c.ts.net";

    @Test
    public void readsTheLinkOfTheComputer() {
        for (String text : new String[] {"https://" + HOST + "/#ABCDEFGHJK", " https://" + HOST + "/#ABCDEFGHJK\n", "z7-code://connect/" + HOST + "/ABCDEFGHJK"}) {
            Rules.Link link = Rules.link(text);
            assertEquals(HOST, link.host);
            assertEquals("https://" + HOST + "/#ABCDEFGHJK", link.page());
        }
    }

    @Test
    public void takesNothingElseForALink() {
        for (String text : new String[] {
            null, "", "hello", "https://" + HOST + "/", "https://" + HOST + "/#short", "http://" + HOST + "/#ABCDEFGHJK",
            "https://" + HOST + ":8443/#ABCDEFGHJK", "https://" + HOST + "/x#ABCDEFGHJK", "https://evil.test/#ABCDEFGHJK",
            "https://" + HOST + ".evil.test/#ABCDEFGHJK", "https://me@" + HOST + "/#ABCDEFGHJK", "z7-code://connect/evil.test/ABCDEFGHJK",
            "https://evil.test/z7-code.a.ts.net/#ABCDEFGHJK", "https://github.com/zohaib3249/z7-code/releases/latest/download/z7-code.apk",
        }) assertNull(text, Rules.link(text));
    }

    @Test
    public void onlyTheComputerIsOpenedHere() {
        for (String here : new String[] {"/", "/chat/1", "/?a=[x|y]#z", "/files/a[1].ts", ""}) assertEquals(here, Rules.Where.HERE, Rules.where("https://" + HOST + here, HOST));
        assertEquals(Rules.Where.HERE, Rules.where("https://" + HOST + ":443/", HOST));
        for (String out : new String[] {"http://" + HOST + "/", "https://" + HOST + ":8443/", "https://" + HOST + ".evil.test/", "https://evil.test/#https://" + HOST + "/", "https://" + HOST + "@evil.test/", "https://me@" + HOST + "/", "https://evil.test\\@" + HOST + "/", "https://github.com/acme/web-app", "mailto:me@acme.test"}) {
            assertEquals(out, Rules.Where.OUTSIDE, Rules.where(out, HOST));
        }
        for (String no : new String[] {null, "", "javascript:alert(1)", "file:///data/x", "content://x/y", "intent://x#Intent;end", "z7-code://connect/a", "data:text/html,x"}) {
            assertEquals(no, Rules.Where.NOWHERE, Rules.where(no, HOST));
        }
        assertEquals(Rules.Where.SCANNER, Rules.where("z7-code://scan", HOST));
        assertFalse("no computer yet", Rules.isOf("https://" + HOST + "/", null));
    }

    @Test
    public void signsInOnlyAtTailscale() {
        assertTrue(Rules.isSignIn("https://login.tailscale.com/a/1a2b3c"));
        for (String no : new String[] {null, "", "http://login.tailscale.com/a/1", "https://login.tailscale.com.evil.test/a", "https://evil.test/https://login.tailscale.com/a", "javascript:alert(1)"}) assertFalse(Rules.isSignIn(no));
    }

    @Test
    public void namesThePhone() {
        assertEquals("z7-code-pixel-8-pro", Rules.nameOf("Pixel 8 Pro"));
        assertEquals("z7-code-phone", Rules.nameOf(null));
        assertEquals("z7-code-phone", Rules.nameOf("手机"));
        assertTrue(Rules.nameOf("x".repeat(200)).length() <= 63);
    }
}
