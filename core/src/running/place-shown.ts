// A folder as a person reads it: their home as "~" ("~/hubnx Agent", "~/.openclaw"), used wherever hubnx Agent names a
// folder on a screen (the imports' preview, Delete all's sheet). A leaf module, so the app's main process can use it.
import { homedir } from "node:os";

export function placeShown(folder: string, home: string = homedir()): string {
  return folder === home ? "~" : folder.startsWith(`${home}/`) ? `~${folder.slice(home.length)}` : folder;
}
