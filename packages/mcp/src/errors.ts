/** A graph write the agent can correct and retry. */
export class GraphWriteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GraphWriteError";
  }
}
