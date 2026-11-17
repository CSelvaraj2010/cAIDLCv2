import assert from "node:assert/strict";
import test from "node:test";
import { upstreamEvent } from "./audit.js";
import {
  assembleReviewPrompt,
  effectiveReviewClass,
  parseReview,
  reviewFeedback,
  reviewKnowledgeId,
  scopeReviewCap,
  stageReview,
  verdictFor,
} from "./review.js";

const stage = `---
slug: requirements-analysis
phase: inception
reviewer: aidlc-product-lead-agent
review_artifact: requirements
reviewer_max_iterations: 2
review_class: advisory
---
# Requirements analysis
`;

test("a stage's reviewer comes from its front matter; a stage without one has none", () => {
  assert.deepEqual(stageReview(stage), {
    reviewer: "aidlc-product-lead-agent",
    reviewArtifact: "requirements",
    maxIterations: 2,
    reviewClass: "advisory",
  });
  assert.equal(stageReview("---\nslug: build-and-test\n---\n"), null);
  assert.equal(stageReview("# no front matter"), null);
});

test("the scope's review_cap is a ceiling on the stage's class", () => {
  const adversarial = { ...stageReview(stage)!, reviewClass: "adversarial" as const };
  assert.equal(scopeReviewCap("---\nreview_cap: advisory\n---\n"), "advisory");
  assert.equal(scopeReviewCap("---\nreview_cap: none\n---\n"), "none");
  assert.equal(scopeReviewCap("---\nlearnings: on\n---\n"), "adversarial");
  assert.equal(effectiveReviewClass(adversarial, "adversarial"), "adversarial");
  assert.equal(effectiveReviewClass(adversarial, "advisory"), "advisory");
  assert.equal(effectiveReviewClass(adversarial, "none"), "none");
  assert.equal(effectiveReviewClass(stageReview(stage), "adversarial"), "advisory");
  assert.equal(effectiveReviewClass(null, "adversarial"), "none");
  assert.equal(reviewKnowledgeId("aidlc-product-lead-agent"), "product-lead-agent-reviewing");
});

const review = `Here is my review.

## Review

**Verdict:** NOT-READY
**Reviewer:** aidlc-product-lead-agent
**Date:** 2026-11-17T10:00:00Z
**Iteration:** 1
**Verdict Dictated:** no

### Findings

**Prior findings**

| ID | Now | Severity | Note |
|---|---|---|---|

**New findings**

| Severity | Location | Finding | Required action |
|---|---|---|---|
| Critical | requirements.md > FR-2 | FR-2 has no acceptance criterion for \`a\\|b\` input | Add a criterion for piped input |
| Minor | requirements.md > Glossary | "slug" is not defined | Define slug |

### Summary

One critical gap in FR-2.

# Something after the review
`;

test("a review in upstream's format reads into verdict, findings and summary", () => {
  const parsed = parseReview(review);
  assert.equal(parsed.verdict, "NOT-READY");
  assert.equal(parsed.ruleVerdict, "NOT-READY");
  assert.equal(parsed.reviewer, "aidlc-product-lead-agent");
  assert.equal(parsed.iteration, 1);
  assert.equal(parsed.findings.length, 2);
  assert.deepEqual(parsed.findings[0], {
    severity: "Critical",
    location: "requirements.md > FR-2",
    finding: "FR-2 has no acceptance criterion for `a|b` input",
    requiredAction: "Add a criterion for piped input",
  });
  assert.equal(parsed.summary, "One critical gap in FR-2.");
  assert.doesNotMatch(parsed.body, /Something after the review/);
  assert.match(reviewFeedback(parsed), /\[Critical\] requirements\.md > FR-2: .*Required action: Add a criterion/);
});

test("a reply without a review, without a verdict, or NOT-READY without findings is refused", () => {
  assert.throws(() => parseReview("Looks fine to me."), /no ## Review section/);
  assert.throws(() => parseReview("## Review\n\n**Verdict:** maybe\n"), /no READY or NOT-READY verdict/);
  const empty = review.replace(/\| Critical[^\n]*\n\| Minor[^\n]*\n/, "");
  assert.throws(() => parseReview(empty), /needs at least one finding/);
  const ready = parseReview(empty.replace("NOT-READY", "READY"));
  assert.equal(ready.verdict, "READY");
  assert.equal(ready.findings.length, 0);
});

test("the verdict rules: any Critical or more than two Major is NOT-READY", () => {
  assert.equal(verdictFor([{ severity: "Minor" }, { severity: "Major" }, { severity: "Major" }]), "READY");
  assert.equal(verdictFor([{ severity: "Major" }, { severity: "Major" }, { severity: "Major" }]), "NOT-READY");
  assert.equal(verdictFor([{ severity: "Critical" }]), "NOT-READY");
});

test("the review prompt carries the class, the date, the prior findings and the artifact", () => {
  const prompt = assembleReviewPrompt({
    stageId: "requirements-analysis",
    reviewer: { id: "aidlc-product-lead-agent", body: "---\nname: x\n---\nYou are the product lead." },
    guide: "# Reviewing\nCheck criteria.",
    artifactType: "requirements",
    artifactBody: "# Requirements\nFR-1",
    iteration: 2,
    reviewClass: "advisory",
    date: "2026-11-17T10:00:00Z",
    priorFindings: [{ id: "R-01", severity: "Major", finding: "No error case" }],
    intentText: "Fix slugify",
  });
  assert.match(prompt, /This review is ADVISORY/);
  assert.match(prompt, /Date for this review: 2026-11-17T10:00:00Z/);
  assert.match(prompt, /\| R-01 \| Major \| No error case \|/);
  assert.match(prompt, /You are the product lead\./);
  assert.doesNotMatch(prompt, /name: x/);
  assert.match(prompt, /## Artifact under review: requirements\n\n# Requirements\nFR-1/);
});

test("reviews and change requests carry upstream's audit names", () => {
  assert.equal(upstreamEvent("review-requested", {})?.name, "REVIEW_REQUESTED");
  assert.equal(upstreamEvent("review-completed", {})?.name, "REVIEW_COMPLETED");
});
