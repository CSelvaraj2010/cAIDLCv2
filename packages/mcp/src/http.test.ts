import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import {
  artifactSchema,
  artifactWriteSchema,
  type Artifact,
  type ArtifactStore,
  type ArtifactWrite,
  type Graph,
  type GraphCurrent,
  type GraphLink,
  type GraphProjection,
} from "@caidlc/core";
import { serveGraphHttp } from "./server.js";
import type { McpScope } from "./handlers.js";

const scope: McpScope = {
  intentId: "8b1b0a4e-2d3c-4f5a-9b6c-7d8e9f0a1b2c",
  executionId: "run_http",
  stageInstanceId: "run_http:author",
  stageId: "author",
  spaceId: null,
};

const token = "stage-bearer-token-value";

test("http mcp rejects a missing or wrong bearer before any write", async () => {
  const artifacts = new MemoryArtifacts();
  const server = await serveGraphHttp({
    artifacts,
    graph: new MemoryGraph(),
    scope,
    role: "author",
    token,
  });
  try {
    const missing = await fetch(server.url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    const missingBody = await missing.text();
    assert.equal(missing.status, 401);
    assert.equal(missingBody.includes(token), false);

    const wrong = await fetch(server.url, {
      method: "POST",
      headers: { authorization: "Bearer wrong-bearer-token-value", "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(wrong.status, 401);
    assert.equal(artifacts.rows.length, 0);
  } finally {
    await server.close();
  }
});

test("http mcp author can create an artifact and a reader cannot", async () => {
  const artifacts = new MemoryArtifacts();
  const author = await serveGraphHttp({
    artifacts,
    graph: new MemoryGraph(),
    scope,
    role: "author",
    token,
  });
  try {
    const client = await openClient(author.url, token);
    try {
      const listed = await client.listTools();
      const names = listed.tools.map((tool) => tool.name);
      assert.equal(names.includes("get_artifact"), true);
      assert.equal(names.includes("create_artifact"), true);
      const result = await client.callTool({
        name: "create_artifact",
        arguments: {
          artifactType: "requirements-analysis",
          id: "requirements-analysis",
          title: "Requirements",
          content: "Login is required.\n",
        },
      });
      assert.notEqual(result.isError, true);
      const stored = artifacts.rows[0];
      assert.ok(stored);
      assert.equal(stored.stage, "requirements-analysis");
      assert.equal(stored.sessionId, scope.intentId);
      assert.equal(stored.executionId, scope.executionId);
      assert.equal(stored.stageInstanceId, scope.stageInstanceId);
      assert.equal(stored.artifactType, "requirements-analysis");
      assert.equal(stored.body, "Login is required.\n");
    } finally {
      await client.close();
    }
  } finally {
    await author.close();
  }

  const reader = await serveGraphHttp({
    artifacts,
    graph: new MemoryGraph(),
    scope,
    role: "reader",
    token,
  });
  try {
    const client = await openClient(reader.url, token);
    try {
      const listed = await client.listTools();
      assert.equal(
        listed.tools.some((tool) => tool.name === "create_artifact"),
        false,
      );
    } finally {
      await client.close();
    }
  } finally {
    await reader.close();
  }
});

test("a short bearer is refused and close stops the port", async () => {
  const artifacts = new MemoryArtifacts();
  await assert.rejects(
    serveGraphHttp({ artifacts, graph: new MemoryGraph(), scope, role: "author", token: "short" }),
    /MCP bearer token is missing/,
  );
  const server = await serveGraphHttp({
    artifacts,
    graph: new MemoryGraph(),
    scope,
    role: "author",
    token,
  });
  const url = server.url;
  await server.close();
  await assert.rejects(fetch(url, { method: "POST" }));
});

async function openClient(url: string, bearer: string): Promise<Client> {
  const client = new Client({ name: "caidlc-http-test", version: "0.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { Authorization: `Bearer ${bearer}` } },
  });
  await client.connect(transport);
  return client;
}

class MemoryArtifacts implements ArtifactStore {
  rows: Artifact[] = [];

  async write(input: ArtifactWrite): Promise<Artifact> {
    const write = artifactWriteSchema.parse(input);
    const version =
      this.rows.filter((row) => row.sessionId === write.sessionId && row.stage === write.stage).length + 1;
    this.rows = this.rows.map((row) =>
      row.sessionId === write.sessionId && row.stage === write.stage && row.supersededAt === null
        ? { ...row, supersededAt: "2026-11-11T00:00:01.000Z" }
        : row,
    );
    const artifact = artifactSchema.parse({
      id: randomUUID(),
      sessionId: write.sessionId,
      stage: write.stage,
      version,
      body: write.body,
      executionId: write.executionId,
      stageInstanceId: write.stageInstanceId,
      createdAt: "2026-11-11T00:00:02.000Z",
      supersededAt: null,
      artifactType: write.artifactType ?? null,
      title: write.title ?? null,
      props: write.props ?? {},
    });
    this.rows.push(artifact);
    return artifact;
  }

  async get(id: string): Promise<Artifact | undefined> {
    return this.rows.find((row) => row.id === id);
  }

  async currentByStage(sessionId: string, stage: string): Promise<Artifact | undefined> {
    return this.rows.find((row) => row.sessionId === sessionId && row.stage === stage && row.supersededAt === null);
  }

  async listCurrent(sessionId: string, artifactType?: string): Promise<Artifact[]> {
    return this.rows.filter(
      (row) =>
        row.sessionId === sessionId &&
        row.supersededAt === null &&
        (artifactType === undefined || row.artifactType === artifactType),
    );
  }
}

class MemoryGraph implements Graph {
  async migrate(): Promise<void> {}

  async check(): Promise<void> {}

  async project(): Promise<GraphProjection> {
    return { sections: 0, items: 0, edges: 0 };
  }

  async current(intentId: string): Promise<GraphCurrent> {
    return { intentId, sections: [], items: [], edges: [] };
  }

  async link(_input: GraphLink): Promise<void> {}
}
