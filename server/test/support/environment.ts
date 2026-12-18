/**
 * Environment-variable helpers shared by the tests that need to control
 * process.env for a block of work (e.g. the first-administrator seed
 * variables read by openDatabase). The save/restore pattern lives here so
 * every test file uses one implementation and never leaks a variable into
 * the next test.
 */

/**
 * Runs `run` with the given environment variables applied — an undefined
 * value removes the variable — then restores the previous environment, so
 * other tests stay unaffected.
 *
 * @param entries Environment variables to apply; a key mapped to undefined
 *   is removed for the duration of `run`.
 * @param run The test body to run with the environment active.
 * @returns Whatever the test body resolves to (including a promise, which
 *   the caller should await).
 */
export function withEnvironmentVariables<T>(
  entries: Record<string, string | undefined>,
  run: () => T,
): T {
  const previousValues = Object.entries(entries).map(
    ([name]) => [name, process.env[name]] as const,
  );
  for (const [name, value] of Object.entries(entries)) {
    if (value === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = value;
    }
  }
  try {
    return run();
  } finally {
    for (const [name, previousValue] of previousValues) {
      if (previousValue === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = previousValue;
      }
    }
  }
}