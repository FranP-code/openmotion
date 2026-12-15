import { Readable } from "node:stream";
import { createHash } from "node:crypto";
import type { ApiEventBusPort } from "../../src/entrypoints/api.ts";
import type { RenderWorkerHealth } from "../../src/contracts/events.ts";
import type {
  HeadObjectResult,
  ObjectStreamResult,
  PresignGetOptions,
  PresignPutOptions,
  StoragePort,
} from "../../src/contracts/storage.ts";
export class InMemoryStorage implements StoragePort {
  readonly objects = new Map<string, { body: Buffer; contentType: string }>();

  async putObject(
    key: string,
    body: Buffer | Uint8Array | Readable | string,
    contentType: string,
  ): Promise<void> {
    let buf: Buffer;
    if (Buffer.isBuffer(body)) {
      buf = Buffer.from(body);
    } else if (typeof body === "string") {
      buf = Buffer.from(body, "utf8");
    } else if (body instanceof Uint8Array) {
      buf = Buffer.from(body);
    } else {
      const chunks: Buffer[] = [];
      for await (const chunk of body) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
      }
      buf = Buffer.concat(chunks);
    }
    this.objects.set(key, { body: buf, contentType });
  }

  async putBlobIfAbsent(
    key: string,
    body: Buffer,
    contentType: string,
  ): Promise<{ uploaded: boolean }> {
    if (this.objects.has(key)) return { uploaded: false };
    this.objects.set(key, { body: Buffer.from(body), contentType });
    return { uploaded: true };
  }

  async getObjectBuffer(key: string): Promise<Buffer> {
    const found = this.objects.get(key);
    if (!found) throw new Error(`NoSuchKey: ${key}`);
    return Buffer.from(found.body);
  }

  async getObjectStream(key: string): Promise<ObjectStreamResult> {
    const buf = await this.getObjectBuffer(key);
    return { stream: Readable.from([buf]), contentLength: buf.byteLength };
  }

  async headObject(key: string): Promise<HeadObjectResult | null> {
    const found = this.objects.get(key);
    if (!found) return null;
    const sha = createHash("sha256").update(found.body).digest("hex");
    return {
      contentLength: found.body.byteLength,
      contentType: found.contentType,
      etag: `"${sha}"`,
    };
  }

  async deleteObject(key: string): Promise<void> {
    this.objects.delete(key);
  }

  async deletePrefix(prefix: string): Promise<number> {
    let count = 0;
    for (const key of this.objects.keys()) {
      if (key.startsWith(prefix)) {
        this.objects.delete(key);
        count++;
      }
    }
    return count;
  }

  async presignPut(key: string, _opts: PresignPutOptions): Promise<string> {
    return `https://s3.local.test/${encodeURIComponent(key)}?sig=put`;
  }

  async presignGet(key: string, opts?: PresignGetOptions): Promise<string> {
    const query = opts?.responseContentType
      ? `&ct=${encodeURIComponent(opts.responseContentType)}`
      : "";
    return `https://s3.local.test/${encodeURIComponent(key)}?sig=get${query}`;
  }

  async ensureBucketAndCors(): Promise<void> {}
}

export class InMemoryEventBus implements ApiEventBusPort {
  readonly published: Array<{ channel: string; payload: unknown }> = [];
  workersHealth: RenderWorkerHealth[] = [
    {
      workerId: "render-worker-1",
      ffmpeg: true,
      ffprobe: true,
      chromium: true,
      concurrency: 2,
      activeJobs: 0,
      updatedAt: Date.now(),
    },
  ];
  healthy = true;
  private readonly channels = new Map<string, Set<(payload: unknown, ch: string) => void>>();

  async publish(channel: string, payload: unknown): Promise<number> {
    this.published.push({ channel, payload });
    const listeners = this.channels.get(channel);
    if (!listeners) return 0;
    for (const listener of listeners) listener(payload, channel);
    return listeners.size;
  }

  async subscribe(
    channel: string,
    listener: (payload: unknown, channel: string) => void,
  ): Promise<() => Promise<void>> {
    let bucket = this.channels.get(channel);
    if (!bucket) {
      bucket = new Set();
      this.channels.set(channel, bucket);
    }
    bucket.add(listener);
    return async () => {
      bucket?.delete(listener);
    };
  }

  async getRenderWorkersHealth(): Promise<RenderWorkerHealth[]> {
    return this.workersHealth;
  }

  async checkHealth(): Promise<boolean> {
    return this.healthy;
  }
}
