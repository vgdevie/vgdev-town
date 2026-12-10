import { createHash } from "node:crypto";
import path from "node:path";

const portRangeStart = 20_000;
const portRangeSize = 20_000;

export function testPort(offset = 0) {
  const override = process.env.VGDEV_TEST_PORT_BASE;
  const workingDirectory =
    process.platform === "win32"
      ? path.resolve(process.cwd()).toLowerCase()
      : path.resolve(process.cwd());
  const base = override
    ? Number(override)
    : portRangeStart +
      (createHash("sha256").update(workingDirectory).digest().readUInt32BE(0) %
        portRangeSize);
  const port = base + offset;
  if (!Number.isInteger(port) || port < 1024 || port > 65_535) {
    throw new Error(`Invalid test port: ${port}`);
  }
  return port;
}
