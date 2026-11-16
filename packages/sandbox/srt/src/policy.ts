import type { SandboxRuntimeConfig } from "@anthropic-ai/sandbox-runtime";
import type { SandboxPolicy } from "@caidlc/core";

export function toSandboxRuntimeConfig(policy: SandboxPolicy): SandboxRuntimeConfig {
  return {
    network: {
      allowedDomains: policy.allowedDomains,
      deniedDomains: [],
    },
    filesystem: {
      denyRead: policy.denyRead,
      allowWrite: policy.allowWrite,
      denyWrite: [],
    },
  };
}
