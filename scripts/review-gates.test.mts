import test from "node:test";
import assert from "node:assert/strict";
import {
  evaluateIssueAuthorGate,
  evaluateMainPushProvenance,
  evaluateMaintainerMergeGate,
  extractResolvedIssueNumbers,
  findMaintainerOverride,
  formatReminderComment,
  ISSUE_AUTHOR_CONTEXT,
  MAINTAINER_MERGE_CONTEXT,
  REMINDER_MARKER,
  runReviewGatesEvent,
  type GitHubClient,
} from "./review-gates.mts";

test("extractResolvedIssueNumbers parses closing keywords and scoped branch prefixes while ignoring Part of and code fences", () => {
  const body = [
    "## Summary",
    "Part of #127",
    "Part of #54",
    "Fixes #221 and closes #230",
    "Resolves owner/repo#231",
    "Ignores other-org/other-repo#999",
    "```markdown",
    "Closes #888",
    "```",
  ].join("\n");

  assert.deepEqual(
    extractResolvedIssueNumbers(body, "221-add-human-review-skill", "owner/repo"),
    [221, 230, 231],
  );

  // Multi-assignee branch format: <username>/NN-<slug>
  assert.deepEqual(
    extractResolvedIssueNumbers("Part of #127", "mennawageh/245-fix-arabic-layout", "owner/repo"),
    [245],
  );

  // Branch without issue prefix and body with only Part of yields empty list
  assert.deepEqual(
    extractResolvedIssueNumbers("Part of #127\nSee #42", "main", "owner/repo"),
    [],
  );
});

test("evaluateIssueAuthorGate stays quiet on draft PRs and skips self-authored or bot issues", () => {
  const draft = evaluateIssueAuthorGate({
    prAuthor: "Mahmoud8276",
    headSha: "aaaa1111bbbb2222",
    draft: true,
    linkedIssues: [{ number: 230, author: "mennawageh", authorType: "User" }],
    reviews: [],
    comments: [],
  });
  assert.equal(draft.state, "success");
  assert.equal(draft.shouldPing, false);
  assert.match(draft.description, /draft/i);

  const selfAndBot = evaluateIssueAuthorGate({
    prAuthor: "Mahmoud8276",
    headSha: "aaaa1111bbbb2222",
    draft: false,
    linkedIssues: [
      { number: 230, author: "mahmoud8276", authorType: "User" },
      { number: 231, author: "dependabot[bot]", authorType: "Bot" },
    ],
    reviews: [],
    comments: [],
  });
  assert.equal(selfAndBot.state, "success");
  assert.equal(selfAndBot.shouldPing, false);
  assert.deepEqual(selfAndBot.requiredAuthors, []);
});

test("evaluateIssueAuthorGate requires non-PR-author approval and honors GitHub review precedence", () => {
  const waiting = evaluateIssueAuthorGate({
    prAuthor: "Mahmoud8276",
    headSha: "head2222",
    draft: false,
    linkedIssues: [
      { number: 230, author: "mennawageh", authorType: "User" },
      { number: 232, author: "mennawageh", authorType: "User" },
      { number: 233, author: "amiraelshall", authorType: "User" },
    ],
    reviews: [
      { author: "mennawageh", state: "APPROVED", commitId: "head1111", submittedAt: "2026-12-30T10:00:00Z" },
      { author: "mennawageh", state: "COMMENTED", commitId: "head2222", submittedAt: "2026-12-30T11:00:00Z" },
    ],
    comments: [],
  });
  assert.equal(waiting.state, "failure");
  assert.equal(waiting.shouldPing, true);
  assert.deepEqual(waiting.missingAuthors, ["amiraelshall"]);
  assert.deepEqual(waiting.staleAuthors, ["mennawageh"]);

  const reversed = evaluateIssueAuthorGate({
    prAuthor: "Mahmoud8276",
    headSha: "head2222",
    draft: false,
    linkedIssues: [{ number: 230, author: "mennawageh", authorType: "User" }],
    reviews: [
      { author: "mennawageh", state: "APPROVED", commitId: "head2222", submittedAt: "2026-12-30T10:00:00Z" },
      { author: "mennawageh", state: "CHANGES_REQUESTED", commitId: "head2222", submittedAt: "2026-12-30T11:00:00Z" },
    ],
    comments: [],
  });
  assert.equal(reversed.state, "failure");
  assert.deepEqual(reversed.missingAuthors, ["mennawageh"]);

  const satisfied = evaluateIssueAuthorGate({
    prAuthor: "Mahmoud8276",
    headSha: "head2222",
    draft: false,
    linkedIssues: [{ number: 230, author: "mennawageh", authorType: "User" }],
    reviews: [
      { author: "mennawageh", state: "APPROVED", commitId: "head2222", submittedAt: "2026-12-30T10:00:00Z" },
      { author: "mennawageh", state: "COMMENTED", commitId: "head2222", submittedAt: "2026-12-30T10:30:00Z" },
    ],
    comments: [],
  });
  assert.equal(satisfied.state, "success");
  assert.equal(satisfied.shouldPing, false);
  assert.deepEqual(satisfied.staleAuthors, []);
});

