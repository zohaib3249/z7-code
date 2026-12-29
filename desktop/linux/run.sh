#!/bin/sh
# Without the folders of Windows, where everything is slow and an agent could put a program of its own. Those of the system come first.
path=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
old_ifs=$IFS
IFS=:
for folder in $PATH; do
  case "$folder" in
    /mnt/* | "") ;;
    *) case ":$path:" in *":$folder:"*) ;; *) path=$path:$folder ;; esac ;;
  esac
done
IFS=$old_ifs
export PATH="$path"
export Z7_DESKTOP=lines Z7_VERSION="$(cat "$Z7_HERE/version")" Z7_PAGE="$Z7_HERE/z7/frontend/dist"
here=$Z7_HERE
unset Z7_HERE WSL_INTEROP
cd "$here/z7/backend" || exit 1
exec "$here/node" src/index.ts
