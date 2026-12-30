// In-app editing agent: an OpenAI-compatible tool-calling loop (through the operator's LLM gateway)
// that reads and edits OpenMotion projects with the same Phase1Service operations the MCP server uses.
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export interface LlmConfig {
  baseUrl: string; apiKey: string; model: string; fallbackModel?: string;
  maxSteps: number; turnTimeoutMs: number; requestTimeoutMs: number;
}

export function llmConfig(env: NodeJS.ProcessEnv = process.env): LlmConfig | null {
  const baseUrl = env.LLM_BASE_URL?.trim(), apiKey = env.LLM_API_KEY?.trim();
  if (!baseUrl || !apiKey) return null;
  return {
    baseUrl: baseUrl.replace(/\/+$/, ''), apiKey,
    model: env.LLM_MODEL?.trim() || 'minimax/MiniMax-M3',
    fallbackModel: env.LLM_MODEL_FALLBACK?.trim() || 'go/deepseek-v4.1-flash',
    maxSteps: Number(env.LLM_MAX_STEPS) || 30,
    turnTimeoutMs: Number(env.LLM_TURN_TIMEOUT_MS) || 600_000,
    requestTimeoutMs: Number(env.LLM_REQUEST_TIMEOUT_MS) || 180_000,
  };
}

/** Chat models the gateway key may call (GET <base>/models), cached for a minute; [] when it cannot be read. */
let modelCache: { at: number; key: string; ids: string[] } | null = null;
export async function listGatewayModels(config: Pick<LlmConfig, 'baseUrl' | 'apiKey'>, fetchImpl: Fetch = fetch): Promise<string[]> {
  const cacheKey = config.baseUrl + '\0' + config.apiKey;
  if (modelCache && modelCache.key === cacheKey && Date.now() - modelCache.at < 60_000) return modelCache.ids;
  try {
    const response = await fetchImpl(config.baseUrl + '/models', { headers: { Authorization: 'Bearer ' + config.apiKey }, signal: AbortSignal.timeout(10_000) });
    if (!response.ok) return modelCache?.key === cacheKey ? modelCache.ids : [];
    const data = await response.json() as { data?: { id?: unknown }[] };
    const ids = (data.data ?? []).map(item => typeof item.id === 'string' ? item.id : '').filter(id => id && !/embed|speech|tts|whisper|image-only/i.test(id));
    modelCache = { at: Date.now(), key: cacheKey, ids }; return ids;
  } catch { return modelCache?.key === cacheKey ? modelCache.ids : []; }
}

// ── Path scoping ──
// Every file path the model supplies is resolved inside one project directory. Absolute paths,
// `..`, hidden segments and symlinks that escape the directory are refused.
export async function resolveScoped(root: string, relative: unknown): Promise<string> {
  if (typeof relative !== 'string' || !relative.trim()) throw new Error('PATH_INVALID: a relative file path is required');
  const name = relative.trim().replace(/^\.\/+/, '');
  if (name.length > 240 || path.isAbsolute(name) || /^[a-zA-Z]:/.test(name) || name.includes('\\') || name.includes('\0')
    || name.split('/').some(part => part === '..' || part === '.' || (part.startsWith('.') && part.length > 0))) {
    throw new Error('PATH_OUTSIDE_PROJECT: ' + relative);
  }
  const base = await realpath(root);
  const target = path.resolve(base, name);
  if (target !== base && !target.startsWith(base + path.sep)) throw new Error('PATH_OUTSIDE_PROJECT: ' + relative);
  // Resolve symlinks for existing targets (or their nearest existing parent).
  let probe = target;
  for (;;) {
    try { const real = await realpath(probe); if (real !== base && !real.startsWith(base + path.sep)) throw new Error('PATH_OUTSIDE_PROJECT: ' + relative); break; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; const parent = path.dirname(probe); if (parent === probe) break; probe = parent; }
  }
  return target;
}

const textFile = /\.(html?|css|js|mjs|json|md|txt|svg|vtt|srt)$/i;
const skipDirs = new Set(['node_modules', 'vendor', 'dist', 'renders', 'snapshots']);