test("findMaintainerOverride accepts reasoned IBruteDude overrides and rejects non-maintainer or empty overrides", () => {
  assert.equal(
    findMaintainerOverride([
      { id: 1, author: "Mahmoud8276", body: "/override-author-review urgent" },
      { id: 2, author: "IBruteDude", body: "/override-author-review   " },
    ]),
    null,
  );

  const override = findMaintainerOverride([
    { id: 1, author: "IBruteDude", body: "Looks good.\n/override-author-review Author away during exams" },
  ]);
  assert.deepEqual(override, {
    actor: "IBruteDude",
    reason: "Author away during exams",
    commentId: 1,
  });

  const overridden = evaluateIssueAuthorGate({
    prAuthor: "Mahmoud8276",
    headSha: "head2222",
    draft: false,
    linkedIssues: [{ number: 230, author: "mennawageh", authorType: "User" }],
    reviews: [],
    comments: [{ id: 1, author: "IBruteDude", body: "/override-author-review Author away during exams" }],
  });
  assert.equal(overridden.state, "success");
  assert.equal(overridden.shouldPing, false);
  assert.match(overridden.description, /Overridden by @IBruteDude/);

  const commentBody = formatReminderComment(overridden);
  assert.ok(commentBody.includes(REMINDER_MARKER));
  assert.match(commentBody, /@mennawageh/);
  assert.match(commentBody, /Author away during exams/);
});

test("evaluateMaintainerMergeGate requires fresh-HEAD IBruteDude approval on non-draft main PRs only", () => {
  const stacked = evaluateMaintainerMergeGate({
    prAuthor: "mennawageh",
    baseRef: "210-prep-branch",
    headSha: "aaaa1111bbbb2222",
    draft: false,
    reviews: [],
  });
  assert.equal(stacked.state, "success");

  const draft = evaluateMaintainerMergeGate({
    prAuthor: "mennawageh",
    baseRef: "main",
    headSha: "aaaa1111bbbb2222",
    draft: true,
    reviews: [],
  });
  assert.equal(draft.state, "success");

  const ownPr = evaluateMaintainerMergeGate({
    prAuthor: "ibrutedude",
    baseRef: "main",
    headSha: "aaaa1111bbbb2222",
    draft: false,
    reviews: [],
  });
  assert.equal(ownPr.state, "success");

  const staleApproval = evaluateMaintainerMergeGate({
    prAuthor: "mennawageh",
    baseRef: "main",
    headSha: "bbbb2222cccc3333",
    draft: false,
    reviews: [
      { author: "IBruteDude", state: "APPROVED", commitId: "aaaa1111bbbb2222", submittedAt: "2026-12-30T10:00:00Z" },
    ],
  });
  assert.equal(staleApproval.state, "failure");
  assert.match(staleApproval.description, /stale|re-approval/i);

  const freshApproval = evaluateMaintainerMergeGate({
    prAuthor: "mennawageh",
    baseRef: "main",
    headSha: "bbbb2222cccc3333",
    draft: false,
    reviews: [
      { author: "IBruteDude", state: "APPROVED", commitId: "bbbb2222cccc3333", submittedAt: "2026-12-30T10:00:00Z" },
      { author: "IBruteDude", state: "COMMENTED", commitId: "bbbb2222cccc3333", submittedAt: "2026-12-30T10:05:00Z" },
    ],
  });
  assert.equal(freshApproval.state, "success");

  const revokedOnSameHead = evaluateMaintainerMergeGate({
    prAuthor: "mennawageh",
    baseRef: "main",
    headSha: "bbbb2222cccc3333",
    draft: false,
    reviews: [
      { author: "IBruteDude", state: "APPROVED", commitId: "bbbb2222cccc3333", submittedAt: "2026-12-30T10:00:00Z" },
      { author: "IBruteDude", state: "CHANGES_REQUESTED", commitId: "bbbb2222cccc3333", submittedAt: "2026-12-30T10:10:00Z" },
    ],
  });
  assert.equal(revokedOnSameHead.state, "failure");
});

