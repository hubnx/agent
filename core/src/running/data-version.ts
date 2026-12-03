// How hubnx Agent's data folder is laid out, as a number (docs/decisions/v1-step6.md › 1, Go back). A version that changes
// how data is kept raises it, and its first open snapshots the folder before changing anything, so going back to the
// version before puts the data back as that version kept it. Raised only with a migration beside it.

/** The data folder's layout this version reads and writes. */
export const dataVersion = 1;
