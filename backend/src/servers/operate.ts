import type { ServerDo, ServerThing } from "../../../shared/servers.ts";
import { AppError } from "../lib/errors.ts";
import { quoted } from "./names.ts";

// The lines behind the buttons. They are made here from checked names; nothing the server or the page says gets into them as it is.

const no = (text: string) => new AppError("bad_request", text);
/** pm2 often lives with a Node that only a login finds. */
const PM2 = 'P=$(command -v pm2 || ls "$HOME"/.nvm/versions/node/*/bin/pm2 2>/dev/null | tail -n 1); PATH="$(dirname "$P"):$PATH"; "$P"';
const PATHS = 'PATH="$PATH:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/snap/bin"; export PATH LC_ALL=C';

export function checkThing(t: ServerThing): ServerThing {
  if (t.kind === "process") {
    if (!Number.isInteger(t.pid) || t.pid < 2 || t.pid > 2 ** 31) throw no("This process can't be changed from here.");
    return { kind: "process", pid: t.pid, seconds: typeof t.seconds === "number" && Number.isInteger(t.seconds) && t.seconds >= 0 ? t.seconds : null, name: String(t.name).slice(0, 200) };
  }
  const fine = t.kind === "service" ? /^[A-Za-z0-9][A-Za-z0-9:_.@\\-]{0,250}$/ : t.kind === "container" ? /^[A-Za-z0-9][A-Za-z0-9_.-]{0,250}$/ : t.kind === "pm2" ? /^\d{1,6}$/ : /(?!)/;
  if (typeof t.id !== "string" || !fine.test(t.id)) throw no("This can't be found on the server. Refresh the list and choose it again.");
  return { kind: t.kind, id: t.id };
}

/** What the button does, for the shell there. `needsAdmin` = usually only an administrator may. */
export function actionLine(t: ServerThing, what: ServerDo): { line: string; needsAdmin: boolean } {
  const id = "id" in t ? quoted(t.id) : "";
  const wrong = () => no("This can't be done with it.");
  switch (t.kind) {
    case "service": {
      const verb = { start: "start", stop: "stop", restart: "restart", boot: "enable", noboot: "disable", end: null, kill: null }[what];
      if (!verb) throw wrong();
      const rc = verb === "enable" ? `rc-update add ${id} default` : verb === "disable" ? `rc-update del ${id}` : `rc-service ${id} ${verb}`;
      return { line: `if command -v systemctl >/dev/null; then systemctl ${verb} -- ${id}; else ${rc}; fi`, needsAdmin: true };
    }
    case "container": {
      if (what === "end" || what === "kill") throw wrong();
      const args = what === "boot" ? "update --restart unless-stopped" : what === "noboot" ? "update --restart no" : what;
      return { line: `D=docker; command -v docker >/dev/null || D=podman; $D ${args} ${id}`, needsAdmin: true };
    }
    case "pm2":
      if (what !== "start" && what !== "stop" && what !== "restart") throw wrong();
      return { line: `${PM2} ${what} ${id}`, needsAdmin: false };
    case "process": {
      if (what !== "end" && what !== "kill") throw wrong();
      // Another one may have got this number since the list was read: it would be younger.
      const same = t.seconds === null ? "" : `S=$(ps -o etimes= -p ${t.pid} 2>/dev/null | tr -d ' '); [ -z "$S" ] && { echo gone >&2; exit 7; }; [ "$S" -lt ${t.seconds} ] && { echo gone >&2; exit 7; }; `;
      return { line: `${same}kill -${what === "kill" ? "KILL" : "TERM"} ${t.pid}`, needsAdmin: true };
    }
  }
}
/** As the administrator. The password comes as the first line of the standard input, so it is on no command line. */
export const asAdmin = (line: string, withPassword: boolean): string => {
  const inner = `sh -c ${quoted(`${PATHS}; ${line}`)}`;
  // `-k`: sudo asks in any case, so the password is never left over for what runs.
  return withPassword ? `IFS= read -r P; printf '%s\\n' "$P" | sudo -k -S -p '' ${inner}` : `sudo -n ${inner}`;
};
export const asSelf = (line: string): string => `${PATHS}; ${line}`;

