import { AppError } from "./lib/errors.ts";
import { RELEASES } from "./version/version.ts";
import { usualDataDir } from "./lib/oldName.ts";

export interface Config {
  port: number;
  dataDir: string;
  /** Another Claude Code than the bundled one; undefined = the bundled one. */
  claudePath: string | undefined;
  /** GitHub's own program. */
  ghPath: string;
  /** For trying things out without GitHub: repos are read from `<this>/github.com/owner/name.git`. */
  gitBase: string | undefined;
  /** Another program than macOS's `security`, for trying things out without the real Keychain. */
  keychainPath: string | undefined;
  /** Another program that puts files in the Trash, for trying things out without the real one. */
  trashPath: string | undefined;
  /** Another program than `kubectl`, for trying things out without a real cluster. */
  kubectlPath: string | undefined;
  /** The same for the program of AWS and for ssh. */
  awsPath: string | undefined;
  /** A folder with another `docker`, for the same. */
  dockerBin: string | undefined;
  sshPath: string | undefined;
  /** Addresses to look at for servers in place of the local network, with commas. */
  lan: string | undefined;
  /** Where files from servers go. Left out = the folder Downloads. */
  downloadsPath: string | undefined;
  /** Other addresses than those of Slack and Google, for trying things out. */
  slackBase: string | undefined;
  googleBase: string | undefined;
  /** The app's own registration at Google, as the file that Google gives. Without it every user makes one. */
  googleClient: string | undefined;
  /** A file that says how this computer is (battery, network, disk, memory), for trying things out. Then nothing keeps the Mac awake either. */
  computerFile: string | undefined;
  /** A file that says what listens on this computer and which containers run, for trying things out. */
  aroundFile: string | undefined;
  /** Where the phone and other devices come in, on 127.0.0.1 (link/door.ts). */
  devicesPort: number;
  /** Another program than our own that is in the private network for us, for trying things out without one. */
  helperPath: string | undefined;
  /** Where to ask for the newest version. Null = nowhere, when other addresses than the real ones are used. */
  releasesUrl: string | null;
  /** Where extensions are searched, for tests. */
  extensionsUrl: string | undefined;
  /** The built page to show, in the Mac app. Elsewhere Vite does that. */
  pageDir: string | undefined;
}

export const DEFAULT_PORT = 4310;
export const DEVICES_PORT = 4320;

/** Read settings from the environment. Throws `AppError` with a plain message on a bad value. */
export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const rawPort = env.Z7_PORT;
  let port = DEFAULT_PORT;
  if (rawPort !== undefined) {
    port = /^\d+$/.test(rawPort) ? Number(rawPort) : Number.NaN;
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      throw new AppError(
        "bad_request",
        `Z7_PORT must be a whole number from 0 to 65535 (it is "${rawPort}"). Fix it, or remove it to use ${DEFAULT_PORT}.`,
      );
    }
  }
  return { port, dataDir: env.Z7_HOME ?? usualDataDir(), claudePath: env.Z7_CLAUDE_PATH || undefined, ghPath: env.Z7_GH_PATH || "gh", gitBase: env.Z7_GIT_BASE || undefined, keychainPath: env.Z7_KEYCHAIN_PATH || undefined, trashPath: env.Z7_TRASH_PATH || undefined, kubectlPath: env.Z7_KUBECTL_PATH || undefined, awsPath: env.Z7_AWS_PATH || undefined, dockerBin: env.Z7_DOCKER_BIN || undefined, sshPath: env.Z7_SSH_PATH || undefined, lan: env.Z7_LAN || undefined, downloadsPath: env.Z7_DOWNLOADS_PATH || undefined, slackBase: env.Z7_SLACK_BASE || undefined, googleBase: env.Z7_GOOGLE_BASE || undefined, googleClient: env.Z7_GOOGLE_CLIENT || undefined, computerFile: env.Z7_COMPUTER_FILE || undefined, aroundFile: env.Z7_AROUND_FILE || undefined, devicesPort: Number(env.Z7_DEVICES_PORT) || DEVICES_PORT, helperPath: env.Z7_HELPER_PATH || undefined, pageDir: env.Z7_PAGE || undefined, extensionsUrl: env.Z7_EXTENSIONS_URL || (env.Z7_GIT_BASE ? "http://127.0.0.1:9" : undefined), releasesUrl: env.Z7_RELEASES_URL || (env.Z7_GIT_BASE ? null : RELEASES) };
}
