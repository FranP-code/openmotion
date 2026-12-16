// Shared entry to the in-app AI agent panel. Feature components hand a prompt to the panel
// through one window event, so they need no reference to the panel itself.
export const AGENT_PROMPT_EVENT = 'openmotion:agent-prompt';

export interface AgentPromptDetail { text: string; label?: string }

let status: Promise<boolean> | null = null;

/** True when the server has an LLM gateway configured (cached per page). */
export function agentAvailable(): Promise<boolean> {
  status ??= fetch('/motion-api/agent/status', { cache: 'no-store' })
    .then(response => response.ok ? response.json() : { configured: false })
    .then(data => Boolean(data?.configured))
    .catch(() => false);
  return status;
}

/** Opens the agent panel and sends the prompt as the next user turn. */
export function sendToAgent(text: string, label?: string) {
  window.dispatchEvent(new CustomEvent<AgentPromptDetail>(AGENT_PROMPT_EVENT, { detail: { text, label } }));
}

export function resetAgentAvailabilityForTests() { status = null; }
