import { afterAll, mock } from 'bun:test';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * `mock.module` for one test file only. Bun rewrites the module's namespace in place and never undoes it, so a mock
 * otherwise reaches every test file that runs later in the same `bun test` process. This keeps a copy of the real
 * exports (taken before the mock, since the namespace is rewritten in place) and puts them back after the file.
 *
 * `from` is the calling file's `import.meta.url`; `specifier` is resolved from it, as an import there would be.
 */
export async function mockModuleForFile(
  from: string,
  specifier: string,
  make: (real: Record<string, any>) => Record<string, unknown>,
): Promise<void> {
  const path = Bun.resolveSync(specifier, dirname(fileURLToPath(from)));
  const real = { ...(await import(path)) };
  mock.module(path, () => make(real));
  afterAll(() => {
    mock.module(path, () => real);
  });
}
