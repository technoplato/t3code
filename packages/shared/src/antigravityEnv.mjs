export const ANTIGRAVITY_SYNTHETIC_SSH_CONNECTION = "127.0.0.1 0 127.0.0.1 0";

// Shared single source of truth for env vars managed/injected by T3's Antigravity harness.
// Imported by both `antigravityAuthSupport.ts` and `scripts/lib/mac-app-restart.mjs`.
export const ANTIGRAVITY_REMOVED_ENV_KEYS = Object.freeze([
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GOOGLE_CLOUD_PROJECT",
  "GOOGLE_CLOUD_LOCATION",
  "GOOGLE_CLOUD_QUOTA_PROJECT",
  "GOOGLE_GENAI_USE_VERTEXAI",
  "GCLOUD_PROJECT",
  "CLOUDSDK_CORE_PROJECT",
  "AGY_ACP_CCPA_PROJECT",
  "AGY_ACP_ENABLE_OAUTH",
  "GEMINI_HOME",
  "AGY_ACP_FORCE_FILE_STORAGE",
  "AGY_CLI_FORCE_FILE_TOKEN_STORAGE",
  "AGY_CLI_DISABLE_AUTO_UPDATE",
  "BROWSER",
  "PYTHONUNBUFFERED",
  "ELECTRON_RUN_AS_NODE",
  // An inherited pipe whose owner exited makes Electron-as-Node print Crashpad errors to stderr.
  "CHROME_CRASHPAD_PIPE_NAME",
]);

export const ANTIGRAVITY_STRIPPED_ENV_PREFIXES = Object.freeze(["AGY_", "ANTIGRAVITY_"]);

export const ANTIGRAVITY_CA_BUNDLE_CANDIDATES = Object.freeze([
  "/etc/ssl/certs/ca-bundle.crt",
  "/etc/ssl/certs/ca-certificates.crt",
  "/etc/pki/tls/certs/ca-bundle.crt",
  "/etc/ssl/cert.pem",
]);
