import { toolDescriptors } from "./tools.js";

/** Toolset names. Each one is the prefix of its tools' names, before the next underscore. */
export const TOOLSETS = [
  "aeo", "prompt_provenance", "agent_card", "ai_evidence", "tool_card", "tutor_card", "disclosure", "aup",
  "clinical_ai", "incident", "decision_card", "claims_card", "attestation", "audit", "suite_doc", "defensetech",
] as const;

export function toolsetOf(toolName: string): string | undefined {
  return TOOLSETS.find((name) => toolName.startsWith(`${name}_`));
}

/** The tools in a comma-separated list of toolsets. Unset, "" and "all" mean every tool. */
export function selectTools(setting: string | undefined): typeof toolDescriptors {
  if (setting === undefined || setting === "") return toolDescriptors;
  const wanted = setting.split(",").map((name) => name.trim().toLowerCase().replaceAll("-", "_")).filter(Boolean);
  const unknown = wanted.filter((name) => name !== "all" && !(TOOLSETS as readonly string[]).includes(name));
  // A list that names nothing must not turn into every tool.
  if (wanted.length === 0 || unknown.length > 0) {
    const problem = unknown.length > 0
      ? `has unknown names: ${unknown.map((name) => JSON.stringify(name.slice(0, 40))).join(", ")}`
      : "names no toolset";
    throw new Error(
      `MCP_TOOLSETS ${problem}. Use all, or any of: ${TOOLSETS.join(", ")}`,
    );
  }
  if (wanted.includes("all")) return toolDescriptors;
  return toolDescriptors.filter((tool) => wanted.includes(toolsetOf(tool.name) ?? ""));
}
