import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import YAML from 'js-yaml';

// express-openapi-validator validates request bodies with Ajv `useDefaults:
// true` (not configurable). A `default:` in a request-body schema is written
// INTO the body before the route sees it, so a partial settings write resets
// every omitted defaulted field. Settings routes merge partial bodies onto the
// stored values, so their body schemas must not carry defaults; the route and
// settings layers own the fallbacks.
// One-shot actions that persist nothing may keep their defaults.
const ALLOWED = new Set(['POST /settings/readarr/diagnose testAdd']);

type Node = Record<string, unknown>;

describe('settings request bodies', () => {
  it('carry no schema defaults that the validator would inject', () => {
    const spec = YAML.load(
      readFileSync(path.join(process.cwd(), 'seerr-api.yml'), 'utf8')
    ) as Node;
    const resolve = (ref: string) =>
      ref
        .replace('#/', '')
        .split('/')
        .reduce<Node>((node, key) => node[key] as Node, spec);

    const injected: string[] = [];
    const walk = (node: unknown, route: string, seen: Set<string>) => {
      if (!node || typeof node !== 'object') return;
      const current = node as Node;
      if (typeof current.$ref === 'string') {
        if (seen.has(current.$ref)) return;
        walk(resolve(current.$ref), route, new Set([...seen, current.$ref]));
        return;
      }
      const properties = current.properties as Record<string, Node> | undefined;
      for (const [name, property] of Object.entries(properties ?? {})) {
        if (property && typeof property === 'object' && 'default' in property) {
          const entry = `${route} ${name}`;
          if (!ALLOWED.has(entry)) injected.push(entry);
        }
      }
      for (const [key, value] of Object.entries(current)) {
        if (key !== 'default') walk(value, route, seen);
      }
    };

    const paths = spec.paths as Record<string, Record<string, Node>>;
    for (const [route, operations] of Object.entries(paths)) {
      if (!route.startsWith('/settings')) continue;
      for (const [method, operation] of Object.entries(operations)) {
        const body = (operation?.requestBody as Node | undefined)?.content as
          Record<string, Node> | undefined;
        const schema = body?.['application/json']?.schema;
        if (schema) walk(schema, `${method.toUpperCase()} ${route}`, new Set());
      }
    }

    assert.deepEqual(injected, []);
  });
});
