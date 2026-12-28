/** @fileoverview Proves that lint and format still catch each bad example. */
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {afterAll, beforeAll, describe, expect, it} from 'vitest';

const ROOT = path.resolve(import.meta.dirname, '../..');
const FIXTURES = path.join(import.meta.dirname, 'fixtures');
const BIN = path.join(ROOT, 'node_modules/.bin');
/** The rule that must catch each bad example. */
const RULES: Record<string, string> = {
  'badFileName.ts': 'unicorn(filename-case)',
  'identifier_naming.ts': 'google(naming)',
  'import_type.ts': 'typescript(consistent-type-imports)',
  'interface_over_type_alias.ts': 'typescript(consistent-type-definitions)',
  'jsdoc_on_exports.ts': 'google(export-jsdoc)',
  'no_any.ts': 'typescript(no-explicit-any)',
  'no_array_constructor.ts': 'google(no-array-constructor)',
  'no_const_enum.ts': 'oxc(no-const-enum)',
  'no_default_export.ts': 'import(no-default-export)',
  'no_eval.ts': 'eslint(no-eval)',
  'no_floating_promises.ts': 'typescript(no-floating-promises)',
  'no_mutable_export.ts': 'import(no-mutable-exports)',
  'no_namespace.ts': 'typescript(no-namespace)',
  'no_non_null_assertion.ts': 'typescript(no-non-null-assertion)',
  'no_private_hash.ts': 'google(no-private-identifier)',
  'no_ts_ignore.ts': 'typescript(ban-ts-comment)',
  'no_var.ts': 'eslint(no-var)',
  'no_wrapper_types.ts': 'typescript(no-wrapper-object-types)',
  'only_throw_error.ts': 'typescript(only-throw-error)',
  'parameter_property_misuse.ts': 'typescript(explicit-member-accessibility)',
  'strict_equality.ts': 'eslint(eqeqeq)',
  'switch_default.ts': 'eslint(default-case)',
};
/** These are style errors that only the formatter finds. */
const FORMAT_ONLY = ['semicolons.ts', 'single_quotes.ts'];
/** Not bad itself: `import_type.ts` imports from it. */
const HELPERS = ['import_type_source.ts'];

let work = '';
let findings: string[] = [];

/** Lints a copy, because the real config ignores the bad examples. */
beforeAll(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), 'crumb-lint-'));
  fs.cpSync(FIXTURES, work, {recursive: true});
  fs.cpSync(path.join(ROOT, 'tools'), path.join(work, 'tools'), {
    recursive: true,
  });
  fs.copyFileSync(
    path.join(ROOT, '.oxlintrc.json'),
    path.join(work, '.oxlintrc.json'),
  );
  fs.symlinkSync(
    path.join(ROOT, 'node_modules'),
    path.join(work, 'node_modules'),
  );
  const result = spawnSync(
    path.join(BIN, 'oxlint'),
    ['--deny-warnings', '--no-ignore=vcs', '-f', 'unix', 'bad', 'good', 'src'],
    {cwd: work, encoding: 'utf8'},
  );
  findings = result.stdout.split('\n').map(line => `${path.sep}${line}`);
});

afterAll(() => {
  fs.rmSync(work, {recursive: true, force: true});
});

/** The findings for one example. */
function lint(file: string): string {
  return findings
    .filter(line => line.includes(`${path.sep}${file}:`))
    .join('\n');
}

describe('bad examples', () => {
  it('are all in the list', () => {
    expect(fs.readdirSync(path.join(FIXTURES, 'bad')).sort()).toEqual(
      [...Object.keys(RULES), ...FORMAT_ONLY, ...HELPERS].sort(),
    );
  });

  it.each(Object.entries(RULES))('%s breaks %s', (name, rule) => {
    expect(lint(path.join('bad', name))).toContain(rule);
  });

  it.each(FORMAT_ONLY)('%s breaks the format', name => {
    const config = path.join(ROOT, '.prettierrc.json');
    const args = ['--config', config, '--check', path.join('bad', name)];
    const result = spawnSync(path.join(BIN, 'prettier'), args, {cwd: work});
    expect(result.status).toBe(1);
  });

  it.each(['b2.ts', 'bad_boundary.ts', 'boundary_mcp.ts'])(
    'keeps Hono and MCP out of core: %s',
    name => {
      expect(lint(path.join('src/core', name))).toContain(
        'no-restricted-imports',
      );
    },
  );
});

describe('good examples', () => {
  it('are linted too', () => {
    expect(findings.length).toBeGreaterThan(Object.keys(RULES).length);
    expect(lint('src/outside_allowed.ts')).toContain('google(export-jsdoc)');
  });

  it.each(['good/good.ts', 'src/core/good_core.ts'])('accepts %s', file => {
    expect(lint(file)).not.toContain('Error/');
  });

  it('lets code outside core import Hono', () => {
    expect(lint('src/outside_allowed.ts')).not.toContain(
      'no-restricted-imports',
    );
  });
});
