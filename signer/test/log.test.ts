import { afterEach, describe, expect, it, vi } from "vitest";
import { silentLogger, stdoutLogger } from "../src/log.js";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the logger", () => {
  it("writes one JSON line per event with Cloud Logging's severity", () => {
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    stdoutLogger.info("signed", { nonce: 7 });
    stdoutLogger.warn("key-unavailable");
    expect(write.mock.calls.map((args) => args[0])).toEqual([
      '{"severity":"INFO","event":"signed","nonce":7}\n',
      '{"severity":"WARNING","event":"key-unavailable"}\n',
    ]);
  });

  it("has a silent twin", () => {
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    silentLogger.info("x");
    silentLogger.warn("y");
    expect(write).not.toHaveBeenCalled();
  });
});
