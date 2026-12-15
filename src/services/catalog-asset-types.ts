import type { BlobMetadata } from "../contracts/storage.ts";

export interface CatalogAssetHead {
  templateId: string;
  path: string;
  sha256: string;
  sizeBytes: number;
  mimeType: string;
  etag: string;
  metadata: BlobMetadata | null;
  isAvailable: boolean;
}

export type ResolvedCatalogAsset =
  | {
      kind: "redirect";
      location: string;
      sha256?: string;
      sizeBytes?: number;
      mimeType: string;
      etag?: string;
      metadata: BlobMetadata | null;
      cacheControl: string;
      vary: string;
    }
  | {
      kind: "inline";
      body: Buffer;
      sha256: string;
      sizeBytes: number;
      mimeType: string;
      etag: string;
      metadata: BlobMetadata | null;
      cacheControl: string;
      vary: string;
      contentDisposition?: string;
    };

export type CatalogHead = CatalogAssetHead | Extract<ResolvedCatalogAsset, { kind: "redirect" }>;

export interface ResolveSourceAssetOptions {
  raw?: boolean;
  stage?: boolean;
  download?: boolean;
  forceRedirect?: boolean;
  locale?: string;
  presignTtlSec?: number;
}
