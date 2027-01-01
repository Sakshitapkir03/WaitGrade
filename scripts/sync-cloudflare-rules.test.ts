/**
 * @fileoverview Tests that the rate-limit rule in `infra/cloudflare/rulesets.json`
 * covers the dynamic `/changes.xml` feed (#235).
 */

import {readFileSync} from 'node:fs';
import {describe, expect, it} from 'vitest';
import {
  DEFAULT_RULESETS_PATH,
  validateRulesetConfig,
} from './sync-cloudflare-rules.js';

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
