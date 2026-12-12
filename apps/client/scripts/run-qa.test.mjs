import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { normalizeChildExitCode } from "./lib/childLifecycle.mjs";
import { runQa } from "./run-qa.mjs";

function fixture(t) {
  const server = {
    baseUrl: "http://127.0.0.1:43210/",
    fingerprint: { profile: "qa", files: {} },
    owned: true,
    runToken: "owned-run-token",
    close: t.mock.fn(async () => {}),
  };
  const child = new EventEmitter();
  const signalEmitter = new EventEmitter();
  const kill = t.mock.fn(signal => {
    child.signalCode = signal;
    queueMicrotask(() => child.emit("exit", null, signal));
  });
  child.kill = kill;
  const startServer = t.mock.fn(async () => server);
  const spawnImpl = t.mock.fn(() => child);
  t.after(() => {
    assert.equal(server.close.mock.callCount(), 1);
    assert.deepEqual(signalEmitter.eventNames(), []);
  });
  return { child, server, kill, options: { startServer, spawnImpl, signalEmitter } };
}

test("normalizes child failure and signal exits to nonzero", () => {
  assert.equal(normalizeChildExitCode(7, null), 7);
  assert.equal(normalizeChildExitCode(null, "SIGTERM"), 1);
  assert.equal(normalizeChildExitCode(0, null), 0);
});

for (const mode of ["bots", "test"]) {
  const args = mode === "bots" ? [mode] : [mode, "-g", "test name with spaces"];

  test(`${mode} passes only its server URL, identity and literal arguments`, async t => {
    const { server, child, options } = fixture(t);
    const keys = ["BASE_URL", "PW_BASE_URL", "QA_BASE_URL", "QA_SERVER_FINGERPRINT", "QA_SERVER_RUN_TOKEN",
      "QA_EXTERNAL_RUN_TOKEN", "ALLOW_EXTERNAL_QA_SERVER"];
    for (const key of keys) {
      const previous = process.env[key];
      t.after(() => {
        if (previous === undefined) delete process.env[key];
        else process.env[key] = previous;
      });
      process.env[key] = key === "ALLOW_EXTERNAL_QA_SERVER" ? "1" : "stale";
    }
    const running = runQa(args, options);
    queueMicrotask(() => { child.exitCode = 0; child.emit("exit", 0, null); });
    assert.equal(await running, 0);
    const [command, [script, ...forwarded], { env, shell }] = options.spawnImpl.mock.calls[0].arguments;
    assert.equal(command, process.execPath);
    assert.ok(!shell);
    if (mode === "bots") {
      const [config] = options.startServer.mock.calls[0].arguments;
      assert.equal(config.allowExternal, false);
      assert.equal(config.baseUrlOverride, null);
      assert.equal(config.profile, "bot-smoke");
      assert.match(script, /bot-intelligence-smoke\.mjs$/);
      assert.deepEqual(forwarded, []);
    } else {
      assert.match(script, /cli\.js$/);
      assert.deepEqual(forwarded, args);
    }
    assert.equal(env.BASE_URL, mode === "bots" ? server.baseUrl : undefined);
    assert.equal(env.PW_BASE_URL, mode === "test" ? server.baseUrl : undefined);
    assert.equal(env.QA_BASE_URL, undefined);
    assert.equal(env.ALLOW_EXTERNAL_QA_SERVER, undefined);
    assert.equal(env.QA_EXTERNAL_RUN_TOKEN, undefined);
    assert.equal(env.QA_SERVER_RUN_TOKEN, server.runToken);
    assert.equal(env.QA_SERVER_FINGERPRINT, JSON.stringify(server.fingerprint));
  });

  test(`${mode} propagates a child failure`, async t => {
    const { child, options } = fixture(t);
    const running = runQa(args, options);
    queueMicrotask(() => { child.exitCode = 7; child.emit("exit", 7, null); });
    assert.equal(await running, 7);
  });

  test(`${mode} closes the server when spawning fails`, async t => {
    const { child, options } = fixture(t);
    const running = runQa(args, options);
    queueMicrotask(() => child.emit("error", new Error("spawn failed")));
    await assert.rejects(running, /spawn failed/);
  });

  for (const signal of ["SIGINT", "SIGTERM"]) {
    test(`${mode} forwards ${signal} and closes the server`, async t => {
      const { kill, options } = fixture(t);
      const running = runQa(args, options);
      queueMicrotask(() => options.signalEmitter.emit(signal));
      assert.equal(await running, 1);
      assert.deepEqual(kill.mock.calls.map(call => call.arguments), [[signal]]);
    });
  }

  for (const hung of [false, true]) {
    test(`${mode} terminates a timed-out child (hung=${hung})`, async t => {
      const { kill, options } = fixture(t);
      if (hung) kill.mock.mockImplementationOnce(() => {});
      assert.equal(await runQa(args, { ...options, childTimeoutMs: 1, killGraceMs: 5 }), 1);
      assert.deepEqual(kill.mock.calls.map(call => call.arguments[0]), hung ? ["SIGTERM", "SIGKILL"] : ["SIGTERM"]);
    });
  }
}

test("bot smoke rejects an unidentified server without spawning", async t => {
  const { server, options } = fixture(t);
  server.runToken = null;
  await assert.rejects(runQa(["bots"], options), /missing its run token/);
  assert.equal(options.spawnImpl.mock.callCount(), 0);
});
