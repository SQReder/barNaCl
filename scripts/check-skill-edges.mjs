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

// How a caller must reference its callee in each tree. A bare substring match is
// too weak: "do not invoke nacl-tl-premortem" would satisfy the gate as readily
// as an actual call site. Requiring the tree's own invocation form means the
// caller has to contain something that reads as a call. Claude trees invoke with
// a slash command (rewritten to the `nacl:` namespace in the package); the Codex
// conversions have no slash commands and name the skill in backticks instead.
//
// Residual, accepted deliberately: a negated invocation ("never call
// `/nacl-tl-premortem` directly") still matches. Distinguishing that from a real
// call site needs intent detection, which this check does not attempt — its job
// is to catch a caller that stopped referencing its callee at all, which is the
// shape the pre-mortem defect actually had.
const slashInvocation = (skill) => [`/${skill}`];
const backtickReference = (skill) => [`\`${skill}\``];
const TREES = [
  {
    name: "claude-source",
    locate: (skill) => `${skill}/SKILL.md`,
    invocations: slashInvocation,
  },
  {
    name: "codex-source",
    locate: (skill) => `skills-for-codex/${skill}/SKILL.md`,
    invocations: backtickReference,
  },
  {
    name: "codex-overlay",
    partial: true,
    locate: (skill) => `codex-plugin-src/workflow-overlays/${skill}/SKILL.md`,
    invocations: backtickReference,
  },
  {
    name: "codex-package",
    locate: (skill) => `plugins/nacl/resources/workflows/${skill}/SKILL.md`,
    invocations: backtickReference,
  },
  {
    name: "claude-package",
    locate: (skill) => `plugin/skills/${unprefixed(skill)}/SKILL.md`,
    invocations: (skill) => [`/nacl:${unprefixed(skill)}`],
  },
];

// Every tree also gets enumerated, so an "Invoked as a sub-agent by" clause that
// appears only in a Codex conversion is still checked against the declared list.
// `skillOf` maps a directory entry back to the canonical `nacl-*` skill name.
const TREE_DIRECTORIES = [
  { tree: "claude-source", dir: ".", skillOf: (name) => (name.startsWith("nacl-") ? name : null) },
  { tree: "codex-source", dir: "skills-for-codex", skillOf: (name) => name },
  { tree: "codex-overlay", dir: "codex-plugin-src/workflow-overlays", skillOf: (name) => name },
  { tree: "codex-package", dir: "plugins/nacl/resources/workflows", skillOf: (name) => name },
  { tree: "claude-package", dir: "plugin/skills", skillOf: (name) => `nacl-${name}` },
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

// caller -> callee: the caller must contain the tree's invocation form.
function invokes(tree, content, callee) {
  return tree.invocations(callee).some((form) => content.includes(form));
}

// callee -> caller: the declaration names its callers in backticks in every
// tree, including the Claude package, whose build rewrites slash commands but
// leaves prose skill names alone.
function names(content, caller) {
  return content.includes(`\`${caller}\``);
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
        if (!invokes(tree, content, edge.callee)) {
          errors.push(
            `${tree.name}: ${callerPath} never invokes its declared callee ${edge.callee}` +
              ` (expected one of: ${tree.invocations(edge.callee).join(", ")})`,
          );
        }
        if (!names(callee, caller)) {
          errors.push(`${tree.name}: ${calleePath} never mentions its declared caller ${caller}`);
        }
      }
    }
  }
  return checkedPairs;
}

// The declared list is only trustworthy while it stays ahead of the prose. Any
// "Invoked as a sub-agent by" clause in ANY tree must already be declared, so a
// new gate cannot ship unchecked — including one that exists only as a Codex
// conversion, where the Claude source would never reveal it.
async function checkUndeclaredProse(edges) {
  const declared = new Set();
  for (const edge of edges) {
    for (const caller of edge.callers) declared.add(`${caller} -> ${edge.callee}`);
  }
  for (const { tree, dir, skillOf } of TREE_DIRECTORIES) {
    let entries;
    try {
      entries = await readdir(path.join(root, dir), { withFileTypes: true });
    } catch (error) {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") continue;
      throw error;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const skill = skillOf(entry.name);
      if (skill === null) continue;
      const relativePath = path.posix.join(dir === "." ? "" : dir, entry.name, "SKILL.md");
      const content = await readIfPresent(relativePath);
      if (content === null) continue;
      for (const match of content.matchAll(SUBAGENT_DECLARATION)) {
        for (const name of match[1].matchAll(/`(nacl-[a-z0-9-]+)`/g)) {
          if (!declared.has(`${name[1]} -> ${skill}`)) {
            errors.push(
              `${tree}: ${relativePath} declares caller ${name[1]} that scripts/skill-edges.json omits`,
            );
          }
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
