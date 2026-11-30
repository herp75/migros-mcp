/**
 * The server stops at once on SIGTERM and SIGINT. In a container it runs as
 * PID 1, which Linux gives no default action for these signals, so without a
 * handler `docker stop` would wait 10 s and then kill it. Outside a container
 * an unhandled SIGTERM ends the process with no exit code, so exit code 0
 * shows that the server's own handler ran.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

function stopWith(signal: NodeJS.Signals): Promise<{ code: number | null; signal: string | null; ms: number }> {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "migros-signal-test-"));
  const child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
    env: {
      PATH: process.env.PATH ?? "",
      HOME: home,
      XDG_CONFIG_HOME: home,
      APPDATA: home,
      TMPDIR: os.tmpdir(),
      TEMP: os.tmpdir(),
      TMP: os.tmpdir(),
    },
    stdio: ["pipe", "pipe", "pipe"],
  });

  return new Promise((resolve, reject) => {
    let sentAt = 0;
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`server did not stop within 20 s after ${signal}: ${stderr}`));
    }, 20_000);
    child.stderr.on("data", (d) => (stderr += d));
    child.on("exit", (code, sig) => {
      clearTimeout(timer);
      fs.rmSync(home, { recursive: true, force: true });
      resolve({ code, signal: sig, ms: Date.now() - sentAt });
    });
    // Signal only once the server has answered, so the handler is installed.
    child.stdout.once("data", () => {
      sentAt = Date.now();
      child.kill(signal);
    });
    // stdin stays open, as with a real client: only the signal can end it.
    child.stdin.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "0" } },
      }) + "\n"
    );
  });
}

describe("stopping the server", () => {
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    it(`exits cleanly and at once on ${signal}`, async () => {
      const r = await stopWith(signal);
      assert.equal(r.signal, null, `ended by the signal itself, not by the server's handler`);
      assert.equal(r.code, 0);
      assert.ok(r.ms < 2000, `took ${r.ms} ms`);
    });
  }
});
