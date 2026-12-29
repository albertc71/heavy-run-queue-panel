import assert from "node:assert/strict";
import test from "node:test";
import { hideRunText, showRunArgv } from "../run-text-privacy.server.ts";
import { createRunTextServer } from "../run-text.server.ts";
import { DISPLAY_KEYS, copySurfaceDisplay, loadDisplaySettings, saveSurfaceDisplay } from "../words.ts";

// HERQ-348: a value covered by the approved hiding rules never leaves the server.
test("covered values stay out of displayed argument and purpose text (seed 348)", () => {
  let seed = 348;
  const next = (n) => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % n;
  const names = ["TOKEN", "ApiKey", "AWS_SECRET_ACCESS_KEY", "password", "client-secret", "refresh_token", "DEPLOY_KEY"];
  const forms = [
    (key, v) => `${key}=${v}`,
    (key, v) => `${key}: '${v} with spaces'`,
    (key, v) => `${key}="${v} with \\"quotes\\""`,
    (key, v) => `--${key} ${v}`,
    (key, v) => `--${key}=${v}`,
    (key, v) => `-${key}=${v}`,
    (key, v) => `--no-password -${key} ${v}`,
    (key, v) => `--no-password --${key}=${v}`,
    (key, v, suffix) => `${key}=${v},${suffix} npm test`,
    (key, v, suffix) => `--${key} ${v},${suffix}`,
    (key, v, suffix) => `${key}=${v}]${suffix} npm test`,
    (key, v, suffix) => `'--${key}' ${v}}${suffix}`,
    (key, v, suffix) => `--no-password "-${key}" ${v}]${suffix}`,
    (key, v, suffix) => `"--${key}=${v} ${suffix}"`,
    (key, v, suffix) => `'--${key}=${v} private'${suffix}`,
    (_key, v, suffix) => `curl -H 'Authorization: Bearer ${v}' -H 'X-API-Key: ${suffix}' --output checks.json`,
    (key, v, suffix) => [`--${key} `, `    ${v} --client-secret '${suffix}' --target desktop`].join("\\\n"),
    (key, v) => `"${key}": "${v}"`,
    (key, v) => `${key}:\n  ${v}`,
    (key, v) => `"${key}": { "kind": "service", "value": "${v}" }`,
    (_key, v) => `Authorization: bEaReR ${v}`,
    (key, v) => `https://ci:${v}@example.test/build?env=check&${key}=${v}`,
    (_key, v) => `https://example.test/build?%61pi_key=${v}`,
    (_key, v) => `git fetch https://ghp_${v}@example.test/project`,
    (_key, v) => `prefetched sk-proj-${v}`,
    (_key, v) => `imported xoxb-88411-${v}`,
    (_key, v) => `-----BEGIN OPENSSH PRIVATE KEY-----\n${v}\n-----END OPENSSH PRIVATE KEY-----`,
  ];
  for (let i = 0; i < 1_024; i++) {
    const key = names[next(names.length)];
    const secret = `sampleOnly-${seed.toString(36)}-A9Q7MS8316`;
    const fragments = [secret, `second-${seed.toString(36)}-B73L14T796`];
    const decorated = forms[i % forms.length](key, ...fragments);
    const introduction = ["Check the import with", "Check the user's import with", "Check the reviewers' import with", "Check our team's import with"][i % 4];
    const spoken = hideRunText(`${introduction} ${decorated}`);
    const command = showRunArgv(["bash", "-c", `node check.mjs ${decorated}`], (x) => x);
    const options = i % 3 === 0 ? [`-${key}=${secret}`]
      : i % 3 === 1 ? ["--no-password", `--${key}`, `${secret} two words`]
      : ["--no-password", `-${key}`, `${secret} two words`];
    const argv = showRunArgv(["node", "check.mjs", ...options], (x) => x);
    for (const shown of [spoken, command, argv]) {
      assert.ok(shown.includes("[hidden]"), `case ${i}: marks hidden values`);
      for (const fragment of fragments) assert.ok(!shown.includes(fragment), `case ${i}: omits the generated value`);
    }
  }
  assert.equal(hideRunText("Run npm test with the staging configuration"), "Run npm test with the staging configuration");
  assert.equal(showRunArgv(["node", "--test", "tests/import flows.test.mjs"], (x) => x), "node --test 'tests/import flows.test.mjs'");
  assert.equal(showRunArgv(["bash", "-ec", "--", "TOKEN=sample]value npm test -- --reporter=spec"], (x) => x),
    "bash -ec -- 'TOKEN=[hidden] npm test -- --reporter=spec'");
  assert.equal(showRunArgv(["node", "build.mjs", "TOKEN=sample value with spaces", "--target=desktop"], (x) => x),
    "node build.mjs TOKEN=[hidden] --target=desktop");
  const headers = `curl -H "Authorization: Bearer demo-access-value" -H 'X-API-Key: demo-service-value' --output checks.json`;
  const headersHidden = `curl -H "Authorization: Bearer [hidden]" -H 'X-API-Key: [hidden]' --output checks.json`;
  assert.equal(hideRunText(`Check the report with ${headers}`), `Check the report with ${headersHidden}`);
  assert.equal(showRunArgv(["bash", "-c", headers], (x) => x),
    "bash -c 'curl -H \"Authorization: Bearer [hidden]\" -H '\\''X-API-Key: [hidden]'\\'' --output checks.json'");
  const continued = ["node publish.mjs --token ", "    demo-access-value --client-secret 'demo-service-value' --target desktop"].join("\\\n");
  const continuedHidden = "node publish.mjs --token     [hidden] --client-secret [hidden] --target desktop";
  assert.equal(hideRunText(`Check deployment with ${continued}`), `Check deployment with ${continuedHidden}`);
  assert.equal(showRunArgv(["bash", "-c", continued], (x) => x), `bash -c '${continuedHidden}'`);
  for (const prefix of ["Check the user's", "Check the reviewers'", "Don't copy the staging", "Check François'", 'Check the "test account" owner\'s']) {
    assert.equal(hideRunText(`${prefix} password: 'sample passphrase' before import`), `${prefix} password: [hidden] before import`);
  }
});

