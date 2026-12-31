#!/usr/bin/env node
/**
 * scripts/review-gates.mts — deterministic GitHub Actions review-gate helper.
 *
 * Enforces three lightweight governance gates on GitHub Free private repos:
 *   1. review-gates / issue-author-review (non-draft PRs): requests review from
 *      distinct non-PR-author issue authors (closing keywords + scoped branch
 *      prefix), maintains one idempotent reminder comment, and accepts either
 *      their APPROVED review or `@IBruteDude`'s `/override-author-review <reason>`.
 *   2. review-gates / maintainer-merge-gate (non-draft PRs targeting `main`):
 *      requires `pr.author === IBruteDude` or `@IBruteDude` APPROVED review on
 *      the exact current `head.sha`.
 *   3. main-push-alarm (`push` to `main`): verifies every pushed commit was
 *      either pushed by `IBruteDude` or landed via a merged PR authored by or
 *      fresh-HEAD approved by `IBruteDude`; otherwise opens a `needs-triage`
 *      alert issue assigned to `IBruteDude` and exits non-zero.
 *
 * Runs natively on Node 26 LTS (compatible with Node 22+) with zero dependencies.
 */

import { readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const CLOSING_KEYWORD_RE =
  /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s*(?:([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+))?#(\d+)\b/gi;
const SCOPED_BRANCH_RE = /^(?:[A-Za-z0-9-]+\/)?(\d+)-[a-z0-9]/;

function stripFencedCodeBlocks(markdown: string): string {
  const lines = markdown.split(/\r?\n/);
  const kept: string[] = [];
  let activeFenceChar: string | null = null;
  let activeFenceLen = 0;

  for (const line of lines) {
    const match = /^\s*(`{3,}|~{3,})/.exec(line);
    if (match) {
      const marker = match[1] ?? "";
      const char = marker[0] ?? "";
      if (activeFenceChar === null) {
        activeFenceChar = char;
        activeFenceLen = marker.length;
        continue;
      }
      if (char === activeFenceChar && marker.length >= activeFenceLen && /^\s*(?:`{3,}|~{3,})\s*$/.test(line)) {
        activeFenceChar = null;
        activeFenceLen = 0;
        continue;
      }
    }
    if (activeFenceChar === null) {
      kept.push(line);
    }
  }

  return kept.join("\n");
}

export function extractResolvedIssueNumbers(
  prBody: string,
  headRef: string,
  currentRepo?: string,
): number[] {
  const numbers = new Set<number>();
  const normalizedRepo = currentRepo?.toLowerCase();

  const strippedBody = stripFencedCodeBlocks(prBody);
  for (const match of strippedBody.matchAll(CLOSING_KEYWORD_RE)) {
    const refRepo = match[1]?.toLowerCase();
    if (refRepo && normalizedRepo && refRepo !== normalizedRepo) {
      continue;
    }
    const parsed = Number.parseInt(match[2] ?? "", 10);
    if (Number.isInteger(parsed) && parsed > 0) {
      numbers.add(parsed);
    }
  }

  const branchMatch = SCOPED_BRANCH_RE.exec(headRef.trim());
  if (branchMatch) {
    const parsed = Number.parseInt(branchMatch[1] ?? "", 10);
    if (Number.isInteger(parsed) && parsed > 0) {
      numbers.add(parsed);
    }
  }

  return [...numbers].sort((a, b) => a - b);
}

export const MAINTAINER_LOGIN = process.env.REVIEW_GATES_MAINTAINER?.trim() || "IBruteDude";
export const REMINDER_MARKER = "<!-- review-gates:issue-author-review -->";
export const ISSUE_AUTHOR_CONTEXT = "review-gates / issue-author-review";
export const MAINTAINER_MERGE_CONTEXT = "review-gates / maintainer-merge-gate";

export type LinkedIssue = {
  number: number;
  author: string;
  authorType?: string;
};

export type PrReview = {
  author: string;
  state: string;
  body?: string;
  commitId?: string;
  submittedAt?: string;
};

export type PrComment = {
  id: number;
  author: string;
  body: string;
};

export type MaintainerOverride = {
  actor: string;
  reason: string;
  commentId?: number;
};

export type RequiredIssueAuthor = {
  login: string;
  issues: number[];
};

