import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadConfiguration } from "./config/configuration.js";
import { MAX_REQUEST_BYTES } from "./server/mcp-server.js";
import { startHarness } from "./testing/tool-harness.js";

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

  it("names the version of package.json wherever an example pins one", () => {
    const { version } = JSON.parse(read("package.json")) as { version: string };
    const minor = version.split(".").slice(0, 2).join(".");
    for (const name of ["README.md", "compose.yaml", ".env.example"]) {
      const pinned = [...read(name).matchAll(/wa-mcp:(\d+(?:\.\d+)+)/g)].map((match) => match[1]);
      expect([name, pinned.length > 0]).toEqual([name, true]);
      for (const pin of pinned) {
        expect([name, pin]).toEqual([name, pin === minor ? minor : version]);
      }
    }
    expect(read("README.md")).toContain(`download/v${version}`);
  });

  it("has a part of the changelog for the version, which becomes the notes of its release", () => {
    const { version } = JSON.parse(read("package.json")) as { version: string };
    const script = new URL("../.github/scripts/changelog-section.sh", import.meta.url).pathname;
    const changelog = new URL("../CHANGELOG.md", import.meta.url).pathname;
    const section = (wanted: string) =>
      execFileSync(script, [wanted, changelog], { stdio: "pipe" });

    const notes = section(version).toString();
    expect(notes).toContain("### ");
    expect(notes).not.toMatch(/^## |^\[/m);
    expect(() => section("99.0.0")).toThrow("no section for 99.0.0");
    // A dot must not stand for any character, or 0.2.0 would also match 0x2y0.
    expect(() => section(version.replaceAll(".", "x"))).toThrow();
  });

  it("lists every tool in the README, and no other", async () => {
    const harness = await startHarness();
    try {
      const listed = [...read("README.md").matchAll(/^\| `(wa_\w+)` \|/gm)].map(
        (match) => match[1],
      );
      expect(listed.sort()).toEqual((await harness.toolNames()).sort());
    } finally {
      await harness.stop();
    }
  });

  it("links only to files and headings that exist", () => {
    const anchors = (name: string) =>
      [...read(name).matchAll(/^#+ (.+)$/gm)].map((match) =>
        (match[1] ?? "")
          .toLowerCase()
          .replace(/[^\p{L}\p{N}\s_-]/gu, "")
          .replaceAll(" ", "-"),
      );
    const documents = [
      "README.md",
      "SUPPORT.md",
      "SECURITY.md",
      "CONTRIBUTING.md",
      "docs/SRS.md",
      "docs/ARCHITECTURE.md",
      "docs/USERFLOW.md",
    ];
    for (const name of documents) {
      for (const [, target = ""] of read(name).matchAll(/\]\((?!https?:)([^)\s]+)\)/g)) {
        const [path = "", anchor] = target.split("#");
        const file =
          path === "" ? name : new URL(path, `file:///${name}`).pathname.replace(/^\//, "");
        expect([name, target, existsSync(new URL(`../${file}`, import.meta.url))]).toEqual([
          name,
          target,
          true,
        ]);
        if (anchor !== undefined) {
          expect([name, target, anchors(file).includes(anchor)]).toEqual([name, target, true]);
        }
      }
    }
  });

  // Compose passes every setting that .env leaves empty as an empty string. The health check of
  // 0.2.0 then called port 80, so the documented settings never became healthy.
  it.each([
    ["missing", undefined, 3000],
    ["empty", "", 3000],
    ["blank", "  ", 3000],
    ["set", "3100", 3100],
  ])("checks the health on the port of the server when PORT is %s", (_name, value, expected) => {
    const check = /HEALTHCHECK[\s\S]*?CMD (\[.*\])/.exec(read("Dockerfile"))?.[1] ?? "[]";
    const [program, flag, script] = JSON.parse(check) as string[];
    const { PORT: _ignored, ...rest } = process.env;
    const asked = execFileSync(
      process.execPath,
      [
        flag ?? "",
        `globalThis.fetch = async (url) => (console.log(url), { ok: true }); ${script ?? ""}`,
      ],
      { env: { ...rest, ...(value === undefined ? {} : { PORT: value }) } },
    );

    expect(program).toBe("node");
    expect(asked.toString().trim()).toBe(`http://127.0.0.1:${expected}/health`);
  });

  it("starts from the example settings with every optional one left empty", () => {
    const settings = Object.fromEntries(
      [...read(".env.example").matchAll(/^(\w+)=(.*)$/gm)].map((match) => [match[1], match[2]]),
    );
    const configuration = loadConfiguration({
      ...settings,
      NODE_ENV: "production",
      PUBLIC_URL: "https://wa.example.com",
      MCP_ACCESS_TOKEN: "x".repeat(64),
    });

    expect(configuration).toMatchObject({ port: 3000, ownerPassword: undefined });
  });

  it("gives nginx the limits that the server has", () => {
    const block = /```nginx\n([\s\S]*?)```/.exec(read("README.md"))?.[1] ?? "";
    const megabytes = Number(/client_max_body_size (\d+)m;/.exec(block)?.[1]);

    expect(megabytes * 1024 * 1024).toBeGreaterThanOrEqual(MAX_REQUEST_BYTES);
    expect(block).toContain("proxy_set_header Host $host;");
    expect(block).toContain("access_log off;");
  });
});
