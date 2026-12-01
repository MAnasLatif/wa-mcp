import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (name: string) => readFileSync(new URL(`../${name}`, import.meta.url), "utf8");

describe("files for running the published image", () => {
  it("shows compose.yaml in the README exactly, so that a copy from the guide works", () => {
    expect(read("README.md")).toContain(`\`\`\`yaml\n${read("compose.yaml")}\`\`\``);
  });

  it("runs the published image in compose.yaml, which needs no source code", () => {
    const compose = read("compose.yaml");

    expect(compose).toMatch(/^ {4}image: \$\{IMAGE:-ghcr\.io\/manaslatif\/wa-mcp:latest\}$/m);
    expect(compose).not.toMatch(/^\s*(build|extends|profiles):/m);
  });

  it("names every setting of the Compose files in .env.example", () => {
    const example = read(".env.example");
    const settings = ["compose.yaml", "compose.dev.yaml", "compose.tunnel.yaml"].flatMap((name) =>
      [...read(name).matchAll(/(?<!\$)\$\{(\w+)/g)].map((match) => match[1]),
    );

    for (const setting of new Set(settings)) {
      expect(example).toMatch(new RegExp(`^${setting}=`, "m"));
    }
  });
});
