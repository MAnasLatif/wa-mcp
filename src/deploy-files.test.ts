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

  it("downloads and releases every file that compose.yaml needs", () => {
    const needed = [...read("compose.yaml").matchAll(/seccomp=([\w.-]+)/g)].map(
      (match) => match[1],
    );
    const readme = read("README.md");
    const release = read(".github/workflows/release.yml");

    expect(needed).toEqual(["chromium-seccomp.json"]);
    for (const file of needed) {
      expect(readme).toContain(`releases/latest/download/${file}`);
      expect(release).toMatch(new RegExp(`gh release create "\\$TAG" [^\\n]*${file}`));
    }
  });

  it("allows Chromium's sandbox only the namespace calls it needs, on top of Docker's default", () => {
    const profile = JSON.parse(read("chromium-seccomp.json")) as {
      defaultAction: string;
      syscalls: { names: string[]; action: string; args?: unknown; includes?: unknown }[];
    };
    const added = profile.syscalls.at(-1);

    expect(profile.defaultAction).toBe("SCMP_ACT_ERRNO");
    expect(added).toMatchObject({
      names: ["chroot", "clone", "unshare"],
      action: "SCMP_ACT_ALLOW",
    });
    expect(added?.args).toBeUndefined();
    expect(added?.includes).toBeUndefined();
    const unconditional = profile.syscalls
      .slice(0, -1)
      .filter((rule) => rule.action === "SCMP_ACT_ALLOW" && !rule.args && !rule.includes);
    for (const name of ["chroot", "clone", "unshare", "setns", "mount"]) {
      expect(unconditional.flatMap((rule) => rule.names)).not.toContain(name);
    }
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
