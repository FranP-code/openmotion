export interface PresignedTicketPayload {
  uploadId?: string;
  ticketId?: string;
  uploadUrl?: string;
  method?: string;
  headers?: Record<string, string>;
  expiresAt?: string;
  mode?: "single" | "multipart";
  partSize?: number;
  totalParts?: number;
  instantCommitted?: boolean;
  projectPath?: string;
  sha256?: string;
  error?: string;
  code?: string;
  applied?: boolean;
}

export interface MultipartPartsPayload {
  uploadId?: string;
  partSize?: number;
  totalParts?: number;
  expiresAt?: string;
  uploadedParts?: Array<{ partNumber: number; etag: string; size?: number }>;
  urls?: Array<{ partNumber: number; uploadUrl: string; sizeBytes: number }>;
  error?: string;
}

export interface ConfirmUploadPayload {
  uploadId?: string;
  jobId?: string | null;
  state?: string;
  replayed?: boolean;
  error?: string;
  code?: string;
  applied?: boolean;
  result?: {
    projectPath?: string;
    sha256?: string;
    error?: string;
  } | null;
}

export interface SavedMultipartSession {
  uploadId: string;
  targetPath: string;
  partSize: number;
  totalParts: number;
  expiresAt: string;
}