const hold = {
  id: "5457700c-a7d1-41ed-9823-2135cb5c81e8", taskId: "d61a0687", state: "waiting", joined: 1707235950000,
  pid: 40421, started: "linux:1092893", caller: { pid: 40420, started: "linux:1092884" }, demand: { cpu: 2, memoryBytes: 1800 * 2 ** 20 },
};
const ask = { surface: "rail", ids: [hold.id] };

// HERQ-348: a shown command or purpose belongs to the displayed run even if its process number is reused.
test("bounds reuse and hold changes before, during, and after reading, including a warm cache", async () => {
  for (const [state, phase] of [["waiting", "_group"], ["waiting", "_again"], ["running", "_group"], ["running", "_again"], ["running", "supervisor"]]) for (const cached of [false, true]) {
    for (const change of ["none", "before", "during", "after", "group", "removed", "ended", "other-task", "other-join", "other-hold", "changed-state"]) {
      const here = { ...hold, state };
      const leader = { pid: here.pid, parent: here.caller.pid, group: here.pid, started: here.started };
      const argv = phase === "supervisor"
        ? ["/opt/app/infinitary-load-supervisor", "/opt/app/infinitary-load-run", here.id, "npm", "test"]
        : ["bash", "/opt/app/infinitary-load-run", phase, ...(phase === "_group" ? ["40420", "3"] : ["40421", "40420", "2", "0"]),
          "run", "--processors", "2", "--", "npm", "test"];
      let changing = false;
      let births = 0;
      let snapshots = 0;
      const server = createRunTextServer({ data: "/test/app", platform: "linux",
        readHeld: async () => {
          snapshots++;
          if (!changing || snapshots === 1) return [here];
          if (change === "removed") return [];
          if (change === "ended") return [{ ...here, over: true }];
          if (change === "other-task") return [{ ...here, taskId: "af108685" }];
          if (change === "other-join") return [{ ...here, joined: here.joined + 1 }];
          if (change === "changed-state") return [{ ...here, state: state === "waiting" ? "running" : "waiting" }];
          if (change === "other-hold") return [{ ...here, id: "2d80e609-c365-4ac7-a1b4-bda4c944e5e3" }];
          return [here];
        },
        proc: {
          birth: async (pid) => {
            if (pid !== here.pid) return { ...here.caller, group: 40420, parent: 40401 };
            births++;
            if (!changing) return leader;
            if (change === "group") return { ...leader, group: 40420 };
            if (change === "before" || change === "during" && births >= 2 || change === "after" && snapshots >= 2) return { ...leader, started: "linux:1093029" };
            return leader;
          },
          argv: async (pid) => pid === here.pid ? argv : ["node", "/opt/app/worker.mjs"],
          cwd: async () => "/test/app/worktrees/d61a0687",
        },
      });
      const context = { db: { get: async () => ({ showPurpose: true, showCommand: true }) } };
      if (cached) assert.equal((await server.read(ask, context))[0].text.command, "npm test");
      changing = true;
      births = snapshots = 0;
      const answer = await server.read(ask, context);
      if (change === "none") assert.deepEqual(answer, [{ id: here.id, taskId: here.taskId, joined: here.joined, state, text: { command: "npm test", folder: "…/", purpose: "Tests", guessed: true } }]);
      else assert.deepEqual(answer, [], `${state}/${phase}/${cached ? "cached" : "first read"}/${change}`);
    }
  }
});

