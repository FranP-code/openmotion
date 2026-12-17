import assert from 'node:assert/strict';
import test from 'node:test';
import { allowedPrivateProviderHost, providerOrigin } from '../gateway/network.ts';
import { connectionBaseUrl, managedProvider } from '../gateway/connections.ts';

test('private provider hosts are refused unless the operator allow-lists the exact name', () => {
  delete process.env.ALLOW_PRIVATE_PROVIDER_HOSTS;
  assert.equal(allowedPrivateProviderHost('http://litellm:4000/v1'), false);
  assert.throws(() => connectionBaseUrl('http://litellm:4000/v1'));
  process.env.ALLOW_PRIVATE_PROVIDER_HOSTS = 'litellm';
  assert.equal(allowedPrivateProviderHost('http://litellm:4000/v1'), true);
  assert.equal(allowedPrivateProviderHost('http://other:4000/v1'), false);
  assert.equal(allowedPrivateProviderHost('http://user:pw@litellm:4000/v1'), false);
  assert.equal(connectionBaseUrl('http://litellm:4000/v1/'), 'http://litellm:4000/v1');
  assert.throws(() => providerOrigin('http://litellm:4000'));
  delete process.env.ALLOW_PRIVATE_PROVIDER_HOSTS;
});

test('managed provider needs base URL, key and an allow-listed host', () => {
  delete process.env.ALLOW_PRIVATE_PROVIDER_HOSTS;
  Object.assign(process.env, { LLM_BASE_URL: 'http://litellm:4000/v1', LLM_API_KEY: 'k' });
  assert.equal(managedProvider(), null);
  process.env.ALLOW_PRIVATE_PROVIDER_HOSTS = 'litellm';
  const managed = managedProvider();
  assert.equal(managed?.baseUrl, 'http://litellm:4000/v1');
  assert.deepEqual(managed?.models, ['minimax/MiniMax-M3', 'go/deepseek-v4.1-flash']);
  for (const key of ['LLM_BASE_URL', 'LLM_API_KEY', 'ALLOW_PRIVATE_PROVIDER_HOSTS']) delete process.env[key];
});

test("gateway model list keeps chat ids only", async () => {
  const { listGatewayModels } = await import("../gateway/llm-agent.ts");
  const fetchImpl = (async () => new Response(JSON.stringify({ data: [{ id: "claude/claude-sonnet-5-5" }, { id: "local/nomic-embed-text" }, { id: "go/kimi-k3.1-pro" }] }))) as typeof fetch;
  assert.deepEqual(await listGatewayModels({ baseUrl: "http://t/v1", apiKey: "k-models" }, fetchImpl), ["claude/claude-sonnet-5-5", "go/kimi-k3.1-pro"]);
});
