import type { UserConfig } from "@commitlint/types";

const configuration: UserConfig = {
  extends: ["@commitlint/config-conventional"],
  rules: {
    "scope-empty": [2, "never"],
    "scope-enum": [
      2,
      "always",
      [
        "accounts",
        "auth",
        "ci",
        "config",
        "deploy",
        "deps",
        "docs",
        "media",
        "repo",
        "srs",
        "storage",
        "tools",
        "webhooks",
      ],
    ],
    "references-empty": [2, "never"],
  },
  helpUrl: "https://github.com/MAnasLatif/wa-mcp/blob/main/CONTRIBUTING.md#commit-messages",
};

export default configuration;
