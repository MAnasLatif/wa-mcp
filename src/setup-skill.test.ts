import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const SKILL = "skills/wa-mcp-setup";

const read = (name: string) => readFileSync(new URL(`../${name}`, import.meta.url), "utf8");

/** Reads the frontmatter of SKILL.md, whose fields this skill keeps on one line each. */
function frontmatter(text: string): Map<string, string> {
  const block = /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1] ?? "";
  return new Map(
    block
      .split("\n")
      .filter((line) => /^[a-z-]+: \S/.test(line))
      .map((line) => {
        const separator = line.indexOf(": ");
        return [line.slice(0, separator), line.slice(separator + 2)] as const;
      }),
  );
}

describe("the setup skill", () => {
  const skill = read(`${SKILL}/SKILL.md`);
  const references = readdirSync(new URL(`../${SKILL}/references`, import.meta.url));

  it("follows the Agent Skills rules, so that the skills CLI and skills.sh accept it", () => {
    const fields = frontmatter(skill);

    expect(fields.get("name")).toBe("wa-mcp-setup");
    expect(fields.get("name")).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(fields.get("description")?.length).toBeGreaterThan(0);
    expect(fields.get("description")?.length).toBeLessThanOrEqual(1024);
    expect(skill.split("\n").length).toBeLessThan(500);
  });

  it("links every reference file, and every link has a file", () => {
    const linked = [...skill.matchAll(/\(references\/([\w.-]+\.md)\)/g)].map((match) => match[1]);

    expect(new Set(linked)).toEqual(new Set(references));
  });

  it("explains every setting of .env.example", () => {
    const settings = [...read(".env.example").matchAll(/^([A-Z_]+)=/gm)].map((match) => match[1]);

    expect(settings.length).toBeGreaterThan(0);
    for (const setting of settings) {
      expect(skill).toContain(`\`${setting}\``);
    }
  });

  it("downloads the same release files as the README, on a cloud server and on a computer", () => {
    const files = [...read("README.md").matchAll(/releases\/latest\/download\/([\w.-]+)/g)].map(
      (match) => match[1],
    );

    expect(new Set(files)).toEqual(
      new Set(["compose.yaml", "chromium-seccomp.json", "env.example"]),
    );
    for (const guide of ["cloud.md", "local.md"]) {
      const text = read(`${SKILL}/references/${guide}`);
      for (const file of files) {
        expect(text).toContain(`releases/latest/download/${file}`);
      }
    }
  });

  it("runs the same tunnel image as compose.tunnel.yaml", () => {
    const image = /image: (cloudflare\/cloudflared:\S+)/.exec(read("compose.tunnel.yaml"))?.[1];

    expect(image).toBeDefined();
    expect(read(`${SKILL}/references/local.md`)).toContain(`image: ${image}`);
  });

  it("names only issue forms that exist, with their fields", () => {
    const guide = read(`${SKILL}/references/report-issue.md`);
    const forms = [...new Set([...guide.matchAll(/`(\w+\.yml)`/g)].map((match) => match[1]))];

    expect(forms).toEqual(["bug.yml", "feature.yml", "question.yml"]);
    for (const form of forms) {
      const fields = [...read(`.github/ISSUE_TEMPLATE/${form}`).matchAll(/^ {4}id: (\w+)$/gm)]
        .map((match) => match[1])
        .filter((field) => field !== "checks");
      for (const field of fields) {
        expect(guide).toContain(`\`${field}\``);
      }
    }
  });

  it("is offered at the top of the README with its install command", () => {
    const readme = read("README.md");
    const install = "npx skills add MAnasLatif/wa-mcp --skill wa-mcp-setup";

    expect(readme).toContain(install);
    expect(readme.indexOf(install)).toBeLessThan(readme.indexOf("## Quick start"));
  });
});
