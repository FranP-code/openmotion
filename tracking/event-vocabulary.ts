export const oneTapErrorCodes = [
  "INVALID_ID_TOKEN",
  "CHALLENGE_INVALID",
  "ORIGIN_NOT_ALLOWED",
  "ACCOUNT_BANNED",
  "ACCOUNT_FROZEN",
  "EMAIL_DOMAIN_BLOCKED",
  "LINK_CONFIRM_REQUIRED",
  "NETWORK_TIMEOUT",
  "AUTH_UNAVAILABLE",
  "ONE_TAP_UNAVAILABLE",
  "UNKNOWN",
] as const;
// Application pages that report their own views and clicks. The template library keeps page_name=studio.
export const pages = [
  "home",
  "studio",
  "skills",
  "brand_kit",
  "mcp",
  "assets",
  "settings",
  "projects",
  "explore",
  "creative_studio",
  "api",
  "model_overview",
  "model_hub",
] as const;
// Settings sections as routed in the workspace; providers and Agents are named by their built-in ids only.
export const settingsSection = [
  "account",
  "subscription",
  "providers",
  "models",
  "local",
  "general",
  "appearance",
  "privacy",
  "about",
  "help",
  "mcp",
  "brand-kit",
] as const;
