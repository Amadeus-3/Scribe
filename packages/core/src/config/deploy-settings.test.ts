import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EnvSchema } from './env';

const read = (path: string) =>
  readFileSync(new URL(`../../../../${path}`, import.meta.url), 'utf8');

const namesIn = (text: string, pattern: RegExp) =>
  [...text.matchAll(pattern)].map((match) => match[1] ?? '');

/** The settings the server's compose file itself gives a service. */
function givenTo(service: string): string[] {
  const [, block = ''] = read('docker-compose.prod.yml').split(`\n  ${service}:\n`);
  const own = block.split(/\n {2}\S/)[0] ?? '';
  return namesIn(own, /^ {6}([A-Z][A-Z0-9_]*):/gm);
}

describe('settings on the server', () => {
  const required = Object.entries(EnvSchema.shape)
    .filter(([, field]) => !field.isOptional())
    .map(([name]) => name);
  /** Every service also gets the .env file, which is made from this example. */
  const inEnvFile = namesIn(read('deploy/env.production.example'), /^([A-Z][A-Z0-9_]*)=/gm);

  // Reading any setting checks all of them, so one that is missing stops every
  // job that needs the AI key or a site's login, long after the start went well.
  it.each(['web', 'worker', 'renderer'])('gives %s everything the code requires', (service) => {
    const given = new Set([...inEnvFile, ...givenTo(service)]);
    expect(required.filter((name) => !given.has(name))).toEqual([]);
  });
});
