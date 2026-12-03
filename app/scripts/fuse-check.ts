// The fuses a built hubnx Agent must have (app/scripts/package.ts; step 6's review, P1), read back from its program by
// electron-builder's own reader: the proofs fail on a package that would let another program run code as hubnx Agent.
import { FuseV1Options, getCurrentFuseWire } from "@electron/fuses";

// The reader's own values for a fuse's state (its FuseState, which the package doesn't export).
const FuseState = { DISABLE: 48, ENABLE: 49 } as const;
type FuseState = (typeof FuseState)[keyof typeof FuseState];

const wanted: readonly (readonly [FuseV1Options, FuseState, string])[] = [
  [FuseV1Options.RunAsNode, FuseState.DISABLE, "ELECTRON_RUN_AS_NODE"],
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable, FuseState.DISABLE, "NODE_OPTIONS"],
  [FuseV1Options.EnableNodeCliInspectArguments, FuseState.DISABLE, "--inspect"],
  [FuseV1Options.OnlyLoadAppFromAsar, FuseState.ENABLE, "the app only from its archive"],
];

/** What's wrong with a program's fuses: empty when every one is set as hubnx Agent ships. */
export async function fuseProblems(program: string): Promise<string[]> {
  const wire = (await getCurrentFuseWire(program)) as unknown as Record<number, number>;
  return wanted.filter(([fuse, state]) => wire[fuse] !== state).map(([, , what]) => what);
}
