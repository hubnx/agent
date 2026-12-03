// Safety's public surface: the gate, the standing yeses, the spending cap, the keychain, the cross-process lock.
export { decide, type ActionDescription, type ApprovalCard, type DescribeContext, type Effect, type GateDecision, type Grant, type ToolSafety } from "./gate.ts";
export { fileGrantStore, grantsPath, type GrantStore } from "./grants.ts";
export { cappedProvider, fileSpendLedger, taskAllowance, taskAllowanceUsd, type CapOptions, type TaskAllowance, type LedgerEntry, type Reservation, type SpendLedger, type SpendingLimit } from "./spend.ts";
export { macKeychain, maskSecrets, type SecretStore } from "./secrets.ts";
export { tryFileLock, withFileLock } from "./file-lock.ts";
export { pastWords } from "./gate.ts";
