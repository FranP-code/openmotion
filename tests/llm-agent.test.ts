import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fixture } from './fixtures.ts';
import { Phase1Service } from '../phase1.ts';
import { pluginRoot } from '../hyperframes.ts';
import { AgentConversations, llmConfig, resolveScoped, runAgentTurn, runTool, type AgentBackend, type LlmConfig } from '../gateway/llm-agent.ts';
import { allowedHost } from '../server.ts';

const config: LlmConfig = { baseUrl: 'http://llm.test/v1', apiKey: 'test-key', model: 'primary', fallbackModel: 'backup', maxSteps: 25, turnTimeoutMs: 30_000, requestTimeoutMs: 5_000 };

// A scripted OpenAI-compatible endpoint: each entry answers one /chat/completions call.
function scriptedLlm(script: ((body: any) => any)[]) {
  const calls: any[] = [];
  const fetchImpl = (async (url: string, init: any) => {
    const body = JSON.parse(init.body); calls.push({ url, body, auth: init.headers.Authorization });
    const step = script.shift();
    if (!step) throw new Error('script exhausted');
    const value = step(body);
    if (value instanceof Response) return value;
    return new Response(JSON.stringify({ choices: [{ message: value }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return { fetchImpl, calls };
}
const toolCall = (name: string, args: unknown, id = name + Math.random()) => ({ content: null, tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });

test('resolveScoped keeps every path inside the project directory', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'agent-scope-'));
  const outside = await mkdtemp(path.join(tmpdir(), 'agent-outside-'));
  try {
    await mkdir(path.join(root, 'compositions'));
    await writeFile(path.join(root, 'index.html'), 'x');
    await symlink(outside, path.join(root, 'escape'));
    assert.equal(await resolveScoped(root, 'index.html'), path.join(await realpath(root), 'index.html'));
    assert.ok((await resolveScoped(root, './compositions/new.html')).endsWith(path.join('compositions', 'new.html')));
    for (const bad of ['../secret', 'a/../../b', '/etc/passwd', 'C:/x', 'a\\b', '.env', 'compositions/.hidden', '', 'escape/file.txt', 'escape']) {
      await assert.rejects(resolveScoped(root, bad), /PATH_/, bad);
    }
  } finally { await rm(root, { recursive: true, force: true }); await rm(outside, { recursive: true, force: true }); }
});

test('llmConfig needs base URL and key and applies defaults', () => {
  assert.equal(llmConfig({}), null);
  const value = llmConfig({ LLM_BASE_URL: 'http://litellm:4000/v1/', LLM_API_KEY: 'k' })!;
  assert.equal(value.baseUrl, 'http://litellm:4000/v1');
  assert.equal(value.model, 'minimax/MiniMax-M3');
  assert.equal(value.fallbackModel, 'go/deepseek-v4.1-flash');
  assert.equal(value.maxSteps, 30);
});

test('allowedHost accepts loopback and ALLOWED_HOSTS entries only', () => {
  const env = { ALLOWED_HOSTS: 'motion.pessano.dev, 192.168.0.10:8096' };
  assert.ok(allowedHost('localhost:8096', env));
  assert.ok(allowedHost('127.0.0.1', env));
  assert.ok(allowedHost('motion.pessano.dev', env));
  assert.ok(allowedHost('192.168.0.10:8096', env));
  assert.ok(!allowedHost('192.168.0.10:9999', env));
  assert.ok(!allowedHost('evil.example', env));
  assert.ok(!allowedHost('motion.pessano.dev', {}));
});

test('tool loop: creates a project from a template, edits a text and replies', () => fixture(async store => {
  const service = new Phase1Service(store, pluginRoot, { origin: () => 'http://localhost:4173', nativeUrl: () => undefined, openProject: async () => {}, mutation: async task => task(), cancel: async () => {} });
  const backend: AgentBackend = { call: (name, args) => service.call(name, args), projectDirectory: id => store.projectDirectoryFor(id) };
  let projectId = '';
  const { fetchImpl, calls } = scriptedLlm([
    () => toolCall('create_project_from_template', { templateId: 'product-promo', title: 'Promo de Ana', requirements: 'Poné mi nombre' }),
    body => { projectId = JSON.parse(body.messages.at(-1).content).projectId; return toolCall('read_file', { projectId, path: 'index.html' }); },
    body => {
      const content: string = JSON.parse(body.messages.at(-1).content).files[0].content;
      assert.match(content, /<title>Product Promo<\/title>/);
      return toolCall('replace_in_file', { projectId, path: 'index.html', old_text: '<title>Product Promo</title>', new_text: '<title>Promo de Ana</title>' });
    },
    body => { assert.equal(JSON.parse(body.messages.at(-1).content).saved, true); return toolCall('read_file', { projectId, path: '../../projects.json' }); },
    body => { assert.match(JSON.parse(body.messages.at(-1).content).files[0].error, /PATH_OUTSIDE_PROJECT/); return { content: '<think>ok</think>¡Listo! Puse tu nombre.' }; },
  ]);
  const events: string[] = [];
  const result = await runAgentTurn({ config, backend, history: [], userText: 'Poné mi nombre: Ana', fetchImpl, onEvent: event => events.push(event.kind) });
  assert.equal(result.reply, '¡Listo! Puse tu nombre.');
  assert.equal(result.steps, 5);
  assert.equal(result.effects.createdProjectId, projectId);
  assert.equal(calls[0].auth, 'Bearer test-key');
  assert.equal(calls[0].url, 'http://llm.test/v1/chat/completions');
  assert.equal(calls[0].body.model, 'primary');
  assert.ok(calls[0].body.tools.some((tool: any) => tool.function.name === 'edit_files'));
  assert.equal(calls[0].body.messages[0].role, 'system');
  assert.ok(events.includes('reply'));
  const saved = await readFile(path.join(store.projectDirectoryFor(projectId), 'index.html'), 'utf8');
  assert.match(saved, /<title>Promo de Ana<\/title>/);
  const detail = await service.call('openmotion_get_project', { projectId });
  assert.ok(detail.currentVersionNumber >= 2, 'edit recorded a new content version');
}));

test('tool loop falls back to the secondary model on a 5xx and stops at the step limit', async () => {
  const backend: AgentBackend = { call: async () => ({}), projectDirectory: () => tmpdir() };
  const { fetchImpl, calls } = scriptedLlm([
    () => new Response('{"error":"down"}', { status: 502 }),
    () => ({ content: 'hola' }),
  ]);
  const statuses: string[] = [];
  const result = await runAgentTurn({ config, backend, history: [], userText: 'hola', fetchImpl, onEvent: event => statuses.push(event.text) });
  assert.equal(result.reply, 'hola');
  assert.deepEqual(calls.map(call => call.body.model), ['primary', 'backup']);
  assert.ok(statuses.some(text => text.includes('backup')));

  const loop = scriptedLlm(Array.from({ length: 3 }, () => () => toolCall('list_files', { projectId: 'not-valid' })));
  const limited = await runAgentTurn({ config: { ...config, maxSteps: 3 }, backend, history: [], userText: 'x', fetchImpl: loop.fetchImpl });
  assert.equal(limited.steps, 3);
  assert.match(limited.reply, /seguí/);
});

test('a 4xx from the gateway is not retried on the fallback model', async () => {
  const backend: AgentBackend = { call: async () => ({}), projectDirectory: () => tmpdir() };
  const { fetchImpl, calls } = scriptedLlm([() => new Response('{"error":{"message":"bad key"}}', { status: 401 })]);
  await assert.rejects(runAgentTurn({ config, backend, history: [], userText: 'x', fetchImpl }), /401: bad key/);
  assert.equal(calls.length, 1);
});

test('replace_in_file refuses ambiguous or missing snippets without saving', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'agent-edit-'));
  try {
    await writeFile(path.join(root, 'index.html'), '<p>a</p><p>a</p>');
    const saves: any[] = [];
    const backend: AgentBackend = { projectDirectory: () => root, call: async (name, args) => { if (name === 'openmotion_edit_project') saves.push(args); return { revision: 'r', currentVersionId: 'v', sessionId: 's', version: { versionNumber: 2 } }; } };
    const id = '11111111-2222-3333-4444-555555555555';
    await assert.rejects(runTool(backend, 'replace_in_file', { projectId: id, path: 'index.html', old_text: '<p>a</p>', new_text: 'b' }, {}), /occurs 2 times/);
    await assert.rejects(runTool(backend, 'replace_in_file', { projectId: id, path: 'index.html', old_text: 'zzz', new_text: 'b' }, {}), /not found/);
    assert.equal(saves.length, 0);
    await runTool(backend, 'replace_in_file', { projectId: id, path: 'index.html', old_text: '<p>a</p>', new_text: '<p>$&b</p>', replace_all: true }, {});
    assert.equal(saves[0].files[0].content, '<p>$&b</p><p>$&b</p>');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('conversation store runs a turn in the background and exposes the reply', async () => {
  const { fetchImpl } = scriptedLlm([() => ({ content: 'Hola, ¿qué video querés?' })]);
  const chats = new AgentConversations(() => ({ call: async () => ({}), projectDirectory: () => tmpdir() }), () => config, fetchImpl);
  const started = chats.start({ text: 'hola' });
  assert.equal(started.state, 'running');
  assert.throws(() => chats.start({ conversationId: started.id, text: 'otra' }), /TURN_IN_PROGRESS/);
  for (let i = 0; i < 50 && chats.get(started.id).state === 'running'; i++) await new Promise(resolve => setTimeout(resolve, 10));
  const done = chats.public(chats.get(started.id));
  assert.equal(done.state, 'idle');
  assert.equal(done.messages.at(-1)!.text, 'Hola, ¿qué video querés?');
  assert.ok(!('history' in done));
  assert.throws(() => new AgentConversations(() => ({ call: async () => ({}), projectDirectory: () => '' }), () => null).start({ text: 'x' }), /AGENT_NOT_CONFIGURED/);
});

test('edit_files applies a multi-file batch as one save, or nothing when any edit fails', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'agent-batch-'));
  try {
    await mkdir(path.join(root, 'compositions'));
    await writeFile(path.join(root, 'index.html'), '<h1>Hola</h1><div data-duration="20">');
    await writeFile(path.join(root, 'compositions', 'a.html'), 'color: #000; color: #000;');
    const saves: any[] = [];
    const backend: AgentBackend = { projectDirectory: () => root, call: async (name, args) => { if (name === 'openmotion_edit_project') saves.push(args); return { revision: 'r', currentVersionId: 'v', sessionId: 's', version: { versionNumber: 2 } }; } };
    const id = '11111111-2222-3333-4444-555555555555';
    await assert.rejects(runTool(backend, 'edit_files', { projectId: id, edits: [
      { path: 'index.html', old_text: 'Hola', new_text: 'Marta' },
      { path: 'index.html', old_text: 'missing', new_text: 'x' },
      { path: '../escape.html', old_text: 'a', new_text: 'b' },
    ] }, {}), (error: Error) => /Nothing saved/.test(error.message) && /edit 2/.test(error.message) && /edit 3: PATH_OUTSIDE_PROJECT/.test(error.message));
    assert.equal(saves.length, 0);
    const effects: any = {};
    const result: any = await runTool(backend, 'edit_files', { projectId: id, edits: [
      { path: 'index.html', old_text: 'Hola', new_text: 'Marta' },
      { path: 'index.html', old_text: 'data-duration="20"', new_text: 'data-duration="10"' },
      { path: 'compositions/a.html', old_text: '#000', new_text: '#ff69b4', replace_all: true },
    ] }, effects);
    assert.equal(saves.length, 1);
    assert.deepEqual(result.files.sort(), ['compositions/a.html', 'index.html']);
    const byPath = Object.fromEntries(saves[0].files.map((file: any) => [file.path, file.content]));
    assert.equal(byPath['index.html'], '<h1>Marta</h1><div data-duration="10">');
    assert.equal(byPath['compositions/a.html'], 'color: #ff69b4; color: #ff69b4;');
    assert.equal(effects.changedProjectId, id);
    const read: any = await runTool(backend, 'read_files', { projectId: id, paths: ['index.html', 'compositions/a.html', '../x'] }, {});
    assert.equal(read.files.length, 3);
    assert.match(read.files[2].error, /PATH_OUTSIDE_PROJECT/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('list_templates offers only copyable templates and create runs once per turn', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'agent-templates-'));
  try {
    const indexPath = path.join(dir, 'index.jsonl');
    await writeFile(indexPath, [
      { templateId: 'motion-guide-only', name: 'Guide', kind: 'prism' },
      { templateId: 'motion-editable', name: 'Cakes promo', kind: 'prism' },
      { templateId: 'product-promo', name: 'Product Promo', kind: 'builtin' },
    ].map(row => JSON.stringify(row)).join('\n') + '\n');
    const creates: any[] = [];
    const backend: AgentBackend = {
      projectDirectory: () => dir,
      editableTemplate: async id => id === 'motion-editable',
      call: async (name, args) => {
        if (name === 'openmotion_list_templates') return { indexPath };
        if (name === 'openmotion_create_project') {
          if (args.templateId === 'motion-guide-only') throw new Error('TEMPLATE_NOT_COPYABLE: 请在 Studio 选择可编辑原生模板');
          creates.push(args); return { projectId: '11111111-2222-3333-4444-555555555555', sessionId: 's' };
        }
        return {};
      },
    };
    const listed: any = await runTool(backend, 'list_templates', {}, {});
    assert.deepEqual(listed.templates.map((row: any) => row.id), ['product-promo', 'motion-editable']);
    const effects: any = {};
    await assert.rejects(runTool(backend, 'create_project_from_template', { templateId: 'motion-guide-only', title: 't', requirements: 'r' }, effects), /cannot be used.*list_templates/);
    const first: any = await runTool(backend, 'create_project_from_template', { templateId: 'product-promo', title: 't', requirements: 'r' }, effects);
    const second: any = await runTool(backend, 'create_project_from_template', { templateId: 'product-promo', title: 't', requirements: 'r' }, effects);
    assert.equal(creates.length, 1);
    assert.equal(second.projectId, first.projectId);
    assert.equal(second.alreadyCreated, true);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('list_skills filters by words and read_skill returns the instructions', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'agent-skills-'));
  try {
    const indexPath = path.join(dir, 'skills.jsonl');
    await writeFile(indexPath, [
      { skillId: 'engineering__ffmpeg', title: 'ffmpeg', description: 'Video and audio processing with FFmpeg', tags: ['external'] },
      { skillId: 'openmotion-ad-script', title: 'Ad Script', description: 'Write a short product video script', tags: ['Product ads'] },
    ].map(row => JSON.stringify(row)).join('\n') + '\n');
    const backend: AgentBackend = {
      projectDirectory: () => dir,
      call: async (name, args) => {
        if (name === 'openmotion_list_skills') return { indexPath };
        if (name === 'openmotion_get_skill') return { skillId: args.skillId, title: 'ffmpeg', instructions: '# Cut and trim', files: ['SKILL.md', 'references/presets.md'], localSource: '/skills/ffmpeg' };
        return {};
      },
    };
    const all: any = await runTool(backend, 'list_skills', {}, {});
    assert.equal(all.total, 2);
    assert.deepEqual(all.skills.map((row: any) => row.id), ['engineering__ffmpeg', 'openmotion-ad-script']);
    const filtered: any = await runTool(backend, 'list_skills', { query: 'script' }, {});
    assert.equal(filtered.total, 1);
    assert.equal(filtered.skills[0].id, 'openmotion-ad-script');
    const read: any = await runTool(backend, 'read_skill', { skillId: 'engineering__ffmpeg' }, {});
    assert.equal(read.instructions, '# Cut and trim');
    assert.deepEqual(read.files, ['SKILL.md', 'references/presets.md']);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
