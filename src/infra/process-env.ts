const read = (name: string) => (): string | undefined => process.env[name];

/** Environment registry for server entry points. Every member reads the process at call time. */
export const serverEnv = {
  /** The live environment, for subprocess inheritance and schema-validated configuration. */
  all: (): NodeJS.ProcessEnv => process.env,
  names: (): string[] => Object.keys(process.env),
  path: read("PATH"),
  motionPublicBasePath: read("MOTION_PUBLIC_BASE_PATH"),
  kubernetesServiceHost: read("KUBERNETES_SERVICE_HOST"),
  kubernetesServicePortHttps: read("KUBERNETES_SERVICE_PORT_HTTPS"),
  renderRole: read("R1_ROLE"),
  renderHealthProbe: read("R1_HEALTH_PROBE"),
  renderAttemptId: read("R1_ATTEMPT_ID"),
  renderDeadlineUnixMs: read("R1_DEADLINE_UNIX_MS"),
  renderClientCertPem: read("R1_CLIENT_CERT_PEM"),
  renderInputIdentity: read("R1_INPUT_IDENTITY"),
  renderGateTargets: read("R1_GATE_TARGETS"),
};
