// The metadata server's token, against a fixture written from Google's
// documentation (not a live call): GET …/service-accounts/default/token with
// `Metadata-Flavor: Google` -> { access_token, expires_in, token_type }.

import { describe, expect, it } from "vitest";
import { MetadataServerToken } from "../src/google/access-token.js";
import { FakeFetch, json } from "./support/fake-fetch.js";

const documented = (token: string) => json(200, { access_token: token, expires_in: 3599, token_type: "Bearer" });

describe("MetadataServerToken", () => {
  it("asks the metadata server with its header, and reuses the token until a minute before it expires", async () => {
    let now = 1_000_000;
    const fetch = new FakeFetch().answer(documented("ya29.one"), documented("ya29.two"));
    const tokens = new MetadataServerToken(fetch.fetch, () => now);

    expect(await tokens.token()).toBe("ya29.one");
    expect(fetch.requests[0]).toEqual({
      url: "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token",
      method: "GET",
      headers: { "Metadata-Flavor": "Google" },
      body: undefined,
    });
    now += 3_500_000;
    expect(await tokens.token()).toBe("ya29.one");
    now += 100_000;
    expect(await tokens.token()).toBe("ya29.two");
    expect(fetch.requests).toHaveLength(2);
  });

  it.each([
    ["no token", { expires_in: 3599, token_type: "Bearer" }],
    ["an empty token", { access_token: "", expires_in: 3599, token_type: "Bearer" }],
    ["no lifetime", { access_token: "t", token_type: "Bearer" }],
    ["another token type", { access_token: "t", expires_in: 3599, token_type: "MAC" }],
  ])("refuses an answer with %s", async (_name, body) => {
    const fetch = new FakeFetch().answer(json(200, body));
    await expect(new MetadataServerToken(fetch.fetch).token()).rejects.toThrow(/unexpected response shape/);
  });
});
