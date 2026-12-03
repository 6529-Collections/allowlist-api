import { readdirSync, readFileSync } from 'fs';
import { join, relative } from 'path';

/**
 * allowlist-api verifies 6529.io session tokens with the secret it shares with
 * api.6529.io. It must never issue tokens itself: a token it signs is accepted
 * by api.6529.io too. Its old `/auth/nonce` + `/auth/login` did exactly that
 * after a wallet signed a bare UUID, so they were removed. This test keeps any
 * token-signing route or call from coming back.
 */
// Jest runs from the package root (tests are ES modules, so no __dirname).
const SRC = join(process.cwd(), 'src');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts')
      ? [full]
      : [];
  });
}

describe('allowlist-api issues no auth tokens', () => {
  const files = sourceFiles(SRC).map((file) => ({
    file: relative(SRC, file),
    text: readFileSync(file, 'utf8'),
  }));

  it('has no auth controller', () => {
    const offenders = files
      .filter(({ text }) => /@Controller\(\s*['"`]auth['"`]\s*\)/.test(text))
      .map(({ file }) => file);
    expect(offenders).toEqual([]);
  });

  it('never signs a JWT', () => {
    const offenders = files
      .filter(
        ({ text }) =>
          /\b(jwtService|JwtService)\b[\s\S]*?\.sign(Async)?\(/.test(text) ||
          /\bjwt\.sign\(/.test(text),
      )
      .map(({ file }) => file);
    expect(offenders).toEqual([]);
  });
});
