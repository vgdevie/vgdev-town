/** Runs check steps; quiet mode hides successful output and prints failures in full. */
import { execFileSync } from "node:child_process";
import fs from "node:fs";

const MAX_OUTPUT_BYTES = 256 * 1024 * 1024;
const DOT_REPORTER = "--test-reporter=dot";

function quietEnvironment() {
  const options = process.env.NODE_OPTIONS ?? "";
  return {
    ...process.env,
    QUIET_TESTS: "1",
    // Node rejects a repeated reporter, and quiet runs are nested.
    NODE_OPTIONS: options.includes(DOT_REPORTER)
      ? options
      : `${options} ${DOT_REPORTER}`.trim(),
  };
}

export function createRunner({ quiet, cwd }) {
  return (label, command, args, { shell = false } = {}) => {
    try {
      execFileSync(command, args, {
        cwd,
        shell,
        env: quiet ? quietEnvironment() : process.env,
        stdio: quiet ? ["ignore", "pipe", "pipe"] : "inherit",
        maxBuffer: MAX_OUTPUT_BYTES,
      });
    } catch (error) {
      const message = `${label} failed with exit code ${error.status ?? "unknown"}.`;
      if (!quiet) throw new Error(message, { cause: error });
      if (error.stdout?.length) fs.writeSync(1, error.stdout);
      if (error.stderr?.length) fs.writeSync(2, error.stderr);
      fs.writeSync(2, `\n${message}\n`);
      process.exit(error.status || 1);
    }
  };
}