test("evaluateMainPushProvenance allows IBruteDude pushes and teammate merges of fresh-HEAD approved PRs, and alarms on direct or unapproved landings", () => {
  const maintainerPush = evaluateMainPushProvenance({
    actor: "IBruteDude",
    commits: [{ sha: "1111aaaa", associatedPulls: [] }],
  });
  assert.equal(maintainerPush.ok, true);

  const teammateApprovedMerge = evaluateMainPushProvenance({
    actor: "mennawageh",
    commits: [
      {
        sha: "2222bbbb",
        associatedPulls: [
          {
            number: 240,
            merged: true,
            author: "mennawageh",
            headSha: "prhead999",
            reviews: [
              { author: "IBruteDude", state: "APPROVED", commitId: "prhead999", submittedAt: "2026-12-30T12:00:00Z" },
            ],
          },
        ],
      },
    ],
  });
  assert.equal(teammateApprovedMerge.ok, true);
  assert.deepEqual(teammateApprovedMerge.unauthorizedCommits, []);

  const directPush = evaluateMainPushProvenance({
    actor: "Mahmoud8276",
    commits: [{ sha: "3333cccc", associatedPulls: [] }],
  });
  assert.equal(directPush.ok, false);
  assert.equal(directPush.unauthorizedCommits.length, 1);
  assert.match(directPush.unauthorizedCommits[0]?.reason ?? "", /direct push/i);

  const unapprovedPrMerge = evaluateMainPushProvenance({
    actor: "Mahmoud8276",
    commits: [
      {
        sha: "4444dddd",
        associatedPulls: [
          {
            number: 241,
            merged: true,
            author: "Mahmoud8276",
            headSha: "prhead_new",
            reviews: [
              { author: "IBruteDude", state: "APPROVED", commitId: "prhead_old", submittedAt: "2026-12-30T11:00:00Z" },
            ],
          },
        ],
      },
    ],
  });
  assert.equal(unapprovedPrMerge.ok, false);
  assert.equal(unapprovedPrMerge.unauthorizedCommits[0]?.prNumber, 241);

  const emptyCommits = evaluateMainPushProvenance({
    actor: "Mahmoud8276",
    commits: [],
  });
  assert.equal(emptyCommits.ok, false);
});

function createFakeGitHubClient(overrides: Partial<GitHubClient> = {}): {
  client: GitHubClient;
  statuses: Array<{ sha: string; context: string; state: string; description: string }>;
  requestedReviewers: Array<{ prNumber: number; reviewers: string[] }>;
  createdComments: Array<{ issueNumber: number; body: string }>;
  updatedComments: Array<{ commentId: number; body: string }>;
  createdIssues: Array<{ title: string; body: string; assignees: string[]; labels: string[] }>;
} {
  const statuses: Array<{ sha: string; context: string; state: string; description: string }> = [];
  const requestedReviewers: Array<{ prNumber: number; reviewers: string[] }> = [];
  const createdComments: Array<{ issueNumber: number; body: string }> = [];
  const updatedComments: Array<{ commentId: number; body: string }> = [];
  const createdIssues: Array<{ title: string; body: string; assignees: string[]; labels: string[] }> = [];

  const client: GitHubClient = {
    getPullRequest: async () => ({
      number: 250,
      author: "Mahmoud8276",
      body: "Closes #230",
      headRef: "230-fix-something",
      headSha: "sha250head",
      baseRef: "main",
      draft: false,
      requestedReviewers: [],
      merged: false,
    }),
    getIssue: async (issueNumber) => ({
      number: issueNumber,
      author: "mennawageh",
      authorType: "User",
      isPullRequest: false,
    }),
    listPullReviews: async () => [],
    listIssueComments: async () => [],
    requestReviewers: async (prNumber, reviewers) => {
      requestedReviewers.push({ prNumber, reviewers: [...reviewers] });
    },
    createIssueComment: async (issueNumber, body) => {
      createdComments.push({ issueNumber, body });
    },
    updateIssueComment: async (commentId, body) => {
      updatedComments.push({ commentId, body });
    },
    setCommitStatus: async (sha, context, state, description) => {
      statuses.push({ sha, context, state, description });
    },
    listCommitPulls: async () => [],
    listOpenAlertIssues: async () => [],
    createAlertIssue: async (issue) => {
      createdIssues.push(issue);
    },
    ...overrides,
  };

  return { client, statuses, requestedReviewers, createdComments, updatedComments, createdIssues };
}

