#!/usr/bin/env node
// Verifies that declared skill-to-skill invocation edges are reciprocal in
// every tree that ships both skills. A callee may declare "invoked by X" while
// X never mentions it — the gate then exists only on paper. That one-directional
// reference is exactly what this check refuses.
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const rootArgument = process.argv.indexOf("--repo-root");
const root = rootArgument >= 0 ? path.resolve(process.argv[rootArgument + 1]) : repoRoot;
const edgesArgument = process.argv.indexOf("--edges");
const edgesPath = edgesArgument >= 0
  ? path.resolve(process.argv[edgesArgument + 1])
  : path.join(root, "scripts", "skill-edges.json");

// Every tree that ships a runnable copy of a skill. The Codex overlay tree is
// hand-maintained and overrides the generated conversion, so it is checked
// separately instead of being trusted through the package tree; it covers only
// a subset of skills, hence `partial`. The Claude package build rewrites
// `/nacl-tl-x` into `/nacl:tl-x` and drops the `nacl-` directory prefix, so that
// tree matches on the unprefixed name.
const unprefixed = (skill) => skill.replace(/^nacl-/, "");
const TREES = [
  { name: "claude-source", locate: (skill) => `${skill}/SKILL.md` },
  { name: "codex-source", locate: (skill) => `skills-for-codex/${skill}/SKILL.md` },
  {
    name: "codex-overlay",
    partial: true,
    locate: (skill) => `codex-plugin-src/workflow-overlays/${skill}/SKILL.md`,
  },
  { name: "codex-package", locate: (skill) => `plugins/nacl/resources/workflows/${skill}/SKILL.md` },
  {
    name: "claude-package",
    locate: (skill) => `plugin/skills/${unprefixed(skill)}/SKILL.md`,
    token: unprefixed,
  },
];

const SUBAGENT_DECLARATION = /Invoked as a sub-agent by([^.]*)\./g;

const errors = [];

async function readIfPresent(relativePath) {
  try {
    return await readFile(path.join(root, relativePath), "utf8");
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
    throw error;
  }
}

function mentions(tree, content, skill) {
  return content.includes(tree.token ? tree.token(skill) : skill);
}

async function checkDeclaredEdges(edges) {
  let checkedPairs = 0;
  for (const edge of edges) {
    for (const tree of TREES) {
      const calleePath = tree.locate(edge.callee);
      const callee = await readIfPresent(calleePath);
      for (const caller of edge.callers) {
        const callerPath = tree.locate(caller);
        const content = await readIfPresent(callerPath);
        if (content === null) continue;
        if (callee === null) {
          if (tree.partial) continue;
          errors.push(
            `${tree.name}: ${caller} is shipped but its callee ${edge.callee} is missing (${calleePath})`,
          );
          continue;
        }
        checkedPairs += 1;
        if (!mentions(tree, content, edge.callee)) {
          errors.push(`${tree.name}: ${callerPath} never mentions its declared callee ${edge.callee}`);
        }
        if (!mentions(tree, callee, caller)) {
          errors.push(`${tree.name}: ${calleePath} never mentions its declared caller ${caller}`);
        }
      }
    }
  }
  return checkedPairs;
}

// The declared list is only trustworthy while it stays ahead of the prose. Any
// "Invoked as a sub-agent by" clause in a Claude source skill must already be
// declared, so a new gate cannot ship unchecked.
async function checkUndeclaredProse(edges) {
  const declared = new Set();
  for (const edge of edges) {
    for (const caller of edge.callers) declared.add(`${caller} -> ${edge.callee}`);
  }
  // Scan every Claude source skill, not only the declared callees — a brand-new
  // gate skill is exactly the case the declared list cannot know about yet.
  const entries = await readdir(root, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith("nacl-")) continue;
    const content = await readIfPresent(`${entry.name}/SKILL.md`);
    if (content === null) continue;
    for (const match of content.matchAll(SUBAGENT_DECLARATION)) {
      for (const name of match[1].matchAll(/`(nacl-[a-z0-9-]+)`/g)) {
        const pair = `${name[1]} -> ${entry.name}`;
        if (!declared.has(pair)) {
          errors.push(`${entry.name}/SKILL.md declares caller ${name[1]} that scripts/skill-edges.json omits`);
        }
      }
    }
  }
}

async function main() {
  const document = JSON.parse(await readFile(edgesPath, "utf8"));
  const edges = document.edges;
  if (!Array.isArray(edges) || edges.length === 0) {
    throw new Error("skill-edges.json must declare a non-empty edges array");
  }
  for (const edge of edges) {
    if (typeof edge.callee !== "string" || !Array.isArray(edge.callers) || edge.callers.length === 0) {
      throw new Error(`malformed edge: ${JSON.stringify(edge)}`);
    }
  }

  const checkedPairs = await checkDeclaredEdges(edges);
  await checkUndeclaredProse(edges);

  if (errors.length > 0) {
    process.stderr.write(`Status: FAILED\n${errors.map((error) => `- ${error}`).join("\n")}\n`);
    process.exitCode = 1;
    return;
  }
  process.stdout.write(
    `Status: VERIFIED\nEdges: ${edges.length}\nReciprocal pairs checked: ${checkedPairs}\n`,
  );
}

main().catch((error) => {
  process.stderr.write(`Status: BLOCKED\nReason: ${error.stack ?? error.message}\n`);
  process.exitCode = 2;
});