// HERQ-348 / HERQ-371: run-text modes start off, and opt-in cannot be copied from one surface onto the other.
test("copying visual settings keeps the receiving surface's own run text permissions", async () => {
  const saved = new Map();
  const store = { get: async (key) => saved.get(key), set: async (key, value) => { saved.set(key, value); } };
  const readPicks = async () => Object.values(await loadDisplaySettings(store)).map((s) => [s.showPurpose, s.showCommand, s.showNames]);
  await saveSurfaceDisplay(store, "rail", { showPurpose: "rows", showNames: false });
  await saveSurfaceDisplay(store, "list", { showCommand: "hover" });
  await copySurfaceDisplay(store, "rail", "list");
  assert.deepEqual(await readPicks(), [["rows", "off", false], ["off", "hover", false]]);
  assert.ok(saved.has(DISPLAY_KEYS.rail) && saved.has(DISPLAY_KEYS.list));
});

// HERQ-371: bounded check over every (showPurpose, showCommand, scope, ids) tuple (144 cases) enforcing hover-only minimization.
test("bounded check: hover-only minimization and scope enforcement across all mode, scope, and batch combinations", async () => {
  const h1 = { ...hold, id: "5457700c-a7d1-41ed-9823-2135cb5c81e8", taskId: "d61a0687", pid: 40421, caller: { pid: 40420, started: "linux:1092884" } };
  const h2 = { ...hold, id: "2d80e609-c365-4ac7-a1b4-bda4c944e5e3", taskId: "af108685", pid: 40422, caller: { pid: 40420, started: "linux:1092884" } };
  const holds = [h1, h2];
  const byPid = new Map(holds.map((item) => [item.pid, item]));
  const modes = ["off", "hover", "rows"];
  const scopes = [undefined, "rows", "hover", "all"];
  const batches = [[], [h1.id], [h1.id, h2.id], [h1.id, h1.id]];
  let checked = 0;

  for (const showPurpose of modes) {
    for (const showCommand of modes) {
      for (const scope of scopes) {
        for (const ids of batches) {
          let procCalls = 0;
          const purposeTasks = [];
          const server = createRunTextServer({
            data: "/test/app",
            platform: "linux",
            readHeld: async () => holds,
            proc: {
              birth: async (pid) => {
                procCalls++;
                const match = byPid.get(pid);
                if (match) return { pid: match.pid, parent: match.caller.pid, group: match.pid, started: match.started };
                return { pid: 40420, parent: 40401, group: 40420, started: "linux:1092884" };
              },
              argv: async (pid) => {
                procCalls++;
                const match = byPid.get(pid);
                if (match) return ["bash", "/opt/app/infinitary-load-run", "_group", "40420", "3", "run", "--processors", "2", "--", "npm", "test"];
                return ["bash", "-c", `build-${pid}`];
              },
              cwd: async () => "/test/app/worktrees/d61a0687",
            },
            readPurposes: async (_data, taskId) => {
              purposeTasks.push(taskId);
              return new Map();
            },
          });
          const context = { db: { get: async () => ({ showPurpose, showCommand }) } };
          const query = scope === undefined ? { surface: "rail", ids } : { surface: "rail", ids, scope };
          const answer = await server.read(query, context);

          // Derive expected fields directly from the specification.
          const validScope = scope === undefined || scope === "rows" || scope === "hover";
          const validIds = ids.length > 0 && (scope !== "hover" || ids.length === 1);
          const effectiveScope = scope === "hover" && ids.length === 1 ? "hover" : "rows";
          const wantCmd = validScope && validIds && (showCommand === "rows" || (effectiveScope === "hover" && showCommand === "hover"));
          const wantPurp = validScope && validIds && (showPurpose === "rows" || (effectiveScope === "hover" && showPurpose === "hover"));
          const tag = `${showPurpose}/${showCommand}/${String(scope)}/len=${ids.length}`;

          if (!wantCmd && !wantPurp) {
            assert.deepEqual(answer, [], tag);
            assert.equal(procCalls, 0, `${tag}: reads no proc entries`);
            assert.deepEqual(purposeTasks, [], `${tag}: scans no session files`);
          } else {
            const uniqueIds = [...new Set(ids)];
            assert.deepEqual(answer.map((row) => row.id).sort(), uniqueIds.slice().sort(), tag);
            for (const row of answer) {
              assert.equal("command" in row.text, wantCmd, `${tag}: command presence`);
              assert.equal("folder" in row.text, wantCmd, `${tag}: folder presence`);
              assert.equal("purpose" in row.text, wantPurp, `${tag}: purpose presence`);
            }
            if (!wantPurp) {
              assert.deepEqual(purposeTasks, [], `${tag}: scans no session files when purpose not allowed`);
            } else {
              const expectedTasks = [...new Set(uniqueIds.map((id) => holds.find((item) => item.id === id).taskId))].sort();
              assert.deepEqual(purposeTasks.slice().sort(), expectedTasks, `${tag}: scans only requested tasks`);
            }
          }
          checked++;
        }
      }
    }
  }
  assert.equal(checked, 144);
});