test("runReviewGatesEvent handles PR review-request + idempotent reminder and instant issue_comment override on pr.head.sha", async () => {
  const initial = createFakeGitHubClient();
  const prRun = await runReviewGatesEvent(
    {
      eventName: "pull_request",
      repository: "owner/repo",
      actor: "Mahmoud8276",
      payload: {
        pull_request: {
          number: 250,
          user: { login: "Mahmoud8276" },
          body: "Closes #230",
          head: { ref: "230-fix-something", sha: "sha250head" },
          base: { ref: "main" },
          draft: false,
          requested_reviewers: [],
        },
      },
    },
    initial.client,
  );
  assert.equal(prRun.exitCode, 0);
  assert.deepEqual(initial.requestedReviewers, [{ prNumber: 250, reviewers: ["mennawageh"] }]);
  assert.equal(initial.createdComments.length, 1);
  assert.ok(initial.createdComments[0]?.body.includes(REMINDER_MARKER));
  assert.equal(
    initial.statuses.find((s) => s.context === ISSUE_AUTHOR_CONTEXT)?.state,
    "failure",
  );
  assert.equal(
    initial.statuses.find((s) => s.context === MAINTAINER_MERGE_CONTEXT)?.state,
    "failure",
  );

  // Maintainer comments /override-author-review on PR -> immediately updates status on pr.head.sha and edits existing reminder comment
  const overrideHarness = createFakeGitHubClient({
    listIssueComments: async () => [
      { id: 10, author: "github-actions[bot]", body: `${REMINDER_MARKER}\nold reminder` },
      { id: 11, author: "IBruteDude", body: "/override-author-review Author traveling" },
    ],
  });
  const overrideRun = await runReviewGatesEvent(
    {
      eventName: "issue_comment",
      repository: "owner/repo",
      actor: "IBruteDude",
      payload: {
        issue: { number: 250, pull_request: { url: "https://api.github.com/..." } },
        comment: { id: 11, user: { login: "IBruteDude" }, body: "/override-author-review Author traveling" },
      },
    },
    overrideHarness.client,
  );
  assert.equal(overrideRun.exitCode, 0);
  assert.equal(
    overrideHarness.statuses.find((s) => s.context === ISSUE_AUTHOR_CONTEXT && s.sha === "sha250head")?.state,
    "success",
  );
  assert.equal(overrideHarness.createdComments.length, 0);
  assert.equal(overrideHarness.updatedComments.length, 1);
  assert.equal(overrideHarness.updatedComments[0]?.commentId, 10);
});

test("runReviewGatesEvent opens a needs-triage alert issue assigned to IBruteDude on unapproved push to main", async () => {
  const harness = createFakeGitHubClient({
    listCommitPulls: async () => [],
  });
  const res = await runReviewGatesEvent(
    {
      eventName: "push",
      repository: "owner/repo",
      actor: "Mahmoud8276",
      payload: {
        ref: "refs/heads/main",
        after: "deadbeef12345678",
        commits: [{ id: "deadbeef12345678" }],
      },
    },
    harness.client,
  );
  assert.equal(res.exitCode, 1);
  assert.equal(harness.createdIssues.length, 1);
  assert.deepEqual(harness.createdIssues[0]?.assignees, ["IBruteDude"]);
  assert.deepEqual(harness.createdIssues[0]?.labels, ["needs-triage"]);
  assert.match(harness.createdIssues[0]?.body ?? "", /deadbeef12345678/);
});

