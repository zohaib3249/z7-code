#!/bin/bash
# Gets the newest Z7 Code for the Mac and puts it into Applications. Also for an update: the chats stay.
#   gh api -H "Accept: application/vnd.github.raw" repos/zohaib3249/z7-code/contents/desktop/install-mac.sh | bash
# The app is signed by nobody. A browser marks what it downloads, and then macOS refuses to open the app; `gh` sets no such mark.
set -euo pipefail

to="${Z7_INSTALL_TO:-/Applications}"
app="$to/Z7 Code.app"
stop() { echo "$1" >&2; exit 1; }

[ "$(uname -sm)" = "Darwin arm64" ] || stop "Z7 Code needs a Mac with Apple silicon."
command -v gh >/dev/null || stop "GitHub's program gh is missing. Get it from https://cli.github.com, then run this again."
gh auth status --hostname github.com >/dev/null 2>&1 || stop "You are not signed in to GitHub here. Run: gh auth login"
is_open() { case "$(ps -axo comm=)" in *"$app/Contents/"*) return 0 ;; *) return 1 ;; esac; }
if is_open; then stop "Z7 Code is open. Quit it (Cmd+Q), then run this again."; fi

work="$(mktemp -d "$to/.z7-code.XXXXXX")" || stop "Nothing can be put into $to. Ask an administrator of this Mac."
mounted=""
trap 'if [ -n "$mounted" ]; then /usr/bin/hdiutil detach "$mounted" -quiet 2>/dev/null || true; fi; rm -rf "$work"' EXIT
echo "Getting Z7 Code, about 260 MB…"
gh release download --repo zohaib3249/z7-code --pattern z7-code-mac.dmg --output "$work/app.dmg" ||
  stop "Z7 Code could not be downloaded. Look at your internet connection and at which GitHub account is signed in (gh auth status), then run this again."
echo "Opening the disk image…"
mounted="$work/mount"
mkdir -p "$mounted"
/usr/bin/hdiutil attach "$work/app.dmg" -nobrowse -readonly -mountpoint "$mounted" >/dev/null || stop "The image could not be opened. Either the disk is full (it needs 1.5 GB) or the download broke off. Look at that, then run this again."
/bin/cp -R "$mounted/Z7 Code.app" "$work/" || stop "The app could not be copied out of the image. Run this again."
/usr/bin/hdiutil detach "$mounted" -quiet >/dev/null 2>&1; mounted=""
/usr/bin/codesign --verify --deep --strict "$work/Z7 Code.app" 2>/dev/null || stop "The download is damaged, so nothing was changed. Run this again."
if is_open; then stop "Z7 Code was opened meanwhile. Quit it (Cmd+Q), then run this again."; fi

if [ -e "$app" ]; then mv "$app" "$work/before.app"; fi
if ! mv "$work/Z7 Code.app" "$app"; then
  if [ -e "$work/before.app" ]; then mv "$work/before.app" "$app"; fi
  stop "It could not be put into $to. The one from before is still there."
fi
echo "Z7 Code is in $to."
[ "$to" != /Applications ] || open "$app"
