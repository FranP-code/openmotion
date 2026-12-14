export type StreamableHttpIntegrationTransport = {
  type: "streamable-http";
  url: string;
  auth: {
    mode: "oidc" | "dev";
    oauth2: boolean;
    pat: boolean;
    devBypass?: boolean;
    authorizationServerUrl?: string;
    resourceMetadataUrl?: string;
  };
};

export type StdioIntegrationTransport = {
  type: "stdio";
  command: string;
  args: string[];
  cwd?: string;
  env: Record<string, string>;
};

/**
 * Union transport retained during Wave 2B so existing Studio/web callers continue compiling
 * cleanly while cloud deployments advertise Streamable HTTP `/mcp`.
 */
export type IntegrationTransport = StreamableHttpIntegrationTransport | StdioIntegrationTransport;

export type IntegrationInfo = {
  deployment?: { type: "docker" | "cloud"; containerName?: string };
  templateSource?: "repository" | "hosted" | "cms" | "catalog";
  templateEnvironment?: "dev" | "prod";
  workspaceId?: string;
  gamePlayOrigin?: string;
  name: string;
  version: string;
  previewUrl: string;
  dataDirectory: string;
  transport: IntegrationTransport;
  httpTransport?: {
    type: "streamable-http";
    url: string;
    authScheme: "bearer";
    authRequired: boolean;
  };
  tools: { name: string; description: string }[];
};
