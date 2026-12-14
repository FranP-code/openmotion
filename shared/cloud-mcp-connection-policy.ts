import localized from "./cloud-mcp-connection-policy.json" with { type: "json" };

/** Cloud setup is opt-in; a connection request never authorizes replacing local configuration. */
export const cloudMcpConflictPolicy =
  "Keep existing MCP entries, plugins, Skills and project files; local use remains available. Inspect effective names, scopes, transport, origin and duplicate tools first. Back up settings privately before edits. Replace only a same-name conflict after verifying a restorable backup, explaining the specific change and receiving explicit user consent. Never uninstall plugins or use local tools for cloud tasks. Prefer a separate profile or unused name only if cloud tools are distinguishable; if unsafe or unapproved, stop unchanged.";

// Keep the full safety boundary in desktop protocol handoffs with a strict prompt length limit.
export const compactCloudMcpConflictPolicy =
  "Keep local MCP/plugins. Private backups before edits. Replace same-name conflicts only after verifying a restorable backup and explicit user consent. Never uninstall plugins or use local tools for cloud tasks. Stop if ambiguous.";

export const cloudMcpConflictPolicyZh = localized["zh-CN"];
