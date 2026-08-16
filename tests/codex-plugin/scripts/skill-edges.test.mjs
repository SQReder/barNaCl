import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const script = path.join(repoRoot, "scripts", "check-skill-edges.mjs");

const EDGES = {
  edges: [{ callee: "nacl-demo-gate", callers: ["nacl-demo-caller"], reason: "fixture" }],
};

async function fixture(files) {
  const root = await mkdtemp(path.join(os.tmpdir(), "nacl-skill-edges-"));
  await mkdir(path.join(root, "scripts"), { recursive: true });
  await writeFile(path.join(root, "scripts", "skill-edges.json"), JSON.stringify(EDGES));
  for (const [relativePath, content] of Object.entries(files)) {
    await mkdir(path.join(root, path.dirname(relativePath)), { recursive: true });
    await writeFile(path.join(root, relativePath), content);
  }
  return root;
}

function run(root) {
  return spawnSync(process.execPath, [script, "--repo-root", root], { encoding: "utf8" });
}

test("a reciprocal edge passes", async () => {
  const root = await fixture({
    "nacl-demo-gate/SKILL.md": "Invoked as a sub-agent by `nacl-demo-caller`.\n",
    "nacl-demo-caller/SKILL.md": "Run `/nacl-demo-gate` before shipping.\n",
  });
  try {
    const result = run(root);
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
    assert.match(result.stdout, /Status: VERIFIED/);
    assert.match(result.stdout, /Reciprocal pairs checked: 1/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a caller that never mentions its callee fails — the defect this check exists for", async () => {
  const root = await fixture({
    "nacl-demo-gate/SKILL.md": "Invoked as a sub-agent by `nacl-demo-caller`.\n",
    "nacl-demo-caller/SKILL.md": "Ship the change with no gate at all.\n",
  });
  try {
    const result = run(root);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /never invokes its declared callee nacl-demo-gate/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a callee that drops a declared caller fails", async () => {
  const root = await fixture({
    "nacl-demo-gate/SKILL.md": "Standalone gate with no callers named.\n",
    "nacl-demo-caller/SKILL.md": "Run `/nacl-demo-gate` before shipping.\n",
  });
  try {
    const result = run(root);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /never mentions its declared caller nacl-demo-caller/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a caller shipped without its callee in the same tree fails", async () => {
  const root = await fixture({
    "nacl-demo-gate/SKILL.md": "Invoked as a sub-agent by `nacl-demo-caller`.\n",
    "nacl-demo-caller/SKILL.md": "Run `/nacl-demo-gate` before shipping.\n",
    "skills-for-codex/nacl-demo-caller/SKILL.md": "Run `nacl-demo-gate` first.\n",
  });
  try {
    const result = run(root);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /codex-source: nacl-demo-caller is shipped but its callee nacl-demo-gate is missing/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("prose that declares an undeclared caller fails", async () => {
  const root = await fixture({
    "nacl-demo-gate/SKILL.md": "Invoked as a sub-agent by `nacl-demo-caller` and `nacl-other-caller`.\n",
    "nacl-demo-caller/SKILL.md": "Run `/nacl-demo-gate` before shipping.\n",
  });
  try {
    const result = run(root);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /declares caller nacl-other-caller that scripts\/skill-edges\.json omits/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a wholly undeclared gate skill with sub-agent prose fails", async () => {
  const root = await fixture({
    "nacl-demo-gate/SKILL.md": "Invoked as a sub-agent by `nacl-demo-caller`.\n",
    "nacl-demo-caller/SKILL.md": "Run `/nacl-demo-gate` before shipping.\n",
    "nacl-new-gate/SKILL.md": "Invoked as a sub-agent by `nacl-demo-caller`.\n",
  });
  try {
    const result = run(root);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /nacl-new-gate\/SKILL\.md declares caller nacl-demo-caller/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a bare name without the tree's invocation form fails", async () => {
  const root = await fixture({
    "nacl-demo-gate/SKILL.md": "Invoked as a sub-agent by `nacl-demo-caller`.\n",
    // Mentions the callee, but never as a call — the shape a bare substring
    // match accepts and an invocation-form match must not.
    "nacl-demo-caller/SKILL.md": "The nacl-demo-gate skill was removed in v2.\n",
  });
  try {
    const result = run(root);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /never invokes its declared callee nacl-demo-gate/);
    assert.match(result.stderr, /expected one of: \/nacl-demo-gate/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the Claude package tree requires the rewritten nacl: invocation", async () => {
  const root = await fixture({
    "nacl-demo-gate/SKILL.md": "Invoked as a sub-agent by `nacl-demo-caller`.\n",
    "nacl-demo-caller/SKILL.md": "Run `/nacl-demo-gate` before shipping.\n",
    "plugin/skills/demo-gate/SKILL.md": "Invoked as a sub-agent by `nacl-demo-caller`.\n",
    // The build rewrites `/nacl-demo-gate` to `/nacl:demo-gate`; an unrewritten
    // caller is a package that cannot invoke its own gate.
    "plugin/skills/demo-caller/SKILL.md": "Run `/nacl-demo-gate` before shipping.\n",
  });
  try {
    const result = run(root);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /claude-package: plugin\/skills\/demo-caller\/SKILL\.md never invokes/);
    assert.match(result.stderr, /expected one of: \/nacl:demo-gate/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("an undeclared sub-agent clause is caught in a Codex-only tree", async () => {
  const root = await fixture({
    "nacl-demo-gate/SKILL.md": "Invoked as a sub-agent by `nacl-demo-caller`.\n",
    "nacl-demo-caller/SKILL.md": "Run `/nacl-demo-gate` before shipping.\n",
    "skills-for-codex/nacl-demo-gate/SKILL.md": "Invoked as a sub-agent by `nacl-demo-caller`.\n",
    "skills-for-codex/nacl-demo-caller/SKILL.md": "Run `nacl-demo-gate` first.\n",
    // Exists only as a Codex conversion, so a root-only scan never sees it.
    "skills-for-codex/nacl-codex-only-gate/SKILL.md": "Invoked as a sub-agent by `nacl-demo-caller`.\n",
  });
  try {
    const result = run(root);
    assert.equal(result.status, 1);
    assert.match(
      result.stderr,
      /codex-source: skills-for-codex\/nacl-codex-only-gate\/SKILL\.md declares caller nacl-demo-caller/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the repository's own declared edges are reciprocal", () => {
  const result = spawnSync(process.execPath, [script], { cwd: repoRoot, encoding: "utf8" });
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
});
