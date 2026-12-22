const given = new WeakMap();

/**
 * Runs `step` once the test has ended, the step given last first, so a program stops before the folder it works in goes.
 * Every step runs, whichever fail, and the test then fails with what they threw. Node's own t.after skips a test's later
 * steps once one fails, and a program that such a step would have stopped can keep the test's file from ending.
 */
export function cleanUp(t, step) {
  if (!given.has(t)) {
    const steps = [];
    given.set(t, steps);
    t.after(async () => {
      const failures = [];
      while (steps.length) {
        try {
          await steps.pop()();
        } catch (error) {
          failures.push(error);
        }
      }
      if (failures.length === 1) throw failures[0];
      if (failures.length) throw new AggregateError(failures, `${failures.length} clean-up steps failed`);
    });
  }
  given.get(t).push(step);
}
