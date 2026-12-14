import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isHardenedPublicIp,
  validatePublicImportUrl,
} from "../../src/services/asset-library-service.ts";

describe("SSRF URL & Hardened Public IP Validation", () => {
  it("blocks non-HTTPS schemes, credentials, non-443 ports, cluster hosts, and private/IMDS/IPv6 addresses", () => {
    const blockedUrls = [
      "http://example.com/video.mp4",
      "file:///etc/passwd",
      "ftp://example.com/file.mp4",
      "https://user:pass@example.com/a.png",
      "https://example.com:8443/a.png",
      "https://localhost/a.png",
      "https://sub.localhost/a.png",
      "https://service.local/a.png",
      "https://db.internal/a.png",
      "https://postgres.openmotion.svc.cluster.local/a.png",
      "https://redis/a.png",
      "https://127.0.0.1/a.png",
      "https://10.0.0.1/a.png",
      "https://172.16.0.1/a.png",
      "https://192.168.1.1/a.png",
      "https://169.254.169.254/latest/meta-data/",
      "https://100.64.0.1/a.png",
      "https://198.18.0.1/a.png",
      "https://198.51.100.10/a.png",
      "https://203.0.113.5/a.png",
      "https://[::1]/a.png",
      "https://[fc00::1]/a.png",
      "https://[fe80::1]/a.png",
      "https://[::ffff:127.0.0.1]/a.png",
      "https://[::ffff:169.254.169.254]/a.png",
      // Trailing-dot FQDN SSRF bypass attempts:
      "https://localhost./secret",
      "https://sub.localhost./secret",
      "https://metadata.google.internal./computeMetadata/v1/",
      "https://postgres.openmotion.svc.cluster.local./a.png",
      "https://service.local./a.png",
      "https://redis./a.png",
    ];

    for (const candidate of blockedUrls) {
      assert.throws(
        () => validatePublicImportUrl(candidate),
        { code: "SSRF_BLOCKED" },
        `Expected SSRF_BLOCKED for ${candidate}`,
      );
    }

    assert.equal(isHardenedPublicIp("::ffff:127.0.0.1"), false);
    assert.equal(isHardenedPublicIp("198.51.100.1"), false);
    assert.equal(isHardenedPublicIp("203.0.113.1"), false);
    assert.equal(isHardenedPublicIp("192.88.99.1"), false);
    assert.equal(isHardenedPublicIp("93.184.216.34"), true);
    assert.equal(
      validatePublicImportUrl("https://cdn.example.com/media/hero.png#frag"),
      "https://cdn.example.com/media/hero.png",
    );
  });
});
