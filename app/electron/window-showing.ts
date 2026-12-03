// How the window shows, decided apart from Electron so a test holds it (window.ts acts on it). A check, the unpackaged
// app's or the packaged check build's, never shows its window: the check reads and pictures the page itself. The check
// build showed its window behind, with showInactive(), until 2026-11-20; that never takes focus, but macOS may still
// draw it above the person's windows, and checks never take the screen (check-run.ts). A person's copy is unchanged.

/** `hidden`: never on screen. `behind`: shown without taking the screen. `in_front`: shown and focused. */
export type Showing = "hidden" | "behind" | "in_front";

/**
 * `firstShow`: the window's first showing since the app started. `startInBackground`: opened behind (a login start, or
 * --background), which only the first showing honors; any later opening is the person asking for the window.
 */
export function windowShowing(options: { readonly check: boolean; readonly startInBackground: boolean; readonly firstShow: boolean }): Showing {
  if (options.check) return "hidden";
  return options.firstShow && options.startInBackground ? "behind" : "in_front";
}
