import assert from "node:assert/strict";
import { test } from "node:test";
import { createGatewayLookup } from "./dns-fallback.mjs";

const dnsError = Object.assign(new Error("System DNS failed"), { code: "ENOTFOUND" });
const failingLookup = (hostname, options, callback) => callback(dnsError);
const invoke = (lookup, hostname, options = {}) => new Promise((resolve, reject) => {
  lookup(hostname, options, (error, address, family) => {
    if (error) reject(error);
    else resolve({ address, family });
  });
});

test("preserves successful system DNS without querying public DNS", async () => {
  const lookup = createGatewayLookup(
    (hostname, options, callback) => callback(null, "192.0.2.10", 4),
    {},
  );
  assert.deepEqual(await invoke(lookup, "api.github.com"), { address: "192.0.2.10", family: 4 });
});

test("falls back for GitHub and Copilot with all-address lookup", async () => {
  const queries = [];
  const lookup = createGatewayLookup(failingLookup, {
    resolve4: async (hostname) => { queries.push(hostname); return ["192.0.2.20"]; },
    resolve6: async () => { throw new Error("No IPv6"); },
  });
  for (const hostname of ["github.com", "api.github.com", "api.githubcopilot.com", "api.business.githubcopilot.com"]) {
    assert.deepEqual(await invoke(lookup, hostname, { all: true }), {
      address: [{ address: "192.0.2.20", family: 4 }], family: undefined,
    });
  }
  assert.equal(queries.length, 4);
});

test("never sends unrelated or misleading domains to public DNS", async () => {
  const lookup = createGatewayLookup(failingLookup, {});
  for (const hostname of ["internal.company.local", "localhost", "api.github.com.attacker.test", "fakegithubcopilot.com"]) {
    await assert.rejects(invoke(lookup, hostname), (error) => error === dnsError);
  }
});

test("respects IPv4 and IPv6 family requests", async () => {
  for (const family of [4, 6]) {
    const address = family === 4 ? "192.0.2.30" : "2001:db8::30";
    const lookup = createGatewayLookup(failingLookup, {
      [`resolve${family}`]: async () => [address],
    });
    assert.deepEqual(await invoke(lookup, "api.github.com", { family }), { address, family });
    assert.deepEqual(await invoke(lookup, "api.github.com", family), { address, family });
  }
});

test("preserves errors when public DNS also fails", async () => {
  const lookup = createGatewayLookup(failingLookup, {
    resolve4: async () => { throw new Error("Timeout"); },
    resolve6: async () => [],
  });
  await assert.rejects(invoke(lookup, "api.github.com"), (error) => error === dnsError);
});

test("does not fall back for non-DNS errors", async () => {
  const error = Object.assign(new Error("Invalid request"), { code: "EINVAL" });
  const lookup = createGatewayLookup((hostname, options, callback) => callback(error), {});
  await assert.rejects(invoke(lookup, "api.github.com"), (actual) => actual === error);
});

test("falls back for temporary resolver failures", async () => {
  const error = Object.assign(new Error("Temporary failure"), { code: "EAI_AGAIN" });
  const lookup = createGatewayLookup((hostname, options, callback) => callback(error), {
    resolve4: async () => ["192.0.2.40"],
  });
  assert.deepEqual(await invoke(lookup, "api.github.com", { family: 4 }), {
    address: "192.0.2.40", family: 4,
  });
});

test("falls back when system DNS stalls and ignores its late result", { timeout: 1000 }, async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  let finishSystemLookup;
  let callbacks = 0;
  const lookup = createGatewayLookup((hostname, options, callback) => { finishSystemLookup = callback; }, {
    resolve4: async () => ["192.0.2.50"],
  });
  const result = new Promise((resolve, reject) => {
    lookup("api.github.com", { family: 4 }, (error, address, family) => {
      callbacks++;
      if (error) reject(error);
      else resolve({ address, family });
    });
  });
  context.mock.timers.tick(2000);
  assert.deepEqual(await result, { address: "192.0.2.50", family: 4 });
  finishSystemLookup(null, "192.0.2.99", 4);
  assert.equal(callbacks, 1);
});
