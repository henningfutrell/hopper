// Puts the environment back after a test. In place, never `process.env = { ...saved }`: Node gives a child
// process the real environment, not a plain object put in place of process.env, so after such a swap a
// variable a later test sets never reaches the processes it starts (a fake herdr wrote to an earlier
// test's removed dir).

/** Makes process.env hold exactly `saved` again, in the same object. */
export function restoreEnv(saved: NodeJS.ProcessEnv): void {
  for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
  for (const [key, value] of Object.entries(saved)) if (value !== undefined) process.env[key] = value;
}
