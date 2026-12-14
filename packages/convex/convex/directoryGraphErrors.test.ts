import { afterEach, describe, expect, test, vi } from "vitest";
import { fetchDeltaPage, GraphError, initialDeltaUrl, PERMISSION_MESSAGE, withoutManagerSelect } from "./lib/directoryGraph";

function json(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
}
const noManager = withoutManagerSelect(initialDeltaUrl())!;

afterEach(() => vi.restoreAllMocks());

describe("directory Graph errors", () => {
  test("strips manager only from a first delta page", () => {
    expect(noManager).not.toMatch(/manager/);
    expect(noManager).toMatch(/\$select=id,displayName/);
    expect(withoutManagerSelect(noManager)).toBeNull();
    expect(withoutManagerSelect(`${initialDeltaUrl()}&$skiptoken=abc`)).toBeNull();
  });

  test("401 keeps Microsoft's code, message and WWW-Authenticate, without the secret hint", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchImpl = vi.fn(async () =>
      json({ error: { code: "InvalidAuthenticationToken", message: "Access token validation failure." } }, 401, {
        "WWW-Authenticate": 'Bearer error="invalid_token"',
      }),
    ) as unknown as typeof fetch;
    const error = await fetchDeltaPage(initialDeltaUrl(), "tok", fetchImpl).then(
      () => { throw new Error("expected GraphError"); },
      (e) => e as GraphError,
    );
    expect(error).toBeInstanceOf(GraphError);
    expect(error.kind).toBe("auth");
    expect(error.message).toContain("Graph rejected the request to /users/delta (401): InvalidAuthenticationToken: Access token validation failure.");
    expect(error.message).toContain('WWW-Authenticate: Bearer error="invalid_token"');
    expect(error.message).toContain("User.Read.All");
    expect(error.message).not.toMatch(/client secret/i);
    expect(error.message).not.toContain("tok\"");
    expect(fetchImpl).toHaveBeenCalledTimes(2); // retried once without manager
    expect(console.warn).toHaveBeenCalled();
  });

  test("400 on manager $select retries once without manager and succeeds", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const urls: string[] = [];
    const fetchImpl = (async (url: string) => {
      urls.push(url);
      return url === noManager
        ? json({ value: [{ id: "u1", displayName: "A" }], "@odata.deltaLink": "https://graph.microsoft.com/v1.0/users/delta?$deltatoken=x" })
        : json({ error: { code: "BadRequest", message: "manager not supported" } }, 400);
    }) as unknown as typeof fetch;
    const page = await fetchDeltaPage(initialDeltaUrl(), "tok", fetchImpl);
    expect(urls).toEqual([initialDeltaUrl(), noManager]);
    expect(page.users[0]).toMatchObject({ entraObjectId: "u1", managerEntraId: undefined });
  });

  test("403 stays a permission error and does not retry", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchImpl = vi.fn(async () => json({ error: { code: "Authorization_RequestDenied", message: "Insufficient privileges." } }, 403)) as unknown as typeof fetch;
    const error = await fetchDeltaPage(initialDeltaUrl(), "tok", fetchImpl).then(
      () => { throw new Error("expected GraphError"); },
      (e) => e as GraphError,
    );
    expect(error.kind).toBe("permission");
    expect(error.message.startsWith(PERMISSION_MESSAGE)).toBe(true);
    expect(error.message).toContain("Authorization_RequestDenied");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
