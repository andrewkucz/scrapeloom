import { describe, expect, it } from "vite-plus/test";
import { v1 } from "../server/v1/index.ts";
import { API_GROUPS, curlExample } from "../server/v1/reference.ts";

const endpoints = API_GROUPS.flatMap((group) => group.endpoints);

describe("API reference", () => {
  it("documents every /api/v1 route, and nothing else", () => {
    const routes = new Set(
      v1.routes
        // Middleware is registered for every method.
        .filter((route) => route.method !== "ALL" && route.path !== "/openapi.json")
        .map((route) => `${route.method} ${route.path.replace(/(.)\/$/, "$1")}`),
    );
    expect(endpoints.map((e) => `${e.method} ${e.path}`).sort()).toEqual([...routes].sort());
  });

  it("has unique anchors, and links only to ones that exist", () => {
    const ids = [...API_GROUPS.map((group) => group.id), ...endpoints.map((e) => e.id)];
    expect(new Set(ids).size).toBe(ids.length);
    const links = JSON.stringify(API_GROUPS).matchAll(/\]\(#([^)]+)\)/g);
    for (const [, id] of links) expect(ids).toContain(id);
  });

  it("documents each path parameter, and uses the path in its example", () => {
    for (const { path, pathParams = [], example } of endpoints) {
      const names = [...path.matchAll(/:(\w+)/g)].map((match) => match[1]);
      expect(pathParams.map((param) => param.name)).toEqual(names);
      const pattern = new RegExp(`^${path.replace(/:\w+/g, "[^/:]+")}$`);
      expect((example.path ?? path).split("?")[0]).toMatch(pattern);
    }
  });

  it("writes curl examples with valid JSON bodies", () => {
    for (const endpoint of endpoints) {
      const body = /-d '([^']*)'$/.exec(curlExample(endpoint))?.[1];
      expect(body === undefined ? undefined : JSON.parse(body)).toEqual(endpoint.example.body);
    }
  });
});