export async function listScoped(root: string, limit = 200): Promise<{ path: string; bytes: number }[]> {
  const base = await realpath(root), out: { path: string; bytes: number }[] = [];
  async function walk(dir: string, prefix: string) {
    for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (out.length >= limit || entry.name.startsWith('.')) continue;
      const rel = prefix ? prefix + '/' + entry.name : entry.name;
      if (entry.isDirectory()) { if (!skipDirs.has(entry.name)) await walk(path.join(dir, entry.name), rel); }
      else if (entry.isFile() && textFile.test(entry.name)) out.push({ path: rel, bytes: (await stat(path.join(dir, entry.name))).size });
    }
  }
  await walk(base, '');
  return out;
}

// ── Tool backend ──
export interface AgentBackend {
  /** Calls one Phase1Service tool (openmotion_*). */
  call(name: string, args: Record<string, unknown>): Promise<any>;
  projectDirectory(projectId: string): string;
  /** True when the template can be copied into an editable project (optional; defaults to builtin only). */
  editableTemplate?(templateId: string): Promise<boolean>;
}

type ToolSpec = { name: string; description: string; parameters: Record<string, unknown> };
const str = (description: string) => ({ type: 'string', description });
export const agentTools: ToolSpec[] = [
  { name: 'list_templates', description: 'List editable video templates (id, name, summary, duration). Optional query filters by words in name/summary/tags.',
    parameters: { type: 'object', properties: { query: str('Optional words to filter by') } } },
  { name: 'create_project_from_template', description: 'Create a new editable project copied from a template. Returns projectId and its file list.',
    parameters: { type: 'object', properties: { templateId: str('Template id from list_templates'), title: str('Short project title'), requirements: str('What the user wants, in their words') }, required: ['templateId', 'title', 'requirements'] } },
  { name: 'list_files', description: 'List the text files of a project (html, css, js, json...).',
    parameters: { type: 'object', properties: { projectId: str('Project id') }, required: ['projectId'] } },
  { name: 'read_files', description: 'Read one or more text files of a project in a single call (pass every file you need at once). Large files come in windows; pass offset with a single path to continue.',
    parameters: { type: 'object', properties: { projectId: str('Project id'), paths: { type: 'array', items: { type: 'string' }, description: 'Relative paths, e.g. ["index.html","compositions/scene1.html"]' }, offset: { type: 'integer', description: 'Character offset (single path only)' } }, required: ['projectId', 'paths'] } },
  { name: 'edit_files', description: 'Apply MANY exact text replacements across one or more project files and save them together as ONE new version. Put every change of the request in one call. Each old_text must occur exactly once in its file unless replace_all is true. All edits are checked first; if any fails nothing is saved and you get the list of problems.',
    parameters: { type: 'object', properties: { projectId: str('Project id'), edits: { type: 'array', items: { type: 'object', properties: { path: str('Relative path'), old_text: str('Exact existing text'), new_text: str('Replacement text'), replace_all: { type: 'boolean' } }, required: ['path', 'old_text', 'new_text'] } } }, required: ['projectId', 'edits'] } },
  { name: 'write_file', description: 'Overwrite (or create) a whole text file in a project and save a new version. Use only for new files or full rewrites.',
    parameters: { type: 'object', properties: { projectId: str('Project id'), path: str('Relative path'), content: str('Full new file content') }, required: ['projectId', 'path', 'content'] } },
  { name: 'export_video', description: 'Start rendering the current project version to an MP4. Returns a jobId; then call export_status until it is completed or failed.',
    parameters: { type: 'object', properties: { projectId: str('Project id') }, required: ['projectId'] } },
  { name: 'export_status', description: 'Read the state of an export job (pending, running, completed, failed) and, when done, its download link.',
    parameters: { type: 'object', properties: { projectId: str('Project id'), jobId: str('Export job id') }, required: ['projectId', 'jobId'] } },
  { name: 'list_skills', description: 'List the video Skills you can use: id, name and what each one is for. Use it when the request needs a technique, a recipe or a rule you do not know yet. Optional query filters by words in the name or description.',
    parameters: { type: 'object', properties: { query: str('Optional words to filter by') } } },
  { name: 'read_skill', description: 'Read one Skill by id: its full instructions plus the list of files it references. Follow the instructions and use only the files it lists.',
    parameters: { type: 'object', properties: { skillId: str('Skill id from list_skills') }, required: ['skillId'] } },
];