export type IssueAuthorGateInput = {
  prAuthor: string;
  headSha: string;
  draft: boolean;
  linkedIssues: readonly LinkedIssue[];
  reviews: readonly PrReview[];
  comments: readonly PrComment[];
};

export type IssueAuthorGateResult = {
  state: "success" | "failure";
  description: string;
  requiredAuthors: RequiredIssueAuthor[];
  approvedAuthors: string[];
  missingAuthors: string[];
  staleAuthors: string[];
  override: MaintainerOverride | null;
  shouldPing: boolean;
};

const OVERRIDE_LINE_RE = /(?:^|\r?\n)\s*\/override-author-review[ \t]+([^\r\n]+)/i;
const DECISIVE_REVIEW_STATES = new Set(["APPROVED", "CHANGES_REQUESTED", "DISMISSED"]);

function sameLogin(a: string | undefined | null, b: string | undefined | null): boolean {
  if (!a || !b) return false;
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

function isBotAuthor(author: string, authorType?: string): boolean {
  if (authorType && authorType.toLowerCase() === "bot") return true;
  return author.trim().toLowerCase().endsWith("[bot]");
}

function truncateStatus(description: string, maxLength = 140): string {
  if (description.length <= maxLength) return description;
  return `${description.slice(0, maxLength - 3)}...`;
}

function latestDecisiveReviewByAuthor(
  reviews: readonly PrReview[],
  authorLogin: string,
  commitFilter?: string,
): PrReview | null {
  const matching = reviews.filter(
    (review) =>
      sameLogin(review.author, authorLogin) &&
      DECISIVE_REVIEW_STATES.has(review.state.toUpperCase()) &&
      (commitFilter === undefined || review.commitId === commitFilter),
  );
  if (matching.length === 0) return null;

  let latest = matching[0]!;
  for (let i = 1; i < matching.length; i += 1) {
    const candidate = matching[i]!;
    if (latest.submittedAt && candidate.submittedAt) {
      if (candidate.submittedAt >= latest.submittedAt) {
        latest = candidate;
      }
    } else {
      latest = candidate;
    }
  }
  return latest;
}

export function findMaintainerOverride(
  comments: readonly PrComment[],
  reviews: readonly PrReview[] = [],
): MaintainerOverride | null {
  for (let i = comments.length - 1; i >= 0; i -= 1) {
    const comment = comments[i]!;
    if (!sameLogin(comment.author, MAINTAINER_LOGIN)) continue;
    const match = OVERRIDE_LINE_RE.exec(comment.body);
    const reason = match?.[1]?.trim() ?? "";
    if (reason.length > 0) {
      return {
        actor: comment.author,
        reason,
        commentId: comment.id,
      };
    }
  }
  for (let i = reviews.length - 1; i >= 0; i -= 1) {
    const review = reviews[i]!;
    if (!sameLogin(review.author, MAINTAINER_LOGIN) || !review.body) continue;
    const match = OVERRIDE_LINE_RE.exec(review.body);
    const reason = match?.[1]?.trim() ?? "";
    if (reason.length > 0) {
      return {
        actor: review.author,
        reason,
      };
    }
  }
  return null;
}

export function evaluateIssueAuthorGate(input: IssueAuthorGateInput): IssueAuthorGateResult {

  if (input.draft) {
    return {
      state: "success",
      description: "Skipped on draft PR until marked Ready for Human Review.",
      requiredAuthors: [],
      approvedAuthors: [],
      missingAuthors: [],
      staleAuthors: [],
      override: null,
      shouldPing: false,
    };
  }

  const byAuthorKey = new Map<string, RequiredIssueAuthor>();
  for (const issue of input.linkedIssues) {
    const author = issue.author.trim();
    if (!author || isBotAuthor(author, issue.authorType) || sameLogin(author, input.prAuthor)) {
      continue;
    }
    const key = author.toLowerCase();
    const existing = byAuthorKey.get(key);
    if (existing) {
      if (!existing.issues.includes(issue.number)) {
        existing.issues.push(issue.number);
        existing.issues.sort((a, b) => a - b);
      }
    } else {
      byAuthorKey.set(key, { login: author, issues: [issue.number] });
    }
  }

  const requiredAuthors = [...byAuthorKey.values()].sort((a, b) =>
    a.login.toLowerCase().localeCompare(b.login.toLowerCase()),
  );

  if (requiredAuthors.length === 0) {
    return {
      state: "success",
      description: "No external issue author review required.",
      requiredAuthors: [],
      approvedAuthors: [],
      missingAuthors: [],
      staleAuthors: [],
      override: null,
      shouldPing: false,
    };
  }

  const override = findMaintainerOverride(input.comments, input.reviews);
  if (override) {
    return {
      state: "success",
      description: truncateStatus(`Overridden by @${override.actor}: ${override.reason}`),
      requiredAuthors,
      approvedAuthors: [],
      missingAuthors: [],
      staleAuthors: [],
      override,
      shouldPing: false,
    };
  }

  const approvedAuthors: string[] = [];
  const missingAuthors: string[] = [];
  const staleAuthors: string[] = [];

  for (const entry of requiredAuthors) {
    const latest = latestDecisiveReviewByAuthor(input.reviews, entry.login);
    if (latest && latest.state.toUpperCase() === "APPROVED") {
      approvedAuthors.push(entry.login);
      if (latest.commitId && latest.commitId !== input.headSha) {
        staleAuthors.push(entry.login);
      }
    } else {
      missingAuthors.push(entry.login);
    }
  }

  if (missingAuthors.length > 0) {
    const mentionList = missingAuthors.map((login) => `@${login}`).join(", ");
    return {
      state: "failure",
      description: truncateStatus(`Awaiting issue author approval: ${mentionList}`),
      requiredAuthors,
      approvedAuthors,
      missingAuthors,
      staleAuthors,
      override: null,
      shouldPing: true,
    };
  }

  const staleNote =
    staleAuthors.length > 0
      ? ` (note: ${staleAuthors.map((login) => `@${login}`).join(", ")} approved an earlier commit)`
      : "";
  return {
    state: "success",
    description: truncateStatus(
      `Issue author review satisfied (${approvedAuthors.map((login) => `@${login}`).join(", ")})${staleNote}`,
    ),
    requiredAuthors,
    approvedAuthors,
    missingAuthors,
    staleAuthors,
    override: null,
    shouldPing: false,
  };
}

export function formatReminderComment(result: IssueAuthorGateResult): string {
  const lines: string[] = [REMINDER_MARKER, "### Cross-author issue review", ""];

  if (result.requiredAuthors.length === 0) {
    lines.push("No external issue author review is currently required for this PR.");
    return lines.join("\n");
  }

  if (result.override) {
    lines.push(
      `Overridden by @${result.override.actor}: \`${result.override.reason}\``,
      "",
    );
  }

  lines.push("Issues resolved by this PR were authored by another contributor:");
  for (const entry of result.requiredAuthors) {
    const issueRefs = entry.issues.map((n) => `#${n}`).join(", ");
    let status = "awaiting approving review";
    if (result.override) {
      status = "overridden by maintainer";
    } else if (result.staleAuthors.includes(entry.login)) {
      status = "approved (on an earlier commit)";
    } else if (result.approvedAuthors.includes(entry.login)) {
      status = "approved";
    }
    lines.push(`- @${entry.login} (${issueRefs}): ${status}`);
  }

  lines.push(
    "",
    `Run \`/human-review\` on this PR to walk through the changes before approving. If an issue author is unavailable, @${MAINTAINER_LOGIN} may post \`/override-author-review <reason>\` in a PR comment or review body.`,
  );

  return lines.join("\n");
}

export type MaintainerMergeGateInput = {
  prAuthor: string;
  baseRef: string;
  headSha: string;
  draft: boolean;
  reviews: readonly PrReview[];
};

export type MaintainerMergeGateResult = {
  state: "success" | "failure";
  description: string;
};

export type AssociatedPullInfo = {
  number: number;
  merged: boolean;
  author: string;
  headSha: string;
  reviews: readonly PrReview[];
};

export type PushedCommitProvenance = {
  sha: string;
  associatedPulls: readonly AssociatedPullInfo[];
};

export type MainPushProvenanceInput = {
  actor: string;
  commits: readonly PushedCommitProvenance[];
};

export type UnauthorizedMainCommit = {
  sha: string;
  reason: string;
  prNumber?: number;
};

export type MainPushProvenanceResult = {
  ok: boolean;
  unauthorizedCommits: UnauthorizedMainCommit[];
};

function shortSha(sha: string): string {
  return sha.slice(0, 7);
}

function hasFreshMaintainerApproval(reviews: readonly PrReview[], headSha: string): boolean {
  const latestOnHead = latestDecisiveReviewByAuthor(reviews, MAINTAINER_LOGIN, headSha);
  return latestOnHead !== null && latestOnHead.state.toUpperCase() === "APPROVED";
}

export function evaluateMaintainerMergeGate(
  input: MaintainerMergeGateInput,
): MaintainerMergeGateResult {
  if (input.baseRef !== "main") {
    return {
      state: "success",
      description: `Not targeting main (base: ${input.baseRef}).`,
    };
  }

  if (input.draft) {
    return {
      state: "success",
      description: "Skipped on draft PR until marked Ready for Human Review.",
    };
  }

  if (sameLogin(input.prAuthor, MAINTAINER_LOGIN)) {
    return {
      state: "success",
      description: `PR authored by @${MAINTAINER_LOGIN}.`,
    };
  }

  if (hasFreshMaintainerApproval(input.reviews, input.headSha)) {
    return {
      state: "success",
      description: truncateStatus(
        `Approved by @${MAINTAINER_LOGIN} at ${shortSha(input.headSha)}.`,
      ),
    };
  }

  const anyPriorApproval = latestDecisiveReviewByAuthor(input.reviews, MAINTAINER_LOGIN);
  if (
    anyPriorApproval &&
    anyPriorApproval.state.toUpperCase() === "APPROVED" &&
    anyPriorApproval.commitId &&
    anyPriorApproval.commitId !== input.headSha
  ) {
    return {
      state: "failure",
      description: truncateStatus(
        `Stale @${MAINTAINER_LOGIN} approval; re-approval required on ${shortSha(input.headSha)}.`,
      ),
    };
  }

  return {
    state: "failure",
    description: truncateStatus(
      `Awaiting @${MAINTAINER_LOGIN} approval on ${shortSha(input.headSha)} before merge to main.`,
    ),
  };
}

export function evaluateMainPushProvenance(
  input: MainPushProvenanceInput,
): MainPushProvenanceResult {
  if (sameLogin(input.actor, MAINTAINER_LOGIN)) {
    return { ok: true, unauthorizedCommits: [] };
  }

  if (input.commits.length === 0) {
    return {
      ok: false,
      unauthorizedCommits: [
        {
          sha: "unknown",
          reason: `Push to main by @${input.actor} had no inspectable commits.`,
        },
      ],
    };
  }

  const unauthorizedCommits: UnauthorizedMainCommit[] = [];

  for (const commit of input.commits) {
    const mergedPulls = commit.associatedPulls.filter((pr) => pr.merged);
    if (mergedPulls.length === 0) {
      unauthorizedCommits.push({
        sha: commit.sha,
        reason: `Direct push to main by @${input.actor} without a merged PR.`,
      });
      continue;
    }

    const authorized = mergedPulls.some(
      (pr) =>
        sameLogin(pr.author, MAINTAINER_LOGIN) ||
        hasFreshMaintainerApproval(pr.reviews, pr.headSha),
    );
    if (!authorized) {
      const firstPr = mergedPulls[0]!;
      unauthorizedCommits.push({
        sha: commit.sha,
        prNumber: firstPr.number,
        reason: `Merged PR #${firstPr.number} without @${MAINTAINER_LOGIN} approval at head ${shortSha(firstPr.headSha)}.`,
      });
    }
  }

  return {
    ok: unauthorizedCommits.length === 0,
    unauthorizedCommits,
  };
}

export type PullRequestDetails = {
  number: number;
  author: string;
  body: string;
  headRef: string;
  headSha: string;
  baseRef: string;
  draft: boolean;
  state?: string;
  requestedReviewers: string[];
  merged: boolean;
};

export type IssueDetails = {
  number: number;
  author: string;
  authorType?: string;
  isPullRequest: boolean;
};

export type AlertIssueInput = {
  title: string;
  body: string;
  assignees: string[];
  labels: string[];
};

export type GitHubClient = {
  getPullRequest: (prNumber: number) => Promise<PullRequestDetails>;
  getIssue: (issueNumber: number) => Promise<IssueDetails | null>;
  listPullReviews: (prNumber: number) => Promise<PrReview[]>;
  listIssueComments: (issueNumber: number) => Promise<PrComment[]>;
  requestReviewers: (prNumber: number, reviewers: readonly string[]) => Promise<void>;
  createIssueComment: (issueNumber: number, body: string) => Promise<void>;
  updateIssueComment: (commentId: number, body: string) => Promise<void>;
  setCommitStatus: (
    sha: string,
    context: string,
    state: "success" | "failure",
    description: string,
  ) => Promise<void>;
  listCommitPulls: (sha: string) => Promise<PullRequestDetails[]>;
  listOpenAlertIssues: () => Promise<Array<{ number: number; body: string }>>;
  createAlertIssue: (issue: AlertIssueInput) => Promise<void>;
};

export type ReviewGatesEvent = {
  eventName: string;
  repository: string;
  actor: string;
  payload: Record<string, unknown>;
};

export type ReviewGatesRunResult = {
  exitCode: number;
  summary: string;
};

const ZERO_SHA = "0000000000000000000000000000000000000000";

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function parsePullFromPayload(raw: unknown): PullRequestDetails | null {
  const pr = asRecord(raw);
  if (!pr) return null;
  const number = asNumber(pr.number);
  const user = asRecord(pr.user);
  const head = asRecord(pr.head);
  const base = asRecord(pr.base);
  if (number === null || !head || !base) return null;

  const requestedRaw = Array.isArray(pr.requested_reviewers) ? pr.requested_reviewers : [];
  const requestedReviewers = requestedRaw
    .map((entry) => asString(asRecord(entry)?.login))
    .filter((login) => login.length > 0);

  return {
    number,
    author: asString(user?.login),
    body: asString(pr.body),
    headRef: asString(head.ref),
    headSha: asString(head.sha),
    baseRef: asString(base.ref),
    draft: Boolean(pr.draft),
    state: asString(pr.state) || "open",
    requestedReviewers,
    merged: Boolean(pr.merged) || Boolean(pr.merged_at),
  };
}

async function evaluateAndPublishPrGates(
  pr: PullRequestDetails,
  repository: string,
  client: GitHubClient,
): Promise<ReviewGatesRunResult> {
  const issueNumbers = extractResolvedIssueNumbers(pr.body, pr.headRef, repository);
  const linkedIssues: LinkedIssue[] = [];
  for (const issueNumber of issueNumbers) {
    const issue = await client.getIssue(issueNumber);
    if (issue && !issue.isPullRequest) {
      linkedIssues.push({
        number: issue.number,
        author: issue.author,
        ...(issue.authorType ? { authorType: issue.authorType } : {}),
      });
    }
  }

  const [reviews, comments] = await Promise.all([
    client.listPullReviews(pr.number),
    client.listIssueComments(pr.number),
  ]);

  const issueAuthorResult = evaluateIssueAuthorGate({
    prAuthor: pr.author,
    headSha: pr.headSha,
    draft: pr.draft,
    linkedIssues,
    reviews,
    comments,
  });

  const maintainerResult = evaluateMaintainerMergeGate({
    prAuthor: pr.author,
    baseRef: pr.baseRef,
    headSha: pr.headSha,
    draft: pr.draft,
    reviews,
  });

  await client.setCommitStatus(
    pr.headSha,
    ISSUE_AUTHOR_CONTEXT,
    issueAuthorResult.state,
    issueAuthorResult.description,
  );
  await client.setCommitStatus(
    pr.headSha,
    MAINTAINER_MERGE_CONTEXT,
    maintainerResult.state,
    maintainerResult.description,
  );

  if (!pr.draft) {
    if (issueAuthorResult.shouldPing) {
      const toRequest = issueAuthorResult.missingAuthors.filter(
        (login) => !pr.requestedReviewers.some((existing) => sameLogin(existing, login)),
      );
      if (toRequest.length > 0) {
        await client.requestReviewers(pr.number, toRequest);
      }
    }

    const existingReminder = comments.find((comment) => comment.body.includes(REMINDER_MARKER));
    const desiredBody = formatReminderComment(issueAuthorResult);
    if (existingReminder) {
      if (existingReminder.body !== desiredBody) {
        await client.updateIssueComment(existingReminder.id, desiredBody);
      }
    } else if (issueAuthorResult.shouldPing) {
      await client.createIssueComment(pr.number, desiredBody);
    }
  }

  return {
    exitCode: 0,
    summary: `PR #${pr.number}: issue-author-review=${issueAuthorResult.state}, maintainer-merge-gate=${maintainerResult.state}`,
  };
}

export async function runReviewGatesEvent(
  event: ReviewGatesEvent,
  client: GitHubClient,
): Promise<ReviewGatesRunResult> {
  if (event.eventName === "pull_request" || event.eventName === "pull_request_review") {
    const pr = parsePullFromPayload(event.payload.pull_request);
    if (!pr) {
      return { exitCode: 1, summary: `Missing pull_request payload on ${event.eventName}.` };
    }
    if (pr.state && pr.state !== "open") {
      return { exitCode: 0, summary: `PR #${pr.number} is ${pr.state}; skipping.` };
    }
    return evaluateAndPublishPrGates(pr, event.repository, client);
  }

  if (event.eventName === "issue_comment") {
    const issue = asRecord(event.payload.issue);
    const comment = asRecord(event.payload.comment);
    const prNumber = asNumber(issue?.number);
    if (!issue?.pull_request || prNumber === null || !comment) {
      return { exitCode: 0, summary: "Non-PR comment; skipping." };
    }

    const commentAuthor = asString(asRecord(comment.user)?.login);
    const commentBody = asString(comment.body);
    if (!sameLogin(commentAuthor, MAINTAINER_LOGIN) || !OVERRIDE_LINE_RE.test(commentBody)) {
      return { exitCode: 0, summary: "Comment is not a maintainer override; skipping." };
    }

    const pr = await client.getPullRequest(prNumber);
    if (pr.state && pr.state !== "open") {
      return { exitCode: 0, summary: `PR #${pr.number} is ${pr.state}; skipping.` };
    }
    return evaluateAndPublishPrGates(pr, event.repository, client);
  }

  if (event.eventName === "push") {
    const ref = asString(event.payload.ref);
    if (ref !== "refs/heads/main") {
      return { exitCode: 0, summary: `Push ref ${ref || "unknown"} is not main; skipping.` };
    }

    const afterSha = asString(event.payload.after);
    if (afterSha === ZERO_SHA) {
      return { exitCode: 0, summary: "Branch deletion event; skipping." };
    }

    if (sameLogin(event.actor, MAINTAINER_LOGIN)) {
      return { exitCode: 0, summary: `Push to main by @${MAINTAINER_LOGIN}; authorized.` };
    }

    const rawCommits = Array.isArray(event.payload.commits) ? event.payload.commits : [];
    const shas = new Set<string>();
    for (const rawCommit of rawCommits) {
      const sha = asString(asRecord(rawCommit)?.id);
      if (sha) shas.add(sha);
    }
    if (shas.size === 0 && afterSha) {
      shas.add(afterSha);
    }

    const commits: PushedCommitProvenance[] = [];
    for (const sha of shas) {
      const pulls = await client.listCommitPulls(sha);
      const associatedPulls: AssociatedPullInfo[] = [];
      for (const pr of pulls) {
        if (!pr.merged) continue;
        const reviews = await client.listPullReviews(pr.number);
        associatedPulls.push({
          number: pr.number,
          merged: pr.merged,
          author: pr.author,
          headSha: pr.headSha,
          reviews,
        });
      }
      commits.push({ sha, associatedPulls });
    }

    const result = evaluateMainPushProvenance({
      actor: event.actor,
      commits,
    });
    if (result.ok) {
      return {
        exitCode: 0,
        summary: `Push to main by @${event.actor} verified against @${MAINTAINER_LOGIN} PR approval.`,
      };
    }

    const alertSha = afterSha || result.unauthorizedCommits[0]?.sha || "unknown";
    const alertMarker = `<!-- review-gates:main-push-alarm:${alertSha} -->`;
    const openAlerts = await client.listOpenAlertIssues();
    const alreadyFiled = openAlerts.some((existing) => existing.body.includes(alertMarker));

    if (!alreadyFiled) {
      const detailLines = result.unauthorizedCommits.map(
        (entry) => `- \`${shortSha(entry.sha)}\` (\`${entry.sha}\`): ${entry.reason}`,
      );
      await client.createAlertIssue({
        title: `Unapproved push to main by @${event.actor} (${shortSha(alertSha)})`,
        body: [
          alertMarker,
          `A push to \`main\` by @${event.actor} landed without @${MAINTAINER_LOGIN} fresh-HEAD PR approval.`,
          "",
          "### Unapproved commits",
          ...detailLines,
          "",
          `@${MAINTAINER_LOGIN} please inspect \`main\` and revert or ratify as needed.`,
        ].join("\n"),
        assignees: [MAINTAINER_LOGIN],
        labels: ["needs-triage"],
      });
    }

    return {
      exitCode: 1,
      summary: `Unapproved push to main by @${event.actor}: ${result.unauthorizedCommits.map((c) => c.reason).join("; ")}`,
    };
  }

  return { exitCode: 0, summary: `Unhandled event ${event.eventName}; skipping.` };
}

function parseNextLink(linkHeader: string | null): string | null {
  if (!linkHeader) return null;
  for (const part of linkHeader.split(",")) {
    const match = /<([^>]+)>;\s*rel="next"/.exec(part.trim());
    if (match?.[1]) return match[1];
  }
  return null;
}

export function createGitHubClient(repository: string, token: string): GitHubClient {
  const apiBaseUrl = "https://api.github.com";
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${token}`,
    "User-Agent": "art-review-gates",
    "X-GitHub-Api-Version": "2022-11-28",
  };

  async function requestJson<T>(
    urlOrPath: string,
    init: { method?: string; body?: unknown; allow404?: boolean; allow422?: boolean } = {},
  ): Promise<{ data: T | null; nextUrl: string | null; status: number }> {
    const url = urlOrPath.startsWith("http")
      ? urlOrPath
      : `${apiBaseUrl}${urlOrPath.startsWith("/") ? "" : "/"}${urlOrPath}`;
    const response = await fetch(url, {
      method: init.method ?? "GET",
      headers: {
        ...headers,
        ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });

    if (response.status === 404 && init.allow404) {
      return { data: null, nextUrl: null, status: 404 };
    }
    if (response.status === 422 && init.allow422) {
      const detail = await response.text().catch(() => "");
      console.warn(`[review-gates] HTTP 422 on ${url}: ${detail.slice(0, 200)}`);
      return { data: null, nextUrl: null, status: 422 };
    }
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error(`GitHub API ${init.method ?? "GET"} ${url} failed (${response.status}): ${detail.slice(0, 300)}`);
    }
    if (response.status === 204) {
      return { data: null, nextUrl: null, status: 204 };
    }

    const data = (await response.json()) as T;
    return {
      data,
      nextUrl: parseNextLink(response.headers.get("link")),
      status: response.status,
    };
  }

  async function paginate<T>(initialPath: string): Promise<T[]> {
    const items: T[] = [];
    let nextUrl: string | null = initialPath;
    while (nextUrl) {
      const page: { data: T[] | null; nextUrl: string | null; status: number } =
        await requestJson<T[]>(nextUrl);
      if (Array.isArray(page.data)) {
        items.push(...page.data);
      }
      nextUrl = page.nextUrl;
    }
    return items;
  }

  return {
    getPullRequest: async (prNumber) => {
      const { data } = await requestJson<Record<string, unknown>>(
        `/repos/${repository}/pulls/${prNumber}`,
      );
      const parsed = parsePullFromPayload(data);
      if (!parsed) {
        throw new Error(`Could not parse PR #${prNumber} response from GitHub API.`);
      }
      return parsed;
    },

    getIssue: async (issueNumber) => {
      const { data } = await requestJson<Record<string, unknown>>(
        `/repos/${repository}/issues/${issueNumber}`,
        { allow404: true },
      );
      if (!data) return null;
      const user = asRecord(data.user);
      const authorType = asString(user?.type);
      return {
        number: issueNumber,
        author: asString(user?.login),
        ...(authorType ? { authorType } : {}),
        isPullRequest: Boolean(data.pull_request),
      };
    },

    listPullReviews: async (prNumber) => {
      const raw = await paginate<Record<string, unknown>>(
        `/repos/${repository}/pulls/${prNumber}/reviews?per_page=100`,
      );
      return raw.map((item) => {
        const body = asString(item.body);
        const commitId = asString(item.commit_id);
        const submittedAt = asString(item.submitted_at);
        return {
          author: asString(asRecord(item.user)?.login),
          state: asString(item.state),
          ...(body ? { body } : {}),
          ...(commitId ? { commitId } : {}),
          ...(submittedAt ? { submittedAt } : {}),
        };
      });
    },

    listIssueComments: async (issueNumber) => {
      const raw = await paginate<Record<string, unknown>>(
        `/repos/${repository}/issues/${issueNumber}/comments?per_page=100`,
      );
      return raw
        .map((item) => ({
          id: asNumber(item.id) ?? 0,
          author: asString(asRecord(item.user)?.login),
          body: asString(item.body),
        }))
        .filter((item) => item.id > 0);
    },

    requestReviewers: async (prNumber, reviewers) => {
      for (const reviewer of reviewers) {
        await requestJson(`/repos/${repository}/pulls/${prNumber}/requested_reviewers`, {
          method: "POST",
          body: { reviewers: [reviewer] },
          allow422: true,
        });
      }
    },

    createIssueComment: async (issueNumber, body) => {
      await requestJson(`/repos/${repository}/issues/${issueNumber}/comments`, {
        method: "POST",
        body: { body },
      });
    },

    updateIssueComment: async (commentId, body) => {
      await requestJson(`/repos/${repository}/issues/comments/${commentId}`, {
        method: "PATCH",
        body: { body },
      });
    },

    setCommitStatus: async (sha, context, state, description) => {
      await requestJson(`/repos/${repository}/statuses/${sha}`, {
        method: "POST",
        body: {
          state,
          context,
          description: truncateStatus(description),
        },
      });
    },

    listCommitPulls: async (sha) => {
      const raw = await paginate<Record<string, unknown>>(
        `/repos/${repository}/commits/${sha}/pulls?per_page=100`,
      );
      return raw
        .map((entry) => parsePullFromPayload(entry))
        .filter((entry): entry is PullRequestDetails => entry !== null);
    },

    listOpenAlertIssues: async () => {
      const raw = await paginate<Record<string, unknown>>(
        `/repos/${repository}/issues?state=open&labels=needs-triage&per_page=100`,
      );
      return raw
        .filter((item) => !item.pull_request)
        .map((item) => ({
          number: asNumber(item.number) ?? 0,
          body: asString(item.body),
        }))
        .filter((item) => item.number > 0);
    },

    createAlertIssue: async (issue) => {
      await requestJson(`/repos/${repository}/issues`, {
        method: "POST",
        body: {
          title: issue.title,
          body: issue.body,
          assignees: issue.assignees,
          labels: issue.labels,
        },
      });
    },
  };
}

function isDirectInvocation(): boolean {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1]));
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  const token = process.env.GITHUB_TOKEN ?? "";
  const repository = process.env.GITHUB_REPOSITORY ?? "";
  const eventName = process.env.GITHUB_EVENT_NAME ?? "";
  const actor = process.env.GITHUB_ACTOR ?? "";
  const eventPath = process.env.GITHUB_EVENT_PATH ?? "";

  if (!token || !repository || !eventName || !eventPath) {
    console.error(
      "review-gates FAILED: GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_EVENT_NAME, and GITHUB_EVENT_PATH are required.",
    );
    process.exit(1);
  }

  const rawPayload = JSON.parse(readFileSync(eventPath, "utf8")) as Record<string, unknown>;
  const client = createGitHubClient(repository, token);
  const result = await runReviewGatesEvent(
    { eventName, repository, actor, payload: rawPayload },
    client,
  );
  console.log(`[review-gates] ${result.summary}`);
  process.exit(result.exitCode);
}

if (isDirectInvocation()) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.stack ?? error.message : String(error);
    console.error(`review-gates FAILED: ${message}`);
    process.exit(1);
  });
}
