import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import * as anvil from "./support/anvil.js";

describe("anvil's well-known keys", () => {
  it.each([
    [anvil.ANVIL_KEY_0, anvil.ANVIL_ADDRESS_0],
    [anvil.ANVIL_KEY_1, anvil.ANVIL_ADDRESS_1],
    [anvil.ANVIL_KEY_2, anvil.ANVIL_ADDRESS_2],
  ])("key %s gives address %s", (key, address) => {
    expect(privateKeyToAccount(key).address).toBe(address);
  });
});
