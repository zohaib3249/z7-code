import type { Desk } from "../../logic/desk.ts";
import { editorLook, setEditorLook, USUAL } from "../../logic/editorLook.ts";
import type { monaco } from "./monaco.ts";
import { keyName } from "./Panes.tsx";

export interface Command {
  id: string;
  text: string;
  keys?: string | undefined;
  run: () => void;
}

/** What the editor itself can do, in our words. The rest it offers is for people who build editors. */
const OWN: readonly [id: string, text: string, mac?: string, other?: string][] = [
  ["z7.run", "Run this file or its tests", "⌃F5", "Ctrl+F5"],
  ["z7.format", "Tidy up the format of this file", "⇧⌥F", "Shift+Alt+F"],
  ["z7.imports", "Sort the imports and take out the unused ones", "⇧⌥O", "Shift+Alt+O"],
  ["z7.missing", "Add the imports that are missing"],
  ["z7.all", "Fix what the code rules can fix in this file"],
  ["editor.action.quickFix", "Ways to fix this place", "⌘.", "Ctrl+."],
  ["editor.action.quickOutline", "Go to a function or class in this file", "⇧⌘O", "Ctrl+Shift+O"],
  ["editor.action.gotoLine", "Go to a line", "⌃G", "Ctrl+G"],
  ["editor.action.revealDefinition", "Go to where this is defined", "F12", "F12"],
  ["editor.action.peekDefinition", "Look at where this is defined, right here", "⌥F12", "Alt+F12"],
  ["editor.action.goToTypeDefinition", "Go to the type of this"],
  ["editor.action.goToReferences", "Show where this is used", "⇧F12", "Shift+F12"],
  ["editor.action.rename", "Rename this everywhere", "F2", "F2"],
  ["editor.action.marker.next", "Go to the next problem", "⌥F8", "Alt+F8"],
  ["actions.find", "Find in this file", "⌘F", "Ctrl+F"],
  ["editor.action.startFindReplaceAction", "Replace in this file", "⌥⌘F", "Ctrl+H"],
  ["editor.action.commentLine", "Turn lines into a comment and back", "⌘/", "Ctrl+/"],
  ["editor.action.moveLinesUpAction", "Move lines up", "⌥↑", "Alt+↑"],
  ["editor.action.moveLinesDownAction", "Move lines down", "⌥↓", "Alt+↓"],
  ["editor.action.copyLinesDownAction", "Copy lines down", "⇧⌥↓", "Shift+Alt+↓"],
  ["editor.action.deleteLines", "Delete lines", "⇧⌘K", "Ctrl+Shift+K"],
  ["editor.action.addSelectionToNextFindMatch", "Mark the next place with the same words too", "⌘D", "Ctrl+D"],
  ["editor.action.selectHighlights", "Mark all places with the same words", "⇧⌘L", "Ctrl+Shift+L"],
  ["editor.action.sortLinesAscending", "Sort lines from A to Z"],
  ["editor.action.trimTrailingWhitespace", "Take away spaces at the ends of lines"],
  ["editor.action.transformToUppercase", "Turn into capital letters"],
  ["editor.action.transformToLowercase", "Turn into small letters"],
  ["editor.foldAll", "Fold everything"],
  ["editor.unfoldAll", "Unfold everything"],
];

/** Those that make sense for this file right now. */
export function editorCommands(editor: monaco.editor.IStandaloneCodeEditor): Command[] {
  return OWN.flatMap(([id, text, mac, other]) => {
    const action = editor.getAction(id);
    return action?.isSupported() ? [{ id, text, keys: mac && keyName(mac, other!), run: () => (editor.focus(), void action.run()) }] : [];
  });
}

/** `narrow` = long lines wrap by themselves there. */
export function lookCommands(narrow: boolean): Command[] {
  const look = editorLook();
  const wraps = look.wrap ?? narrow;
  return [
    { id: "look.wrap", text: wraps ? "Stop wrapping long lines" : "Wrap long lines", keys: keyName("⌥Z", "Alt+Z"), run: () => setEditorLook({ wrap: !wraps }) },
    { id: "look.minimap", text: look.minimap ? "Hide the small view of the file" : "Show the small view of the file", run: () => setEditorLook({ minimap: !look.minimap }) },
    { id: "look.heads", text: look.heads ? "Let the head of a block scroll away" : "Keep the head of a block in sight", run: () => setEditorLook({ heads: !look.heads }) },
    { id: "look.icons", text: look.icons === "plain" ? "Coloured icons for files" : "Plain grey signs for files", run: () => setEditorLook({ icons: look.icons === "plain" ? "colour" : "plain" }) },
    { id: "save.format", text: look.saveFormat ? "Don't tidy up the format when saving" : "Tidy up the format when saving", run: () => setEditorLook({ saveFormat: !look.saveFormat }) },
    { id: "save.fix", text: look.saveFix ? "Don't fix code rules when saving" : "Fix code rules when saving", run: () => setEditorLook({ saveFix: !look.saveFix }) },
    { id: "look.bigger", text: "Bigger letters", keys: keyName("⌘+", "Ctrl++"), run: () => setEditorLook({ size: look.size + 1 }) },
    { id: "look.smaller", text: "Smaller letters", keys: keyName("⌘−", "Ctrl+−"), run: () => setEditorLook({ size: look.size - 1 }) },
    ...(look.size === USUAL.size ? [] : [{ id: "look.usual", text: "Usual size of letters", keys: keyName("⌘0", "Ctrl+0"), run: () => setEditorLook({ size: USUAL.size }) }]),
  ];
}

/** The file that comes when one goes through those of one side, as they were last looked at. */
export const inTurn = (recent: readonly string[], desk: Desk, group: number): string[] => {
  const tabs = desk.getState().groups[group]?.tabs ?? [];
  return [...recent.filter((p) => tabs.includes(p)), ...tabs.filter((p) => !recent.includes(p))];
};
