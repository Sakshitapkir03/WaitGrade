/**
 * @fileoverview Tests the rate-limit rule in `infra/cloudflare/rulesets.json` (#235)
 * and `plan --fail-on-diff` (#491).
 */

import {readFileSync} from 'node:fs';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {
  DEFAULT_RULESETS_PATH,
  type ManagedPhase,
  main,
  parseSyncArgs,
  validateRulesetConfig,
} from './sync-cloudflare-rules.js';

const CONFIG = validateRulesetConfig(
  JSON.parse(readFileSync(DEFAULT_RULESETS_PATH, 'utf8')),
);

/**
 * A Cloudflare API whose live zone matches the config, except for the overrides:
 * `status` fails every request, and `redirectRules` replaces the live redirect rules.
 */
function cloudflareApi(
  overrides: {status?: number; redirectRules?: readonly unknown[]} = {},
) {
  return vi.fn((input: RequestInfo | URL) => {
    const reply = (result: unknown, status = 200) =>
      Promise.resolve(
        new Response(JSON.stringify({success: status === 200, result}), {
          status,
          headers: {'content-type': 'application/json'},
        }),
      );
    if (overrides.status !== undefined) {
      return reply(undefined, overrides.status);
    }
    const path = new URL(String(input)).pathname;
    const phase = /\/rulesets\/phases\/([a-z_]+)\/entrypoint$/.exec(path)?.[1];
    if (phase) {
      const live =
        phase === 'http_request_dynamic_redirect' && overrides.redirectRules
          ? overrides.redirectRules
          : CONFIG.phases[phase as ManagedPhase].rules;
      return reply({rules: live});
    }
    const settings: Record<string, unknown> = {...CONFIG.zone_settings};
    if (path.endsWith('/cache/tiered_cache_smart_topology_enable')) {
      return reply({value: settings.smart_tiered_cache});
    }
    const key = /\/settings\/([a-z0-9_]+)$/.exec(path)?.[1];
    if (key) {
      return reply({value: settings[key]});
    }
    if (path.endsWith('/bot_management')) {
      return reply(CONFIG.bot_management);
    }
    return reply(undefined, 404);
  });
}

/** Splits the rate-limit expression into its included and excluded paths. */
function rateLimitSides(): {included: string; excluded: string} {
  const config = validateRulesetConfig(
    JSON.parse(readFileSync(DEFAULT_RULESETS_PATH, 'utf8')),
  );
  const expression = config.phases.http_ratelimit.rules[0]?.expression ?? '';
  const split = expression.indexOf(' and not (');
  return {
    included: expression.slice(0, split),
    excluded: expression.slice(split),
  };
}

describe('the http_ratelimit rule', () => {
  it('rate-limits the dynamic /changes.xml feed', () => {
    expect(rateLimitSides().included).toContain(
      'http.request.uri.path eq "/changes.xml"',
    );
  });

  it('does not exclude /changes.xml', () => {
    expect(rateLimitSides().excluded).not.toContain('/changes.xml');
  });
});

describe('plan --fail-on-diff', () => {
  beforeEach(() => {
    vi.stubEnv('CLOUDFLARE_API_TOKEN', 'test-token');
    vi.stubEnv('CLOUDFLARE_ZONE_ID', 'zone-1');
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('passes when the live zone matches the config', async () => {
    vi.stubGlobal('fetch', cloudflareApi());

    await expect(main(['--plan', '--fail-on-diff'])).resolves.toBeUndefined();
  });

  it('fails when a live ruleset differs from the config', async () => {
    vi.stubGlobal('fetch', cloudflareApi({redirectRules: []}));

    await expect(main(['--plan', '--fail-on-diff'])).rejects.toThrow(
      'http_request_dynamic_redirect: update',
    );
  });

  it('fails when the live zone cannot be compared', async () => {
    vi.stubGlobal('fetch', cloudflareApi({status: 403}));

    await expect(main(['--plan', '--fail-on-diff'])).rejects.toThrow(
      'Could not compare the live zone with the config',
    );
  });

  it('still passes a plain plan when the live zone differs', async () => {
    vi.stubGlobal('fetch', cloudflareApi({redirectRules: []}));

    await expect(main(['--plan'])).resolves.toBeUndefined();
  });

  it('rejects --fail-on-diff with --apply', () => {
    expect(() => parseSyncArgs(['--apply', '--fail-on-diff'])).toThrow(
      '--fail-on-diff only applies to --plan.',
    );
  });
});
