// Харнесы codex / ACP в хосте движков (Э3-6) — копия беты (packages/supervisor/src/harness/, без изменений логики, кроме
// карточек разрешений: в бете H1.3/H2.4 не сделаны) плюс свои ACP-агенты из harness.json (в бете срез 6 не сделан).
export { JsonRpcStdio, RpcError, type RpcId, type RpcMessage, type RpcHandler, type RpcExit, type RpcOptions, type RpcErrorCode } from './rpc.js';
export { splitCmd, resolveClaudeBin, runEnv, versionOfOutput, agentSdkVersion, hostVersion, type Runner } from './env.js';
export { HARNESS_IDS, CLAUDE_CAPS, CODEX_CAPS, GEMINI_CAPS, capsOf, harnessName, type KnownHarnessId } from './caps.js';
export { HarnessRegistry, type HarnessRegistryLike, type HarnessRegistryDeps } from './registry.js';
export { AcpAgentFile, parseAgents, type AcpAgentSpec } from './config.js';
export { CodexClient, resolveCodexBin, codexVersion, codexVersionNumber, CODEX_APP_SERVER_ARGS, type CodexClientOptions } from './codex/client.js';
export { CodexRuntime, CodexRuntimes, CODEX_RUNTIME_IDLE_MS, type CodexRuntimeOptions, type CodexRuntimesDeps } from './codex/runtime.js';
export { AcpClient, isAuthRequired, ACP_AGENT_ARGS, type AcpClientOptions, type AcpRequestContext, type AcpRequestHandler } from './acp/client.js';
export { AcpRuntime, AcpRuntimes, resolveGeminiBin, ACP_RUNTIME_IDLE_MS, type AcpRuntimeOptions, type AcpRuntimesDeps } from './acp/runtime.js';
