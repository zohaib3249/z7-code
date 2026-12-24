# The Android app

A small shell around the page of the computer. What it does and what keeps it safe is in `docs/design.md`, "The Android app".

| File | What |
|---|---|
| `MainActivity.java` | the page, and the few screens until it is there |
| `Words.java` | how these screens look; `PicturesTest.java` draws each one, and GitHub keeps the pictures with the run |
| `ScanActivity.java`, `ScanFrame.java` | the camera for the QR code |
| `Helper.java` | starts the part for the private network, `remote/phone` |
| `Rules.java` | which addresses are opened, and where; tested in `RulesTest.java` |

GitHub builds it (`.github/workflows/android.yml`):

- **Push to main, or by hand:** "Z7 Code (test)", kept with the run for a week. It can stand beside the real one. Its key is new each
  time, so remove the last one before you install the next.
- **Tag `v*`** (the version in `desktop/package.json`): the signed `z7-code.apk`, in the release.

Here, with Go, JDK 17, Gradle 8.9 and the Android SDK: `node remote/build.ts --phone`, then `gradle assembleDebug` in this folder.
Only for phones with a 64-bit ARM processor and Android 10 or newer.

## The key, once

Phones only take an update that is signed with the same key. Lost, everybody has to remove the app and install it anew, so keep the
file and its password in a safe place, never in the repo. In a folder outside of the repo:

```
keytool -genkeypair -keystore z7-code.p12 -storetype PKCS12 -alias z7-code -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=Z7 Code"
base64 -i z7-code.p12 | gh secret set ANDROID_KEYSTORE --repo zohaib3249/z7-code
gh secret set ANDROID_KEYSTORE_PASSWORD --repo zohaib3249/z7-code
```

`keytool` comes with every JDK. The first and the last command ask for the password; it is the same one.
