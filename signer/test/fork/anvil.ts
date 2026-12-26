// A local anvil for the fork tests and the capture, from npm.
//
// How anvil from npm gets its binary with install scripts off (.npmrc):
// `@foundry-rs/anvil` lists one optional dependency per platform
// (`@foundry-rs/anvil-linux-amd64` and so on), each shipping the binary as a
// plain file in its tarball (`bin/anvil`, mode 755). pnpm installs the one
// for this machine like any package; no script runs. The wrapper's own
// postinstall only downloads a binary when that package is missing, and is
// not needed. This file finds the platform package's binary and runs it.

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const PLATFORMS: Record<string, string> = {
  "linux-x64": "linux-amd64",
  "linux-arm64": "linux-arm64",
  "darwin-x64": "darwin-amd64",
  "darwin-arm64": "darwin-arm64",
};

export const MISSING_ANVIL = "anvil is not installed (pnpm install should bring @foundry-rs/anvil's platform package)";

/** The anvil binary of this platform's package, or null when there is none. */
export function anvilBinary(): string | null {
  const platform = PLATFORMS[`${process.platform}-${process.arch}`];
  if (platform === undefined) return null;
  try {
    const require = createRequire(import.meta.url);
    const wrapper = require.resolve("@foundry-rs/anvil/package.json");
    const fromWrapper = createRequire(wrapper);
    const binary = join(dirname(fromWrapper.resolve(`@foundry-rs/anvil-${platform}/package.json`)), "bin", "anvil");
    return existsSync(binary) ? binary : null;
  } catch {
    return null;
  }
}

export interface RunningAnvil {
  readonly url: string;
  stop(): Promise<void>;
}

/** Starts anvil on a free local port; the arguments say what it holds. */
export function startAnvil(args: readonly string[], timeoutMs = 60_000): Promise<RunningAnvil> {
  const binary = anvilBinary();
  if (binary === null) return Promise.reject(new Error(MISSING_ANVIL));
  const child: ChildProcess = spawn(binary, ["--host", "127.0.0.1", "--port", "0", ...args], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  return new Promise((resolve, reject) => {
    let output = "";
    let started = false;
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`anvil did not start within ${timeoutMs} ms`));
    }, timeoutMs);
    // Once it serves, its log is drained and dropped (a full pipe would block it).
    const onData = (chunk: Buffer) => {
      if (started) return;
      output += chunk.toString();
      // anvil prints "Listening on 127.0.0.1:<port>" once it serves.
      const match = /Listening on (127\.0\.0\.1:\d+)/.exec(output);
      if (match !== null) {
        started = true;
        clearTimeout(timer);
        resolve({
          url: `http://${match[1] as string}`,
          stop: () =>
            new Promise((done) => {
              if (child.exitCode !== null) {
                done();
                return;
              }
              child.once("exit", () => {
                done();
              });
              child.kill("SIGTERM");
            }),
        });
      }
    };
    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);
    child.once("exit", (code) => {
      if (started) return;
      clearTimeout(timer);
      // Anvil's own error text may quote a fork URL; the caller's relay URL is local and holds no key.
      reject(new Error(`anvil exited with ${code}: ${output.slice(-500)}`));
    });
  });
}

/** A fetch that reaches only this machine: the fork tests and anvil never touch a network. */
export function localFetch(realFetch: typeof fetch): typeof fetch {
  return (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith("http://127.0.0.1:")) return Promise.reject(new Error(`a fork test reached for ${url}`));
    return realFetch(input, init);
  };
}
