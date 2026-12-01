import assert from "node:assert/strict";
import test from "node:test";
import { intentRepositorySchema, repositoryDirectoriesSchema } from "./repository.js";
import { sparsePatterns } from "./engine-git.js";

test("repository directories (slice 41): repo-relative directories only, trailing slash fine, no globs or escapes", () => {
  assert.deepEqual(repositoryDirectoriesSchema.parse(["services/api/", "libs/core", "services/api"]), ["services/api", "libs/core"]);
  assert.deepEqual(repositoryDirectoriesSchema.parse(["services\\web"]), ["services/web"]);
  for (const bad of ["/etc", "C:/repo", "./src", "src/../..", "src/*", "", "."]) {
    assert.equal(repositoryDirectoriesSchema.safeParse([bad]).success, false, bad);
  }
  assert.deepEqual(sparsePatterns(["services/api", "libs/core/"]), ["/services/api/", "/libs/core/"]);
});

test("an intent's repository choice: base branch optional, directories default to the whole repository", () => {
  assert.deepEqual(intentRepositorySchema.parse({ name: "slugs" }), { name: "slugs", directories: [] });
  assert.equal(intentRepositorySchema.safeParse({ name: "slugs", baseBranch: "release/1.2" }).success, true);
  assert.equal(intentRepositorySchema.safeParse({ name: "slugs", baseBranch: "../main" }).success, false);
});
