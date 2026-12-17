// Shared entry to the in-app AI agent panel. Feature components hand a prompt to the panel
// through one window event, so they need no reference to the panel itself.
export const AGENT_PROMPT_EVENT = 'openmotion:agent-prompt';

export interface AgentPromptDetail { text: string; label?: string }

export interface AgentStatus { configured: boolean; model?: string; models?: string[] }
let statusInfo: Promise<AgentStatus> | null = null;
let status: Promise<boolean> | null = null;

/** Server agent status with the model list the gateway offers (cached per page). */
export function agentStatus(): Promise<AgentStatus> {
  statusInfo ??= fetch('/motion-api/agent/status', { cache: 'no-store' })
    .then(response => response.ok ? response.json() : { configured: false })
    .then((data): AgentStatus => ({ configured: Boolean(data?.configured), model: typeof data?.model === 'string' ? data.model : undefined, models: Array.isArray(data?.models) ? data.models.filter((id: unknown) => typeof id === 'string') : [] }))
    .catch(() => ({ configured: false }));
  return statusInfo;
}

/** True when the server has an LLM gateway configured (cached per page). */
export function agentAvailable(): Promise<boolean> {
  status ??= agentStatus().then(info => info.configured);
  return status;
}

/** Opens the agent panel and sends the prompt as the next user turn. */
export function sendToAgent(text: string, label?: string) {
  window.dispatchEvent(new CustomEvent<AgentPromptDetail>(AGENT_PROMPT_EVENT, { detail: { text, label } }));
}

export function resetAgentAvailabilityForTests() { status = null; statusInfo = null; }
