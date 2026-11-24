declare module "*sim_core.js" {
  export default function initialize(): Promise<unknown>;
  export function coreVersion(): string;
  export function echoBuffer(buffer: Uint8Array): Uint8Array;
}