const projectIdPattern = /^(project|[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12})$/;
function needProject(args: any) { if (typeof args.projectId !== 'string' || !projectIdPattern.test(args.projectId)) throw new Error('PROJECT_ID_INVALID'); return args.projectId as string; }
const READ_WINDOW = 24_000;

export interface ToolEffects { changedProjectId?: string; createdProjectId?: string; sessionId?: string; exportJobId?: string; downloadUrl?: string }

export async function runTool(backend: AgentBackend, name: string, args: any, effects: ToolEffects): Promise<unknown> {
  switch (name) {
    case 'list_templates': {
      const index = await backend.call('openmotion_list_templates', {});
      const rows = (await readFile(index.indexPath, 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line));
      const words = String(args.query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
      const matches = (row: any) => words.every(word => JSON.stringify([row.templateId, row.name, row.summary, row.tags, row.category]).toLowerCase().includes(word));
      const editable = async (row: any) => row.kind === 'builtin' || (backend.editableTemplate ? await backend.editableTemplate(row.templateId).catch(() => false) : false);
      // Only templates that copy into an editable project; builtins first. Guide-only catalog entries cannot be used.
      const ordered = [...rows.filter((row: any) => row.kind === 'builtin'), ...rows.filter((row: any) => row.kind !== 'builtin')];
      const hits: any[] = [];
      for (const row of ordered) {
        if (hits.length >= 25) break;
        if (matches(row) && await editable(row)) hits.push(row);
      }
      if (!hits.length && words.length) return runTool(backend, name, {}, effects);
      return { nextStep: 'Pick one id from this list now (only these can be used); do not call list_templates again.', total: hits.length,
        templates: hits.map((row: any) => ({ id: row.templateId, name: row.name, summary: String(row.summary ?? '').slice(0, 160), seconds: row.durationSeconds, portrait: row.shortForm || undefined })) };
    }
    case 'create_project_from_template': {
      // One new project per turn: repeated or parallel calls get the project already made.
      if (effects.createdProjectId) return { projectId: effects.createdProjectId, alreadyCreated: true, files: await listScoped(backend.projectDirectory(effects.createdProjectId), 80),
        nextStep: 'The project already exists; do not create another. Edit this projectId.' };
      let created;
      try {
        created = await backend.call('openmotion_create_project', { requestId: randomUUID(), projectType: 'template', templateId: String(args.templateId),
          title: String(args.title || 'Mi video').slice(0, 100), requirements: String(args.requirements || args.title || 'Adapt the template').slice(0, 8000) });
      } catch (error) {
        if (/TEMPLATE_NOT_COPYABLE|模板不存在|TEMPLATE_NOT_FOUND|Skill/.test((error as Error).message)) throw new Error(`Template "${args.templateId}" cannot be used. Use exactly one id returned by list_templates (for example "product-promo").`);
        throw error;
      }
      effects.createdProjectId = created.projectId; effects.changedProjectId = created.projectId; effects.sessionId = created.sessionId;
      return { projectId: created.projectId, files: await listScoped(backend.projectDirectory(created.projectId), 80),
        nextStep: 'Read the html files you need with ONE read_files call, then make every requested change with ONE edit_files call.' };
    }
    case 'list_files': return { files: await listScoped(backend.projectDirectory(needProject(args))) };
    case 'read_file': case 'read_files': {
      const root = backend.projectDirectory(needProject(args));
      const paths: unknown[] = Array.isArray(args.paths) ? args.paths : [args.path];
      if (!paths.length || paths.length > 20) throw new Error('paths must list 1 to 20 files');
      const offset = Math.max(0, Number(args.offset) || 0), window = paths.length === 1 ? READ_WINDOW : Math.max(8_000, Math.floor(READ_WINDOW * 2 / paths.length));
      const files = [];
      for (const item of paths) {
        try {
          const content = await readFile(await resolveScoped(root, item), 'utf8'), start = paths.length === 1 ? offset : 0;
          const slice = content.slice(start, start + window);
          files.push({ path: item, content: slice, totalChars: content.length, nextOffset: start + slice.length < content.length ? start + slice.length : null });
        } catch (error) { files.push({ path: item, error: (error as Error).message }); }
      }
      return { files };
    }
    case 'replace_in_file': case 'edit_files': case 'write_file': {
      const projectId = needProject(args), root = backend.projectDirectory(projectId), base = await realpath(root);
      const edits: any[] = name === 'replace_in_file' ? [args] : name === 'write_file' ? [] : Array.isArray(args.edits) ? args.edits : [];
      if (name === 'edit_files' && !edits.length) throw new Error('edits is empty');
      if (edits.length > 200) throw new Error('too many edits in one call (max 200)');
      const contents = new Map<string, string>(), problems: string[] = [];
      if (name === 'write_file') {
        const file = await resolveScoped(root, args.path);
        contents.set(path.relative(base, file).split(path.sep).join('/'), String(args.content ?? ''));
      }
      for (const [index, edit] of edits.entries()) {
        let relative: string;
        try { relative = path.relative(base, await resolveScoped(root, edit.path)).split(path.sep).join('/'); }
        catch (error) { problems.push(`edit ${index + 1}: ${(error as Error).message}`); continue; }
        let current = contents.get(relative);
        if (current === undefined) {
          try { current = await readFile(path.join(base, relative), 'utf8'); }
          catch { problems.push(`edit ${index + 1}: ${relative} does not exist`); continue; }
        }
        const oldText = String(edit.old_text ?? ''), newText = String(edit.new_text ?? '');
        if (!oldText) { problems.push(`edit ${index + 1}: old_text is empty`); continue; }
        const count = current.split(oldText).length - 1;
        if (count === 0) { problems.push(`edit ${index + 1}: old_text not found in ${relative} (copy it exactly from read_files output; it may already be changed)`); continue; }
        if (count > 1 && !edit.replace_all) { problems.push(`edit ${index + 1}: old_text occurs ${count} times in ${relative}; add surrounding text or set replace_all`); continue; }
        contents.set(relative, edit.replace_all ? current.split(oldText).join(newText) : current.replace(oldText, () => newText));
      }
      if (problems.length) {
        if (name === 'replace_in_file') throw new Error(problems[0].replace(/^edit 1: /, ''));
        throw new Error('Nothing saved. Fix these and send the whole batch again:\n' + problems.join('\n'));
      }
      const detail = await backend.call('openmotion_get_project', { projectId });
      const files = [...contents].map(([file, content]) => ({ path: file, content }));
      const saved = await backend.call('openmotion_edit_project', { projectId, requestId: randomUUID(), expectedRevision: detail.revision,
        expectedVersionId: detail.currentVersionId, presentation: 'background', summary: `Agent edit: ${files.map(file => file.path).join(', ')}`.slice(0, 300), files });
      effects.changedProjectId = projectId; effects.sessionId ??= detail.sessionId;
      return { saved: true, files: files.map(file => file.path), edits: edits.length || 1, version: saved.version?.versionNumber ?? saved.version?.label };
    }
    case 'export_video': {
      const projectId = needProject(args), detail = await backend.call('openmotion_get_project', { projectId });
      const started = await backend.call('openmotion_export_request', { projectId, requestId: randomUUID(), expectedRevision: detail.revision, versionId: detail.currentVersionId, audio: 'optional' });
      effects.exportJobId = started.job.id;
      return { jobId: started.job.id, state: started.job.state };
    }
    case 'export_status': {
      const projectId = needProject(args), detail = await backend.call('openmotion_get_project', { projectId, exportJobId: String(args.jobId) });
      const job = detail.exportJob ?? {};
      if (job.state === 'completed') { effects.exportJobId = job.id; effects.downloadUrl = `/api/exports/${job.id}/file`; }
      return { jobId: job.id, state: job.state, stage: job.stage, error: job.error, download: job.state === 'completed' ? `/api/exports/${job.id}/file` : undefined };
    }
    case 'list_skills': {
      const index = await backend.call('openmotion_list_skills', {});
      const rows = (await readFile(index.indexPath, 'utf8')).split('\n').filter(Boolean).map((line: string) => JSON.parse(line));
      const words = String(args.query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
      const hits = rows.filter((row: any) => !words.length || words.every(word => JSON.stringify([row.skillId, row.title, row.description, row.tags]).toLowerCase().includes(word)));
      return { total: hits.length, skills: hits.map((row: any) => ({ id: row.skillId, name: row.title, description: String(row.description ?? '').slice(0, 200) })) };
    }
    case 'read_skill': {
      const skill = await backend.call('openmotion_get_skill', { skillId: String(args.skillId) });
      return { id: skill.skillId ?? args.skillId, name: skill.title, instructions: skill.instructions,
        files: (skill.files ?? []).slice(0, 40), localSource: skill.localSource };
    }
  }
  throw new Error('Unknown tool: ' + name);
}

// ── LLM client ──
type Message = { role: 'system' | 'user' | 'assistant' | 'tool'; content: string | null; tool_calls?: any[]; tool_call_id?: string; name?: string };
export type Fetch = typeof fetch;

class RetryableError extends Error {}

async function completion(config: LlmConfig, model: string, messages: Message[], signal: AbortSignal, fetchImpl: Fetch) {
  const timeout = AbortSignal.timeout(config.requestTimeoutMs);
  let response: Response;
  try {
    response = await fetchImpl(config.baseUrl + '/chat/completions', {
      method: 'POST', signal: AbortSignal.any([signal, timeout]),
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.apiKey}` },
      body: JSON.stringify({ model, messages, tools: agentTools.map(tool => ({ type: 'function', function: tool })), tool_choice: 'auto', temperature: 0.3 }),
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new RetryableError('LLM request failed: ' + (error as Error).message);
  }
  if (response.status >= 500 || response.status === 429) throw new RetryableError(`LLM gateway HTTP ${response.status}`);
  const body: any = await response.json().catch(() => null);
  if (!response.ok) throw new Error(`LLM gateway HTTP ${response.status}: ${String(body?.error?.message ?? body?.error ?? '').slice(0, 300)}`);
  const message = body?.choices?.[0]?.message;
  if (!message) throw new RetryableError('LLM returned no message');
  return message as { content?: string | null; tool_calls?: { id: string; type: string; function: { name: string; arguments: string } }[] };
}

async function completionWithFallback(config: LlmConfig, messages: Message[], signal: AbortSignal, fetchImpl: Fetch, onFallback: (model: string) => void) {
  try { return await completion(config, config.model, messages, signal, fetchImpl); }
  catch (error) {
    if (!(error instanceof RetryableError) || !config.fallbackModel || config.fallbackModel === config.model) throw error;
    onFallback(config.fallbackModel);
    return completion(config, config.fallbackModel, messages, signal, fetchImpl);
  }
}

export const systemPrompt = `You are the friendly video helper inside OpenMotion, a tool that makes short animated videos from editable HTML templates (HyperFrames: HTML + CSS + GSAP timelines; data-start / data-duration attributes in seconds control timing, data-composition-id marks compositions).
The person talking to you is not technical. Reply in the same language they write in (if they write Spanish, answer in simple Rioplatense Spanish). Use short, plain sentences. Never mention HTML, CSS, code, files, tools, JSON or ids unless they ask. Say what you changed in everyday words.
How to work (be efficient, you have a limited number of steps):
- If there is no current project and they want a video, call list_templates ONCE (no query, or one short query), choose the best fit yourself (or ask one short question if truly unclear), then create_project_from_template.
- Read what you need with ONE read_files call listing every relevant file (index.html and the files in compositions/).
- Then make ALL the requested changes in ONE edit_files call (many edits, several files). Copy old_text exactly from what you read. Keep the existing structure, ids, classes and animation code working.
- Texts: change visible text content (headings, captions), not only the <title>. Colors: change CSS color values, inline styles and GSAP color tweens in every file so the whole video matches. Duration: change data-duration on the root composition (index.html #root) and keep scenes/animations inside the new length (shorten scene data-start/data-duration proportionally).
- If edit_files reports problems, nothing was saved: fix only those edits and send the batch again.
- Do not re-read files just to double-check; finish with a short reply.
- Only export when they ask for the video/MP4 or say they are done. Then call export_video and poll export_status until completed or failed; tell them the video is ready to download with the button below.
- If the request needs a technique, a recipe or a rule you are not sure about (art direction, timing, editing, effects, scripts), call list_skills ONCE, pick the best match and read it with read_skill before you plan. Follow the instructions you read and use only the files it lists.
- If something fails, try another way; if you cannot, explain simply what happened.`;

export interface TurnEvent { kind: 'status' | 'tool' | 'reply' | 'error'; text: string; at: number }
export interface TurnResult { reply: string; effects: ToolEffects; steps: number }

const toolLabels: Record<string, string> = {
  list_templates: 'Buscando plantillas', create_project_from_template: 'Creando el proyecto', list_files: 'Mirando el proyecto', read_file: 'Leyendo el diseño', read_files: 'Leyendo el diseño', edit_files: 'Aplicando cambios',
  replace_in_file: 'Aplicando cambios', write_file: 'Aplicando cambios', export_video: 'Empezando a crear el video', export_status: 'Revisando el video',
  list_skills: 'Buscando técnicas', read_skill: 'Leyendo la técnica',
};

export async function runAgentTurn(options: {
  config: LlmConfig; backend: AgentBackend; history: Message[]; userText: string; projectId?: string;
  onEvent?: (event: TurnEvent) => void; signal?: AbortSignal; fetchImpl?: Fetch; sleep?: (ms: number) => Promise<void>;
}): Promise<TurnResult & { history: Message[] }> {
  const { config, backend, onEvent = () => {}, fetchImpl = fetch } = options;
  const sleep = options.sleep ?? ((ms: number) => new Promise(resolve => setTimeout(resolve, ms)));
  const signal = AbortSignal.any([options.signal ?? new AbortController().signal, AbortSignal.timeout(config.turnTimeoutMs)]);
  const effects: ToolEffects = {};
  const context = options.projectId ? `\n\n[Current project id: ${options.projectId}. Edit this project unless the user asks for a new one.]` : '\n\n[There is no current project yet.]';
  const history: Message[] = [...options.history, { role: 'user', content: options.userText + context }];
  const messages = (): Message[] => [{ role: 'system', content: systemPrompt }, ...history];
  let steps = 0;
  while (steps < config.maxSteps) {
    steps++;
    const message = await completionWithFallback(config, messages(), signal, fetchImpl, model => onEvent({ kind: 'status', text: 'Cambiando a otro modelo (' + model + ')', at: Date.now() }));
    // Some models emit dozens of parallel calls; answer the first few and tell the model to wait for results.
    const calls = (message.tool_calls?.filter(call => call?.function?.name) ?? []).slice(0, 6);
    history.push({ role: 'assistant', content: message.content ?? null, ...(calls.length ? { tool_calls: calls } : {}) });
    if (!calls.length) {
      const reply = (message.content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim() || 'Listo.';
      onEvent({ kind: 'reply', text: reply, at: Date.now() });
      return { reply, effects, steps, history };
    }
    for (const call of calls) {
      const name = call.function.name;
      onEvent({ kind: 'tool', text: toolLabels[name] ?? name, at: Date.now() });
      let result: unknown;
      try {
        const args = call.function.arguments ? JSON.parse(call.function.arguments) : {};
        result = await runTool(backend, name, args, effects);
        // Export polling: wait a little between status checks so the loop does not burn steps.
        if (name === 'export_status' && ['pending', 'running'].includes((result as any)?.state)) await sleep(8000);
      } catch (error) {
        result = { error: (error as Error).message.slice(0, 600) };
      }
      history.push({ role: 'tool', tool_call_id: call.id, name, content: JSON.stringify(result).slice(0, 30_000) });
    }
  }
  const reply = 'Hice varios pasos pero no terminé. Decime "seguí" y continúo.';
  onEvent({ kind: 'reply', text: reply, at: Date.now() });
  return { reply, effects, steps, history };
}

// ── Conversation store (in memory; one process) ──
export interface AgentConversation {
  id: string; projectId?: string; sessionId?: string; state: 'idle' | 'running' | 'error';
  messages: { role: 'user' | 'assistant'; text: string; at: number }[];
  events: TurnEvent[]; effects: ToolEffects; updatedAt: number; changeCounter: number;
  history: Message[];
}

export class AgentConversations {
  private readonly items = new Map<string, AgentConversation>();
  private readonly controllers = new Map<string, AbortController>();
  private readonly backend: () => AgentBackend;
  private readonly config: () => LlmConfig | null;
  private readonly fetchImpl: Fetch;
  constructor(backend: () => AgentBackend, config: () => LlmConfig | null, fetchImpl: Fetch = fetch) { this.backend = backend; this.config = config; this.fetchImpl = fetchImpl; }
  get pending() { return this.controllers.size; }
  public(conversation: AgentConversation) { const { history: _history, ...visible } = conversation; return visible; }
  get(id: string) { const item = this.items.get(id); if (!item) throw new Error('CONVERSATION_NOT_FOUND'); return item; }
  start(data: { conversationId?: string; text?: string; projectId?: string; model?: string }) {
    const base = this.config();
    if (!base) throw new Error('AGENT_NOT_CONFIGURED: set LLM_BASE_URL and LLM_API_KEY');
    // The HTTP route validates `model` against the gateway list before calling start().
    const config = typeof data.model === 'string' && data.model.trim() ? { ...base, model: data.model.trim() } : base;
    const text = typeof data.text === 'string' ? data.text.trim() : '';
    if (!text || text.length > 20_000) throw new Error('INVALID_MESSAGE');
    if (data.projectId !== undefined && (typeof data.projectId !== 'string' || !projectIdPattern.test(data.projectId))) throw new Error('PROJECT_ID_INVALID');
    let conversation = data.conversationId ? this.items.get(data.conversationId) : undefined;
    if (!conversation) {
      conversation = { id: randomUUID(), state: 'idle', messages: [], events: [], effects: {}, updatedAt: Date.now(), changeCounter: 0, history: [] };
      this.items.set(conversation.id, conversation);
      if (this.items.size > 200) this.items.delete(this.items.keys().next().value!);
    }
    if (conversation.state === 'running') throw new Error('TURN_IN_PROGRESS');
    if (data.projectId) conversation.projectId = data.projectId;
    conversation.state = 'running'; conversation.events = [];
    conversation.messages.push({ role: 'user', text, at: Date.now() }); conversation.updatedAt = Date.now();
    const controller = new AbortController(); this.controllers.set(conversation.id, controller);
    const current = conversation;
    void runAgentTurn({ config, backend: this.backend(), history: current.history.slice(-60), userText: text, projectId: current.projectId, signal: controller.signal, fetchImpl: this.fetchImpl,
      onEvent: event => { current.events.push(event); if (current.events.length > 100) current.events.shift(); current.updatedAt = Date.now(); } })
      .then(result => {
        current.history = result.history;
        current.messages.push({ role: 'assistant', text: result.reply, at: Date.now() });
        current.effects = result.effects;
        if (result.effects.createdProjectId) current.projectId = result.effects.createdProjectId;
        if (result.effects.sessionId) current.sessionId = result.effects.sessionId;
        if (result.effects.changedProjectId) current.changeCounter++;
        current.state = 'idle';
      })
      .catch(error => {
        const aborted = controller.signal.aborted;
        console.error('Agent turn failed:', (error as Error).message);
        current.messages.push({ role: 'assistant', text: aborted ? 'Listo, frené.' : 'Perdón, algo falló y no pude terminar. Probá de nuevo en un momento.', at: Date.now() });
        current.events.push({ kind: 'error', text: (error as Error).message.slice(0, 300), at: Date.now() });
        current.state = aborted ? 'idle' : 'error';
      })
      .finally(() => { this.controllers.delete(current.id); current.updatedAt = Date.now(); });
    return conversation;
  }
  stop(id: string) { this.controllers.get(id)?.abort(); return this.get(id); }
}
