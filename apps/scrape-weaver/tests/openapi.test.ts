import { describe, expect, it } from "vite-plus/test";
import { OPERATIONS, requestSchema } from "../server/v1/openapi.ts";
import { API_GROUPS, type ApiField } from "../server/v1/reference.ts";
import { create } from "../server/scrapers/store.ts";
import { apiToken, call, makeSite, makeUser } from "./helpers.ts";

const endpoints = API_GROUPS.flatMap((group) => group.endpoints);

describe("GET /api/v1/openapi.json", () => {
  it("answers without a token, from any origin, with this server's address", async () => {
    const res = await call("/api/v1/openapi.json");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(res.body.openapi).toBe("3.1.0");
    expect(res.body.servers).toEqual([{ url: "https://weaver.test/api/v1" }]);
    expect(JSON.stringify(res.body)).not.toContain("weaver.example.com");
  });

  it("has every endpoint, and only references that resolve", async () => {
    const { body } = await call("/api/v1/openapi.json");
    const operations = Object.entries<Record<string, object>>(body.paths).flatMap(([path, item]) =>
      Object.keys(item).map((method) => `${method.toUpperCase()} ${path}`),
    );
    expect(operations.sort()).toEqual(
      endpoints.map((e) => `${e.method} ${e.path.replace(/:(\w+)/g, "{$1}")}`).sort(),
    );
    expect(Object.keys(OPERATIONS).sort()).toEqual(endpoints.map((e) => e.id).sort());
    const refs = [...JSON.stringify(body).matchAll(/"\$ref":"([^"]+)"/g)].map((m) => m[1]!);
    expect(refs.length).toBeGreaterThan(20);
    for (const ref of refs) {
      expect(ref).toMatch(/^#\/components\/schemas\//);
      expect(body.components.schemas).toHaveProperty([ref.split("/").at(-1)!]);
    }
  });
});

describe("the reference and the schemas", () => {
  it("agree on every parameter, and which are required", () => {
    // `want.kind: "oauth"` and the like explain one field's variants.
    const documented = (fields: ApiField[] = []) =>
      fields
        .filter((field) => !field.name.includes(":"))
        .map((field) => `${field.name}${field.required ? "*" : ""}`)
        .sort();
    for (const endpoint of endpoints) {
      for (const part of ["query", "body"] as const) {
        const schema = OPERATIONS[endpoint.id]![part];
        const { properties = {}, required = [] } = schema ? requestSchema(schema) : {};
        const accepted = Object.keys(properties)
          .map((name) => `${name}${required.includes(name) ? "*" : ""}`)
          .sort();
        expect(documented(endpoint[part]), `${endpoint.id} ${part}`).toEqual(accepted);
      }
    }
  });

  it("accept every example", () => {
    for (const { id, example } of endpoints) {
      const { body, response } = OPERATIONS[id]!;
      // Parsing drops unknown fields, so equality also catches extra ones.
      expect(response.parse(example.response), id).toEqual(example.response);
      if (body) expect(body.safeParse(example.body).success, id).toBe(true);
    }
  });

  it("describe what the server really answers", async () => {
    const user = await makeUser();
    const token = await apiToken(user.id);
    await makeSite(user.id);
    await create(user.id, {
      text: '{"name":"x","source":{"type":"json","url":"https://a.example"},"extract":{"path":"/x"},"example":1}',
      format: "json",
    });
    const check = async (id: string, path: string, body?: unknown) => {
      const res = await call(`/api/v1${path}`, { token, body });
      expect(res.status, id).toBeLessThan(300);
      expect(OPERATIONS[id]!.response.parse(res.body), id).toEqual(res.body);
      return res.body;
    };
    await check("get-me", "/me");
    const login = await check("create-connection", "/connections", { site: "shop", label: "A" });
    await check("list-connections", "/connections");
    await check("get-connection", `/connections/${login.id}`);
    await check("list-sites", "/sites");
    await check("get-site", "/sites/shop");
    await check("list-capabilities", "/sites/shop/capabilities");
    await check("list-scrapers", "/scrapers");
    await check("list-oauth-apps", "/oauth-apps");
    const session = await check("create-connect-session", "/connect-sessions", {
      want: { kind: "site", site: "shop" },
    });
    await check("get-connect-session", `/connect-sessions/${session.id}`);
  });
});
