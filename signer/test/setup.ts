// Every test is hermetic: nothing may reach the network. Code under test gets
// its `fetch` injected; the global one is replaced so that a forgotten
// injection fails loudly instead of calling a real service.
import { beforeEach } from "vitest";

beforeEach(() => {
  globalThis.fetch = () => Promise.reject(new Error("network access in a hermetic test"));
});