test("runReviewGatesEvent stays silent on drafts, ignores non-maintainer override comments, and deduplicates main push alerts", async () => {
  const draftHarness = createFakeGitHubClient();
  const draftRun = await runReviewGatesEvent(
    {
      eventName: "pull_request",
      repository: "owner/repo",
      actor: "Mahmoud8276",
      payload: {
        pull_request: {
          number: 251,
          user: { login: "Mahmoud8276" },
          body: "Closes #230",
          head: { ref: "230-draft-work", sha: "draftsha" },
          base: { ref: "main" },
          draft: true,
          requested_reviewers: [],
        },
      },
    },
    draftHarness.client,
  );
  assert.equal(draftRun.exitCode, 0);
  assert.equal(draftHarness.requestedReviewers.length, 0);
  assert.equal(draftHarness.createdComments.length, 0);
  assert.equal(draftHarness.statuses.length, 2);
  assert.ok(draftHarness.statuses.every((status) => status.state === "success"));

  let getPrCalled = false;
  const nonMaintainerHarness = createFakeGitHubClient({
    getPullRequest: async () => {
      getPrCalled = true;
      throw new Error("should not be called");
    },
  });
  const ignoredComment = await runReviewGatesEvent(
    {
      eventName: "issue_comment",
      repository: "owner/repo",
      actor: "Mahmoud8276",
      payload: {
        issue: { number: 250, pull_request: { url: "https://api.github.com/..." } },
        comment: { id: 12, user: { login: "Mahmoud8276" }, body: "/override-author-review self override" },
      },
    },
    nonMaintainerHarness.client,
  );
  assert.equal(ignoredComment.exitCode, 0);
  assert.equal(getPrCalled, false);
  assert.equal(nonMaintainerHarness.statuses.length, 0);

  const duplicateAlertHarness = createFakeGitHubClient({
    listCommitPulls: async () => [],
    listOpenAlertIssues: async () => [
      { number: 300, body: "<!-- review-gates:main-push-alarm:deadbeef12345678 -->\nExisting alert" },
    ],
  });
  const rerunAlarm = await runReviewGatesEvent(
    {
      eventName: "push",
      repository: "owner/repo",
      actor: "Mahmoud8276",
      payload: {
        ref: "refs/heads/main",
        after: "deadbeef12345678",
        commits: [{ id: "deadbeef12345678" }],
      },
    },
    duplicateAlertHarness.client,
  );
  assert.equal(rerunAlarm.exitCode, 1);
  assert.equal(duplicateAlertHarness.createdIssues.length, 0);
});

test("review bodies can carry maintainer overrides, stale reminders refresh when linkage clears, and ZERO_SHA push skips", async () => {
  const reviewOverride = findMaintainerOverride([], [
    {
      author: "IBruteDude",
      state: "COMMENTED",
      body: "LGTM.\n/override-author-review Issue author out of office",
    },
  ]);
  assert.deepEqual(reviewOverride, {
    actor: "IBruteDude",
    reason: "Issue author out of office",
  });

  const clearedLinkageHarness = createFakeGitHubClient({
    listIssueComments: async () => [
      { id: 42, author: "github-actions[bot]", body: `${REMINDER_MARKER}\nstale awaiting message` },
    ],
  });
  const clearedRun = await runReviewGatesEvent(
    {
      eventName: "pull_request",
      repository: "owner/repo",
      actor: "Mahmoud8276",
      payload: {
        pull_request: {
          number: 252,
          user: { login: "Mahmoud8276" },
          body: "Part of #127",
          head: { ref: "main", sha: "clearedsha" },
          base: { ref: "main" },
          draft: false,
          requested_reviewers: [],
        },
      },
    },
    clearedLinkageHarness.client,
  );
  assert.equal(clearedRun.exitCode, 0);
  assert.equal(clearedLinkageHarness.updatedComments.length, 1);
  assert.equal(clearedLinkageHarness.updatedComments[0]?.commentId, 42);
  assert.match(clearedLinkageHarness.updatedComments[0]?.body ?? "", /No external issue author review/i);

  const deletionHarness = createFakeGitHubClient();
  const deletionRun = await runReviewGatesEvent(
    {
      eventName: "push",
      repository: "owner/repo",
      actor: "Mahmoud8276",
      payload: {
        ref: "refs/heads/main",
        after: "0000000000000000000000000000000000000000",
        commits: [],
      },
    },
    deletionHarness.client,
  );
  assert.equal(deletionRun.exitCode, 0);
  assert.equal(deletionHarness.createdIssues.length, 0);
});
