import { AppError } from "../../lib/errors.ts";

/** `gone` = the pod or its container is not there (any more): another pod may do. `port` = nothing answers there in the pod. `asleep` = no pod of it runs now. `database` = the pod can't reach the database. `ask` = the user has to say yes first. */
export type Why = "missing" | "context" | "helper" | "signin" | "denied" | "gone" | "unreachable" | "slow" | "stopped" | "program" | "port" | "asleep" | "database" | "ask" | "other";

export class KubeError extends AppError {
  readonly why: Why;
  constructor(why: Why, message: string) {
    super(why === "gone" || why === "asleep" ? "not_found" : why === "stopped" ? "conflict" : "bad_request", message);
    this.why = why;
  }
}

const RIGHTS: [RegExp, string, string?][] = [
  [/pods\/exec/, "run a command in a pod", "pods/exec"],
  [/pods\/portforward/, "open a port to a pod", "pods/portforward"],
  [/"?secrets/, "read this secret"],
  [/"?configmaps/, "read this config map"],
  [/"?namespaces/, "see the namespaces"],
];

const word = (text: string) => (/^[\w@%+=:,./-]+$/.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`);
/** What the user's settings say about signing in to a cluster. */
export interface SignIn {
  program: string;
  profile: string | null;
  args: string;
}
/** Behind the lock no program can open the browser, so the user signs in in a terminal: what to run there. */
export function signIn(context: string, how?: SignIn): KubeError {
  const program = how?.program.split("/").at(-1) ?? "";
  let run = `kubectl --context=${word(context)} get namespaces`;
  let more = "";
  if (/^aws/.test(program)) {
    run = `aws sso login${how!.profile === null ? "" : ` --profile ${word(how!.profile)}`}`;
    more = " If you don't use AWS SSO, sign in to AWS the way you usually do.";
  } else if (/^(?:gke-gcloud-auth-plugin|gcloud)/.test(program)) run = "gcloud auth login";
  else if (/^kubelogin/.test(program) && /azurecli/.test(how!.args)) run = "az login";
  return new KubeError("signin", `Your sign-in to the cluster "${context}" has run out or is not accepted. Sign in again: open a terminal and run ${run} there, then try again.${more}`);
}
/** A program that signs in and now waits for the user in a browser. */
export const WAITS = /(?:visit|open|go to)\b[^\n]{0,80}\b(?:url|link|page)\b|could not open the browser|browser has been opened|enter the code/i;

export const stopped = () => new KubeError("stopped", "Stopped before it was connected.");
export const slow = (context: string) => new KubeError("slow", `The cluster "${context}" did not answer in time. Check your internet connection and the VPN, then try again.`);

/**
 * What kubectl (or the sign-in program it starts) complained about, in plain words. Its own text can hold addresses and
 * values, so nothing of it is shown or logged.
 */
export function problemOf(said: string, { context, namespace }: { context: string; namespace?: string }): KubeError {
  const helper = (/exec: executable ([\w./-]{1,80}) not found/.exec(said) ?? /getting credentials: exec: "([\w./-]{1,80})": executable file not found/.exec(said))?.[1];
  if (helper !== undefined) return new KubeError("helper", `Signing in to the cluster "${context}" needs the program "${helper.split("/").at(-1)}", and it was not found on this computer. Install it, start Z7 Code again, then try again.`);
  if (/context .*does not exist|no context exists|context was not found/i.test(said)) return new KubeError("context", `The cluster "${context}" is not in your Kubernetes settings any more. Add it again, or choose another cluster for this connection.`);
  if (/invalid apiVersion|no kind is registered for the type|unknown authentication|client\.authentication\.k8s\.io\/v1alpha1/i.test(said)) return new KubeError("helper", `The way to sign in to the cluster "${context}" is too old for the kubectl on this computer, or the other way round. Update kubectl, add the cluster to your Kubernetes settings again, then try again.`);
  if (/expired|unauthorized|must be logged in|getting credentials|asked for the client to provide credentials|unable to locate credentials|invalid_grant|reauthenticat|refresh token|sso session|sso token/i.test(said)) return signIn(context);
  if (/forbidden/i.test(said)) {
    const [, what = "do this", right] = RIGHTS.find(([sign]) => sign.test(said)) ?? [];
    return new KubeError("denied", `Your user may not ${what} in ${namespace === undefined ? `the cluster "${context}"` : `the namespace "${namespace}" of "${context}"`}. Ask the person who runs the cluster for ${right === undefined ? "this right" : `the right "${right}"`}.`);
  }
  if (/executable file not found|no such file or directory|exec format error/i.test(said)) return new KubeError("program", "The container does not have the program that is needed for this.");
  if (/namespaces? "[^"]*" not found/i.test(said)) return new KubeError("other", `The namespace "${namespace}" is not in the cluster "${context}". Choose another one.`);
  if (/not ?found|container not running|is not running|cannot exec (in|into) a (stopped|completed)|completed pod|not valid for pod|lost connection to pod|sandbox|network namespace/i.test(said)) return new KubeError("gone", "The pod is not there any more. It may have just been replaced: try again in a moment, or choose the pod again.");
  if (/x509|certificate/i.test(said)) return new KubeError("unreachable", `The cluster "${context}" can't be trusted: its certificate does not fit. Check the VPN, or renew the cluster in your Kubernetes settings.`);
  if (/unable to connect to the server|connection to the server .* was refused|dialing backend|dial tcp|i\/o timeout|handshake timeout|deadline exceeded|no such host|unreachable|unexpected EOF|error upgrading connection|request timeout/i.test(said)) return new KubeError("unreachable", `The cluster "${context}" can't be reached. Check your internet connection and turn on the VPN if it needs one, then try again.`);
  return new KubeError("other", `The cluster "${context}" refused this, and gave a reason Z7 Code does not know. Check in a terminal that you can still use it, then try again.`);
}
