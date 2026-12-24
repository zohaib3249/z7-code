package io.github.zohaib3249.z7code;

import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** What may be opened, and where. Without anything of Android, so it can be tested anywhere. */
final class Rules {
    /** As the computer makes them, backend/src/link: a name in a private network of Tailscale, and 10 letters. */
    private static final String HOST = "([a-z0-9](?:[a-z0-9-]{0,62})\\.[a-z0-9-]{1,63}\\.ts\\.net)";
    private static final Pattern LINK = Pattern.compile("(?:https://" + HOST + "/#|z7-code://connect/" + HOST + "/)([A-Z0-9]{10})");
    private static final Pattern SIGN_IN = Pattern.compile("https://login\\.tailscale\\.com/[\\w\\-./?=&%]*");
    /** Whatever stands between "https://" and the path, also a name or a port. */
    private static final Pattern PLACE = Pattern.compile("https://([^/?#\\\\\\s]+)(?=[/?#]|$)", Pattern.CASE_INSENSITIVE);
    /** On pages of the computer: opens the scanner. */
    private static final String SCAN = "z7-code://scan";

    enum Where { HERE, SCANNER, OUTSIDE, NOWHERE }

    /** A computer and the end of the link that goes with the code. */
    static final class Link {
        final String host;
        final String end;

        Link(String host, String end) {
            this.host = host;
            this.end = end;
        }

        String page() {
            return "https://" + host + "/#" + end;
        }
    }

    private Rules() {}

    /** Null = not a link from Z7 Code. */
    static Link link(String text) {
        Matcher m = LINK.matcher(text == null ? "" : text.trim());
        return m.matches() ? new Link(m.group(1) != null ? m.group(1) : m.group(2), m.group(3)) : null;
    }

    static Where where(String address, String host) {
        if (SCAN.equals(address)) return Where.SCANNER;
        if (isOf(address, host)) return Where.HERE;
        String scheme = address == null || address.indexOf(':') < 0 ? "" : address.substring(0, address.indexOf(':')).toLowerCase(Locale.ROOT);
        return scheme.equals("https") || scheme.equals("http") || scheme.equals("mailto") ? Where.OUTSIDE : Where.NOWHERE;
    }

    /** Only the one computer, only HTTPS, only its usual port. */
    static boolean isOf(String address, String host) {
        if (address == null || host == null) return false;
        Matcher m = PLACE.matcher(address);
        return m.lookingAt() && (m.group(1).equalsIgnoreCase(host) || m.group(1).equalsIgnoreCase(host + ":443"));
    }

    static boolean isSignIn(String address) {
        return address != null && SIGN_IN.matcher(address).matches();
    }

    /** The name of this phone in the private network: "z7-code-pixel-8". */
    static String nameOf(String model) {
        String plain = (model == null ? "" : model).toLowerCase(Locale.ROOT).replaceAll("[^a-z0-9]+", "-").replaceAll("^-|-$", "");
        if (plain.length() > 40) plain = plain.substring(0, 40).replaceAll("-$", "");
        return plain.isEmpty() ? "z7-code-phone" : "z7-code-" + plain;
    }
}
