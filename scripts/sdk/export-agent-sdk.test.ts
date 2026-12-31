import { execFile as execFileCallback } from "node:child_process";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { AGENT_DAILY_LIMIT, AGENT_SEASON } from "../../apps/shared/agentRanked";
import {
  PUBLIC_AGENT_CANONICAL_SKILLS_URL,
  PUBLIC_AGENT_COMPANION_REPO_NAME,
  PUBLIC_AGENT_COMPANION_REPO_URL,
  PUBLIC_AGENT_CONTRACT,
  PUBLIC_AGENT_STABLE_SELECTORS,
} from "../../apps/shared/publicAgentContract";
import { exportAgentSdkRepo } from "./lib/agentSdkExport";

const execFile = promisify(execFileCallback);
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SKILLS_SOURCE_PATH = path.join(REPO_ROOT, "apps/client/public/skills.md");
const EXPECTED_MANAGED_PATHS = [
  ".github/workflows/public-agent-smoke.yml",
  ".gitignore",
  "README.md",
  "agent.mjs",
  "examples/baseline-loop.mjs",
  "examples/no-context-smoke.mjs",
  "examples/self-improving-runner.mjs",
  "package.json",
  "practice.md",
  "skills.md",
  "src/contract.mjs",
  "src/index.mjs",
  "src/learn/optimizer.mjs",
  "src/learn/storage.mjs",
  "src/policies/adaptive-sweeper.mjs",
].sort();

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await readFile(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function createGitRepo(targetRoot: string, originUrl?: string): Promise<void> {
  await execFile("git", ["init", "--quiet", targetRoot]);
  if (originUrl) {
    await execFile("git", ["-C", targetRoot, "remote", "add", "origin", originUrl]);
  }
}

async function createTempRoot(): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), "clawd-strike-agent-sdk-export-"));
}

async function readExportSnapshot(targetRoot: string, managedPaths: string[]): Promise<Record<string, string>> {
  const snapshot: Record<string, string> = {};
  for (const relativePath of managedPaths) {
    snapshot[relativePath] = await readFile(path.join(targetRoot, relativePath), "utf8");
  }
  return snapshot;
}

