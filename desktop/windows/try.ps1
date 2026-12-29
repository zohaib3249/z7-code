# Tries the installer on a Windows that is thrown away afterwards (.github/workflows/windows.yml). Never on a computer somebody uses.
$ErrorActionPreference = "Stop"
$env:WSL_UTF8 = "1"
New-Item -ItemType Directory -Force seen | Out-Null
$data = Join-Path $env:APPDATA "Z7 Code"

function See($name) {
  Add-Type -AssemblyName System.Windows.Forms, System.Drawing
  $size = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $picture = New-Object System.Drawing.Bitmap $size.Width, $size.Height
  [System.Drawing.Graphics]::FromImage($picture).CopyFromScreen(0, 0, 0, 0, $picture.Size)
  $picture.Save((Join-Path (Get-Location) "seen/$name.png"))
}
function Health { try { (Invoke-WebRequest "http://127.0.0.1:4310/" -TimeoutSec 3).StatusCode -eq 200 } catch { $false } }

wsl --version
wsl --install -d Ubuntu-24.04 --no-launch
if ($LASTEXITCODE -ne 0) { throw "Ubuntu could not be installed: $LASTEXITCODE" }
# What Ubuntu asks for when it is opened for the first time.
wsl -d Ubuntu-24.04 -u root --exec /usr/sbin/useradd -m -s /bin/bash sam
wsl -d Ubuntu-24.04 -u root --exec sh -c 'printf "[user]\ndefault=sam\n[boot]\nsystemd=true\n" > /etc/wsl.conf'
wsl --terminate Ubuntu-24.04
wsl -d Ubuntu-24.04 --exec id
if ((wsl -d Ubuntu-24.04 --exec id -un) -ne "sam") { throw "The user for the try-out was not made" }

$setup = Start-Process ./z7-code-windows.exe -ArgumentList "/S" -Wait -PassThru
if ($setup.ExitCode -ne 0) { throw "The installer ended with $($setup.ExitCode)" }
$exe = Join-Path $env:LOCALAPPDATA "Programs\Z7 Code\Z7 Code.exe"
$app = Start-Process $exe -PassThru
Start-Sleep 5
See "1-first"
$there = $false
for ($i = 0; $i -lt 150 -and -not $there; $i++) { Start-Sleep 3; $there = Health; if ($app.HasExited) { break } }
Start-Sleep 8
See "2-open"
Copy-Item "$data\*.log" seen -ErrorAction SilentlyContinue
if (-not $there) { Get-Content "$data\*.log" -ErrorAction SilentlyContinue; throw "The app did not open" }

# The lock around agents, inside of the real thing.
$probe = @'
set -e
at=$(ls -d ~/.z7-code-app/*)
cd "$at/z7/backend"
cat > /tmp/probe.mjs <<'X'
import { spawnSync } from "node:child_process";
const { locked, lockProblem } = await import(process.argv[2] + "/z7/backend/src/lib/lock.ts");
console.log("problem", lockProblem("It"));
const said = spawnSync(...locked("sh", ["-c", `cat ~/.z7-code/z7.db; ls ~/.z7-code; echo x > ${process.argv[2]}/node; mv ~/.z7-code-app ~/moved; /mnt/c/Windows/System32/cmd.exe /c echo OUTSIDE; echo ended`]), { encoding: "utf8" });
console.log(said.stdout, said.stderr);
if (lockProblem("It") !== null || !/ended/.test(said.stdout) || /OUTSIDE|SQLite format/.test(said.stdout)) process.exit(1);
X
"$at/node" /tmp/probe.mjs "$at"
test -x "$at/node" && test ! -e ~/moved
ls "$at/z7/node_modules/.pnpm" | grep claude-agent-sdk-linux
"$at"/z7/node_modules/.pnpm/*claude-agent-sdk-linux-x64@*/node_modules/@anthropic-ai/claude-agent-sdk-linux-x64/claude --version
"$at/node" -e 'require("node:module").createRequire(process.argv[1] + "/z7/backend/src/index.ts")("node-pty").spawn("/bin/sh", ["-c", "echo a terminal works"], {}).onData((d) => console.log(d))' "$at"
'@
# PowerShell ends what it hands over with a line end of Windows: that one lands behind the "#".
($probe.Replace("`r", "") + "`n#") | wsl -d Ubuntu-24.04 --exec bash -s
if ($LASTEXITCODE -ne 0) { throw "The lock around agents does not hold" }

# Closed like a user does. Nothing may stay behind.
$app.Refresh()
Get-Process "Z7 Code" | Where-Object MainWindowHandle -ne 0 | ForEach-Object { $_.CloseMainWindow() | Out-Null }
for ($i = 0; $i -lt 40 -and (Get-Process "Z7 Code" -ErrorAction SilentlyContinue); $i++) { Start-Sleep 1 }
Copy-Item "$data\*.log" seen -Force
if (Get-Process "Z7 Code" -ErrorAction SilentlyContinue) { See "3-still-there"; throw "The app did not close" }
$left = wsl -d Ubuntu-24.04 --exec ps -eo args= | Select-String "z7-code-app"
if ($left) { $left; throw "The part in Linux still runs" }

# A second start is quick, and the installer goes over an old one.
$setup = Start-Process ./z7-code-windows.exe -ArgumentList "/S" -Wait -PassThru
if ($setup.ExitCode -ne 0) { throw "Installing over it ended with $($setup.ExitCode)" }
$since = Get-Date
Start-Process $exe
while (-not (Health)) { if (((Get-Date) - $since).TotalSeconds -gt 90) { throw "It did not open a second time" }; Start-Sleep 1 }
"Open again after $([int]((Get-Date) - $since).TotalSeconds) seconds"
Start-Sleep 5
See "4-again"
Copy-Item "$data\*.log" seen -Force
