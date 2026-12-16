import { describe, expect, it } from 'vitest';
import { installRandomUUIDFallback } from './secureContextPolyfills';

describe('installRandomUUIDFallback', () => {
  it('adds a v4 UUID generator when the context lacks randomUUID', () => {
    const fake = { getRandomValues: (array: Uint8Array) => { array.fill(0xab); return array; } } as unknown as Crypto;
    expect(installRandomUUIDFallback({ crypto: fake })).toBe(true);
    const value = fake.randomUUID();
    expect(value).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('keeps a native randomUUID', () => {
    const native = () => '00000000-0000-4000-8000-000000000000';
    const crypto = { randomUUID: native, getRandomValues: () => new Uint8Array(16) } as unknown as Crypto;
    expect(installRandomUUIDFallback({ crypto })).toBe(false);
    expect(crypto.randomUUID).toBe(native);
  });
});