// HERQ-371: stepping a mode down while async reads are in flight cancels the stepped-down field from the response.
test("stepping down settings mid-flight cancels disallowed fields on rows and hover reads", async () => {
  const leader = { pid: hold.pid, parent: hold.caller.pid, group: hold.pid, started: hold.started };
  const argv = ["bash", "/opt/app/infinitary-load-run", "_group", "40420", "3", "run", "--processors", "2", "--", "npm", "test"];
  const cases = [
    {
      name: "rows->hover drops purpose while keeping command",
      before: { showCommand: "rows", showPurpose: "rows" },
      after: { showCommand: "rows", showPurpose: "hover" },
      scope: "rows",
      expected: [{ id: hold.id, taskId: hold.taskId, joined: hold.joined, state: "waiting", text: { command: "npm test", folder: "…/" } }],
    },
    {
      name: "hover->off on both cancels entire response",
      before: { showCommand: "hover", showPurpose: "hover" },
      after: { showCommand: "off", showPurpose: "off" },
      scope: "hover",
      expected: [],
    },
    {
      name: "hover->off on command keeps hover purpose only",
      before: { showCommand: "hover", showPurpose: "hover" },
      after: { showCommand: "off", showPurpose: "hover" },
      scope: "hover",
      expected: [{ id: hold.id, taskId: hold.taskId, joined: hold.joined, state: "waiting", text: { purpose: "Tests", guessed: true } }],
    },
  ];
  for (const item of cases) {
    let settings = item.before;
    const server = createRunTextServer({
      data: "/test/app",
      platform: "linux",
      readHeld: async () => [hold],
      proc: {
        birth: async (pid) => pid === hold.pid ? leader : { ...hold.caller, group: 40420, parent: 40401 },
        argv: async (pid) => pid === hold.pid ? argv : ["bash", "-c", "npm test"],
        cwd: async () => "/test/app/worktrees/d61a0687",
      },
      readPurposes: async () => {
        settings = item.after;
        return new Map();
      },
    });
    const context = { db: { get: async () => settings } };
    const answer = await server.read({ surface: "rail", ids: [hold.id], scope: item.scope }, context);
    assert.deepEqual(answer, item.expected, item.name);
  }
});