test("dry-run export succeeds against a separate agent SDK repo checkout", async () => {
  const tempRoot = await createTempRoot();
  try {
    const targetRoot = path.join(tempRoot, PUBLIC_AGENT_COMPANION_REPO_NAME);
    await createGitRepo(targetRoot, `${PUBLIC_AGENT_COMPANION_REPO_URL}.git`);

    const result = await exportAgentSdkRepo({
      repoRoot: REPO_ROOT,
      outDir: targetRoot,
      dryRun: true,
      expectOrigin: PUBLIC_AGENT_COMPANION_REPO_URL,
    });

    assert.equal(result.dryRun, true);
    assert.deepEqual(
      result.managedFiles.map((entry) => entry.path).sort(),
      EXPECTED_MANAGED_PATHS,
    );
    assert.equal(await pathExists(path.join(targetRoot, "skills.md")), false);
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test("bootstraps a missing target path as a separate git repo and exports deterministically", async () => {
  const tempRoot = await createTempRoot();
  try {
    const targetRoot = path.join(tempRoot, PUBLIC_AGENT_COMPANION_REPO_NAME);
    const first = await exportAgentSdkRepo({
      repoRoot: REPO_ROOT,
      outDir: targetRoot,
    });

    assert.equal(await pathExists(path.join(targetRoot, ".git/HEAD")), true);
    assert.deepEqual(
      first.managedFiles.map((entry) => entry.path).sort(),
      EXPECTED_MANAGED_PATHS,
    );

    const firstSnapshot = await readExportSnapshot(targetRoot, [
      first.manifestPath,
      ...first.managedFiles.map((entry) => entry.path),
    ]);

    const readme = firstSnapshot["README.md"]!;
    for (const subject of ["MAX_BATCHES=1", "STEP_MS", "STATE_ROOT", "MAX_STEPS_PER_EPISODE"]) {
      assert.ok(readme.includes(subject), `missing SDK guidance for ${subject}`);
    }

    const second = await exportAgentSdkRepo({
      repoRoot: REPO_ROOT,
      outDir: targetRoot,
    });

    const secondSnapshot = await readExportSnapshot(targetRoot, [
      second.manifestPath,
      ...second.managedFiles.map((entry) => entry.path),
    ]);

    assert.deepEqual(second.managedFiles, first.managedFiles);
    assert.deepEqual(secondSnapshot, firstSnapshot);

    const manifestText = firstSnapshot[first.manifestPath];
    if (typeof manifestText !== "string") {
      throw new Error("Expected manifest snapshot text");
    }
    const manifest = JSON.parse(manifestText);
    assert.equal(manifest.exportVersion, 2);
    assert.equal(manifest.contract.companionRepoName, PUBLIC_AGENT_COMPANION_REPO_NAME);
    assert.equal(manifest.contract.companionRepoUrl, PUBLIC_AGENT_COMPANION_REPO_URL);
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test("generated SDK modules parse and expose canonical metadata", async () => {
  const tempRoot = await createTempRoot();
  try {
    const targetRoot = path.join(tempRoot, PUBLIC_AGENT_COMPANION_REPO_NAME);
    await exportAgentSdkRepo({
      repoRoot: REPO_ROOT,
      outDir: targetRoot,
    });

    for (const relativePath of [
      "src/contract.mjs",
      "src/index.mjs",
      "src/learn/storage.mjs",
      "src/learn/optimizer.mjs",
      "src/policies/adaptive-sweeper.mjs",
      "examples/no-context-smoke.mjs",
      "examples/baseline-loop.mjs",
      "examples/self-improving-runner.mjs",
    ]) {
      await execFile("node", ["--check", path.join(targetRoot, relativePath)]);
    }

    const contractModule = await import(pathToFileURL(path.join(targetRoot, "src/contract.mjs")).href);
    const optimizerModule = await import(pathToFileURL(path.join(targetRoot, "src/learn/optimizer.mjs")).href);

    assert.equal(contractModule.PUBLIC_AGENT_COMPANION_REPO_NAME, PUBLIC_AGENT_COMPANION_REPO_NAME);
    assert.equal(contractModule.PUBLIC_AGENT_COMPANION_REPO_URL, PUBLIC_AGENT_COMPANION_REPO_URL);
    assert.equal(typeof optimizerModule.compareBatchMetrics, "function");
    assert.equal(typeof optimizerModule.createCandidatePolicyRecord, "function");
    const manual = await import(pathToFileURL(path.join(targetRoot, "src/policies/adaptive-sweeper.mjs")).href);
    const previous = { sweepAmplitudeDeg: 5, panicTurnDeg: 30, burstLengthTicks: 4, burstCooldownTicks: 1 };
    const state = {
      mode: "runtime", runtimeReady: true, gameplay: { alive: true },
      ammo: { mag: 30, reserve: 120, reloading: false },
      perception: { visibleTargets: [{ id: "present", yawOffsetDeg: 4, pitchOffsetDeg: 2 }], movementBlocked: false },
      feedback: { recentEvents: [{ id: 1, type: "damage-taken", direction: "left" }] },
    };
    const candidate = optimizerModule.createCandidatePolicyRecord({ championPolicy: { parameters: previous }, generation: 1, seed: 7 });
    for (const parameters of [manual.DEFAULT_ADAPTIVE_SWEEPER_PARAMETERS, previous, candidate.parameters]) {
      const controller = manual.createAdaptiveSweeperPolicy({ parameters });
      assert.deepEqual(Object.keys(controller.parameters).sort(), [
        "crouchEveryTicks", "crouchHoldTicks", "reloadThreshold", "strafePeriodTicks", "strafeWidth",
      ]);
      let moved = false;
      for (let i = 0; i < 80; i++) {
        const action = controller.nextAction(state);
        assert.equal(action.fire, false);
        assert.equal(action.lookYawDelta, 0);
        assert.equal(action.lookPitchDelta, 0);
        if (action.moveX !== 0) moved = true;
      }
      assert.equal(moved, true);
      assert.equal(controller.nextAction({ ...state, ammo: { mag: 0, reserve: 30 } }).reload, true);
      controller.reset();
      assert.equal(controller.nextAction({ ...state, runtimeReady: false }).moveZ, 0);
    }
    const smoke = await readFile(path.join(targetRoot, "examples/no-context-smoke.mjs"), "utf8");
    assert.doesNotMatch(smoke, /(?:lookYawDelta|lookPitchDelta):\s*(?!\s*0,)[^\s]|fire:\s*(?!\s*false,)[^\s]/);
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test("refuses targets nested inside the game repo", async () => {
  const nestedTarget = path.join(REPO_ROOT, "output", "agent-sdk-nested-test");
  await assert.rejects(
    exportAgentSdkRepo({
      repoRoot: REPO_ROOT,
      outDir: nestedTarget,
      dryRun: true,
    }),
    /nested inside the game repo/,
  );
});

test("refuses existing non-git export targets", async () => {
  const tempRoot = await createTempRoot();
  try {
    const targetRoot = path.join(tempRoot, "sdk-no-git");
    await mkdir(targetRoot, { recursive: true });

    await assert.rejects(
      exportAgentSdkRepo({
        repoRoot: REPO_ROOT,
        outDir: targetRoot,
      }),
      /\.git directory/,
    );
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test("skills mirror preserves the authoritative contract body", async () => {
  const tempRoot = await createTempRoot();
  try {
    const targetRoot = path.join(tempRoot, PUBLIC_AGENT_COMPANION_REPO_NAME);
    const result = await exportAgentSdkRepo({
      repoRoot: REPO_ROOT,
      outDir: targetRoot,
    });

    const sourceSkills = await readFile(SKILLS_SOURCE_PATH, "utf8");
    for (const subject of [AGENT_SEASON, AGENT_DAILY_LIMIT.toLocaleString("en-US") + " ranked starts",
      "--continuous", "--ranked", "--model", "training.json", "daily.json"]) {
      assert.ok(sourceSkills.includes(subject), `missing Agent guide treatment of ${subject}`);
    }
    assert.equal(await readFile(path.join(targetRoot, "agent.mjs"), "utf8"),
      await readFile(path.join(REPO_ROOT, "apps/client/public/agent.mjs"), "utf8"));
    const practice = await readFile(path.join(targetRoot, "practice.md"), "utf8");
    assert.equal(practice, await readFile(path.join(REPO_ROOT, "apps/client/public/practice.md"), "utf8"));
    assert.ok(sourceSkills.includes("(practice.md)"));
    for (const subject of [PUBLIC_AGENT_CONTRACT, "agentic-gameplay-v1", "agent_observe", "agent_apply_action",
      "visibleTargets", "movementBlocked", "lookYawDelta", "lookPitchDelta"]) {
      assert.ok(practice.includes(subject), `missing manual practice reference for ${subject}`);
    }
    assert.doesNotMatch(practice, /git checkout --detach|git clone --no-checkout/);
    for (const subject of ["perception.view", "best-total.mjs", "best-sprint.mjs", "strategies.jsonl"]) {
      assert.ok(sourceSkills.includes(subject), `missing managed play reference for ${subject}`);
    }
    for (const selector of Object.values(PUBLIC_AGENT_STABLE_SELECTORS)) {
      assert.ok(sourceSkills.includes(selector), `undocumented public selector ${selector}`);
    }
    const mirroredSkills = await readFile(path.join(targetRoot, "skills.md"), "utf8");

    assert.ok(mirroredSkills.startsWith("# skills.md - Clawd Strike Agent Contract Mirror\n"));
    assert.ok(mirroredSkills.includes(`Source of truth: ${PUBLIC_AGENT_CANONICAL_SKILLS_URL}`));
    assert.ok(mirroredSkills.endsWith(`${sourceSkills.trim()}\n`));
    assert.ok(result.managedFiles.some((entry) => entry.path === "skills.md"));
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test("expect-origin guard rejects mismatched agent SDK repo remotes", async () => {
  const tempRoot = await createTempRoot();
  try {
    const targetRoot = path.join(tempRoot, PUBLIC_AGENT_COMPANION_REPO_NAME);
    await createGitRepo(targetRoot, "git@github.com:someone-else/different-repo.git");

    await assert.rejects(
      exportAgentSdkRepo({
        repoRoot: REPO_ROOT,
        outDir: targetRoot,
        dryRun: true,
        expectOrigin: PUBLIC_AGENT_COMPANION_REPO_URL,
      }),
      /origin mismatch/,
    );
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test("legacy export preserves edits to current and retired paths in an existing checkout", async () => {
  const tempRoot = await createTempRoot();
  try {
    const options = { outDir: path.join(tempRoot, "sdk") };
    await createGitRepo(options.outDir);
    const readme = path.join(options.outDir, "README.md");
    await writeFile(readme, "Companion project");
    await assert.rejects(exportAgentSdkRepo(options), /README.md/);
    assert.equal(await readFile(readme, "utf8"), "Companion project");
    assert.equal(await pathExists(path.join(options.outDir, "package.json")), false);
    const first = await exportAgentSdkRepo({ outDir: path.join(tempRoot, "snapshot") });
    const manifestPath = path.join(first.targetRoot, first.manifestPath);
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    manifest.managedFiles.push({ path: "retired.md", sha256: "old" });
    await writeFile(manifestPath, JSON.stringify(manifest));
    await writeFile(path.join(first.targetRoot, "retired.md"), "Local changes");
    await assert.rejects(exportAgentSdkRepo({ outDir: first.targetRoot }), /retired.md/);
    assert.equal(await readFile(path.join(first.targetRoot, "retired.md"), "utf8"), "Local changes");
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});
