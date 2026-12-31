import type { Desk } from "../../logic/desk.ts";
import { editorLook, setEditorLook, USUAL } from "../../logic/editorLook.ts";
import { keysText, SHORTCUTS } from "../../logic/keys.ts";
import type { monaco } from "./monaco.ts";

export interface Command {
  id: string;
  text: string;
  keys?: string | undefined;
  run: () => void;
}

/** What the editor itself can do, in our words. The rest it offers is for people who build editors. */
const OWN = SHORTCUTS.filter((s) => s.editor);

/** Those that make sense for this file right now. */
export function editorCommands(editor: monaco.editor.IStandaloneCodeEditor): Command[] {
  return OWN.flatMap(({ id, text }) => {
    const action = editor.getAction(id);
    return action?.isSupported() ? [{ id, text, keys: keysText(id), run: () => (editor.focus(), void action.run()) }] : [];
  });
}

/** `narrow` = long lines wrap by themselves there. */
export function lookCommands(narrow: boolean): Command[] {
  const look = editorLook();
  const wraps = look.wrap ?? narrow;
  return [
    { id: "look.wrap", text: wraps ? "Stop wrapping long lines" : "Wrap long lines", keys: keysText("look.wrap"), run: () => setEditorLook({ wrap: !wraps }) },
    { id: "look.minimap", text: look.minimap ? "Hide the small view of the file" : "Show the small view of the file", run: () => setEditorLook({ minimap: !look.minimap }) },
    { id: "look.heads", text: look.heads ? "Let the head of a block scroll away" : "Keep the head of a block in sight", run: () => setEditorLook({ heads: !look.heads }) },
    { id: "look.icons", text: look.icons === "plain" ? "Coloured icons for files" : "Plain grey signs for files", run: () => setEditorLook({ icons: look.icons === "plain" ? "colour" : "plain" }) },
    { id: "save.format", text: look.saveFormat ? "Don't tidy up the format when saving" : "Tidy up the format when saving", run: () => setEditorLook({ saveFormat: !look.saveFormat }) },
    { id: "save.fix", text: look.saveFix ? "Don't fix code rules when saving" : "Fix code rules when saving", run: () => setEditorLook({ saveFix: !look.saveFix }) },
    { id: "look.bigger", text: "Bigger letters", keys: keysText("look.bigger"), run: () => setEditorLook({ size: look.size + 1 }) },
    { id: "look.smaller", text: "Smaller letters", keys: keysText("look.smaller"), run: () => setEditorLook({ size: look.size - 1 }) },
    ...(look.size === USUAL.size ? [] : [{ id: "look.usual", text: "Usual size of letters", keys: keysText("look.usual"), run: () => setEditorLook({ size: USUAL.size }) }]),
  ];
}

/** The file that comes when one goes through those of one side, as they were last looked at. */
export const inTurn = (recent: readonly string[], desk: Desk, group: number): string[] => {
  const tabs = desk.getState().groups[group]?.tabs ?? [];
  return [...recent.filter((p) => tabs.includes(p)), ...tabs.filter((p) => !recent.includes(p))];
};
