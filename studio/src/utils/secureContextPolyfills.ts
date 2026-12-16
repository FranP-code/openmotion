// crypto.randomUUID exists only in secure contexts (HTTPS or localhost). The Studio is also opened over
// plain HTTP on a LAN address, so provide an RFC 4122 v4 fallback built on getRandomValues, which is
// available in every context.
export function installRandomUUIDFallback(target: { crypto?: Crypto } = globalThis as { crypto?: Crypto }) {
  const cryptoObject = target.crypto;
  if (!cryptoObject || typeof cryptoObject.randomUUID === 'function' || typeof cryptoObject.getRandomValues !== 'function') return false;
  const randomUUID = () => {
    const bytes = cryptoObject.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}` as `${string}-${string}-${string}-${string}-${string}`;
  };
  Object.defineProperty(cryptoObject, 'randomUUID', { value: randomUUID, configurable: true, writable: true });
  return true;
}

installRandomUUIDFallback();