/** What is said about a container: without its variables, passwords stand there. */
export const CONTAINER_ABOUT = `Name:     {{.Name}}
Image:    {{.Config.Image}}
State:    {{.State.Status}} (exit {{.State.ExitCode}})
Started:  {{.State.StartedAt}}
Restarts: {{.HostConfig.RestartPolicy.Name}}
Command:  {{.Path}} {{join .Args " "}}
Folders:  {{range .Mounts}}{{.Source}} → {{.Destination}}  {{end}}
Networks: {{range $k, $v := .NetworkSettings.Networks}}{{$k}}  {{end}}`;

export function aboutLine(t: ServerThing): string {
  const id = "id" in t ? quoted(t.id) : "";
  switch (t.kind) {
    case "service":
      return `if command -v systemctl >/dev/null; then systemctl status --no-pager --full --lines=30 -- ${id}; echo; systemctl show --no-pager --property=FragmentPath,ExecStart,User,WorkingDirectory,Restart,NRestarts,ActiveEnterTimestamp -- ${id}; else rc-service ${id} status; fi 2>&1; true`;
    case "container":
      // Without its variables: passwords stand there.
      return `D=docker; command -v docker >/dev/null || D=podman; $D ps >/dev/null 2>&1 || D="sudo -n $D"; $D inspect --format '${CONTAINER_ABOUT}' ${id} 2>&1; echo; echo 'Last lines it wrote:'; $D logs --tail 30 ${id} 2>&1; true`;
    case "pm2":
      return `${PM2} describe ${id} --no-color 2>&1 | grep -v 'divergent\\|env:' ; true`;
    case "process":
      return `ps -ww -o pid,ppid,user,lstart,pcpu,rss,stat,args -p ${t.pid}; echo; printf 'Folder:  '; readlink /proc/${t.pid}/cwd; printf 'Program: '; readlink /proc/${t.pid}/exe; true`;
  }
}

/** `lines` null = goes on until it is closed. */
export function logsLine(t: ServerThing, lines: number | null): string {
  const id = "id" in t ? quoted(t.id) : "";
  const n = lines ?? 500;
  const on = (flag: string) => (lines === null ? ` ${flag}` : "");
  switch (t.kind) {
    case "service":
      return `if ! command -v journalctl >/dev/null; then echo 'This server keeps no log for each service. Look in the folder /var/log.'; exit 0; fi; J=journalctl; sudo -n true 2>/dev/null && J="sudo -n journalctl"; exec $J --no-pager --lines=${n} --unit=${id}${on("--follow")}`;
    case "container":
      return `D=docker; command -v docker >/dev/null || D=podman; $D ps >/dev/null 2>&1 || D="sudo -n $D"; exec $D logs --tail ${n}${on("--follow")} ${id} 2>&1`;
    case "pm2":
      return `${PM2} logs ${id} --lines ${n} ${lines === null ? "" : "--nostream"}`;
    case "process":
      throw no("A process has no log of its own. Look at the service it belongs to.");
  }
}

/** Why it did not work. Null = the password for sudo was not right, or one is needed. */
export function actionProblem(stderr: string, code: number | null): string | null {
  if (/incorrect password|no password was provided|password is required|a terminal is required|try again|authentication (is )?required|interactive authentication/i.test(stderr)) return null;
  if (code === 7 || /no such process/i.test(stderr)) return "This process has ended already. Refresh the list.";
  if (/not in the sudoers|not allowed to (run|execute)|may not run sudo/i.test(stderr)) return "Your user may not do this on the server, also not with its password. Sign in as an administrator, or ask who runs the server.";
  if (/could not be found|not loaded|no such container|not found|does not exist|has not been/i.test(stderr)) return "This is not there any more. Refresh the list.";
  if (/masked/i.test(stderr)) return "This service is locked on the server, so it can't be started. Unlock it in a terminal first.";
  if (/control process exited|failed because|result 'exit-code'/i.test(stderr)) return "It did not start: it ended with an error right away. Its log says why.";
  if (/port is already allocated|address already in use/i.test(stderr)) return "It did not start: another program uses its port. Look under Ports which one.";
  if (/permission denied|access denied|operation not permitted|must be root|superuser/i.test(stderr)) return "Your user may not do this on the server. Sign in as an administrator, or ask who runs the server.";
  return "The server could not do this. Its log or a terminal there says more.";
}
