import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  publishTicketPlan,
  validateAndOrderPlan,
  type TicketPlan,
} from "./publish-tickets.mts";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_PATH = join(REPO_ROOT, "scripts", "publish-tickets.mts");

type FakeGitHubState = {
  repo: string;
  userLogin: string;
  nextNumber: number;
  nextDbId: number;
  issues: Record<
    string,
    {
      number: number;
      id: number;
      title: string;
      body: string;
      state: "OPEN" | "CLOSED";
      labels: string[];
      assignees: string[];
    }
  >;
  subIssues: Record<string, number[]>;
  blockedBy: Record<string, number[]>;
  /** Page size for GraphQL subIssues pagination tests (defaults to 50) */
  subIssuesPageSize?: number;
  /** Inject one-shot pre-connect dial timeouts matching "<METHOD>:<endpoint-substring>" */
  preConnectFailOnceOn?: string[];
  /** Inject fatal HTTP 500 failure on matching "<METHOD>:<endpoint-substring>" */
  fatalFailOn?: string[];
  /** Inject silent dropped sub_issue edge for a child title */
  dropSubIssueForTitle?: string;
  /** Inject silent dropped blocked_by edge for a child title */
  dropBlockedByForTitle?: string;
  /** Inject silent dropped assignee for a child title */
  dropAssigneeForTitle?: string;
  /** Inject silent dropped label for a child title */
  dropLabelForTitle?: string;
  /** Simulate >50 blockers pagination truncation on a child title */
  truncateBlockedByForTitle?: string;
  calls: Array<{ method: string; endpoint: string; body?: unknown; args: string[] }>;
};

function createFakeGitHubGh(initial: Partial<FakeGitHubState> = {}): {
  dir: string;
  ghPath: string;
  readState: () => FakeGitHubState;
  cleanup: () => void;
} {
  const dir = mkdtempSync(join(tmpdir(), "publish-tickets-test-"));
  const statePath = join(dir, "github-state.json");
  const ghPath = join(dir, "gh");

  const state: FakeGitHubState = {
    repo: "chromosphere-org/chromosphere",
    userLogin: "IBruteDude",
    nextNumber: 201,
    nextDbId: 9001,
    issues: {
      "200": {
        number: 200,
        id: 8000,
        title: "Spec 02: Auth and Governance",
        body: "Parent spec",
        state: "OPEN",
        labels: ["ready-for-agent"],
        assignees: [],
      },
    },
    subIssues: { "200": [] },
    blockedBy: {},
    preConnectFailOnceOn: [],
    fatalFailOn: [],
    calls: [],
    ...initial,
  };

  writeFileSync(statePath, JSON.stringify(state, null, 2), "utf8");

  writeFileSync(
    ghPath,
    `#!${process.execPath}
const fs = require("node:fs");
const statePath = ${JSON.stringify(statePath)};
const args = process.argv.slice(2);
const stdin = fs.readFileSync(0, "utf8");
const state = JSON.parse(fs.readFileSync(statePath, "utf8"));

function save() {
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2), "utf8");
}

if (args[0] !== "api") {
  process.stderr.write("fake gh only expects 'gh api ...', got: " + args.join(" ") + "\\n");
  process.exit(2);
}

let method = null;
let endpoint = null;
let jqFilter = null;
const fields = {};
let hasInput = false;

for (let i = 1; i < args.length; i++) {
  const a = args[i];
  if (a === "--method" || a === "-X") {
    method = args[++i].toUpperCase();
  } else if (a.startsWith("--method=")) {
    method = a.slice("--method=".length).toUpperCase();
  } else if (a === "-f" || a === "-F" || a === "--field" || a === "--raw-field") {
    const kv = args[++i];
    const eq = kv.indexOf("=");
    fields[kv.slice(0, eq)] = kv.slice(eq + 1);
  } else if (a === "--input") {
    args[++i];
    hasInput = true;
  } else if (a === "--jq" || a === "-q") {
    jqFilter = args[++i];
  } else if (!a.startsWith("-") && endpoint === null) {
    endpoint = a.replace(/^\\/+/, "");
  }
}

const body = hasInput && stdin.trim() ? JSON.parse(stdin) : Object.keys(fields).length > 0 ? fields : undefined;
if (!method) {
  method = body !== undefined ? "POST" : "GET";
}

state.calls.push({ method, endpoint, body, args });
function matchesMarker(marker) {
  const colon = marker.indexOf(":");
  if (colon === -1) return (endpoint || "").includes(marker);
  const mMethod = marker.slice(0, colon);
  const mSub = marker.slice(colon + 1);
  return method === mMethod && (endpoint || "").includes(mSub);
}

if (Array.isArray(state.preConnectFailOnceOn) && state.preConnectFailOnceOn.length > 0) {
  const idx = state.preConnectFailOnceOn.findIndex(matchesMarker);
  if (idx !== -1) {
    state.preConnectFailOnceOn.splice(idx, 1);
    save();
    process.stderr.write('Post "https://api.github.com/' + endpoint + '": dial tcp 140.82.121.5:443: i/o timeout\\n');
    process.exit(1);
  }
}

if (Array.isArray(state.fatalFailOn) && state.fatalFailOn.some(matchesMarker)) {
  save();
  process.stderr.write("gh: Internal Server Error (HTTP 500)\\n");
  process.exit(1);
}

if (endpoint === "user" && method === "GET") {
  save();
  if (jqFilter === ".login") {
    process.stdout.write(state.userLogin + "\\n");
  } else {
    process.stdout.write(JSON.stringify({ login: state.userLogin }) + "\\n");
  }
  process.exit(0);
}

if (endpoint === "graphql") {
  const q = fields.query || "";
  const numMatch = /issue\\s*\\(\\s*number:\\s*(\\d+)\\s*\\)/.exec(q);
  const parentNum = numMatch ? numMatch[1] : "200";
  const afterMatch = /after:\\s*"([^"]+)"/.exec(q);
  const startOffset = afterMatch ? Number.parseInt(afterMatch[1], 10) : 0;
  const pageSize = state.subIssuesPageSize || 50;
  const subNums = state.subIssues[parentNum] || [];
  const slice = subNums.slice(startOffset, startOffset + pageSize);
  const hasNextPage = startOffset + pageSize < subNums.length;
  const endCursor = hasNextPage ? String(startOffset + pageSize) : null;

  const nodes = slice
    .map((n) => state.issues[String(n)])
    .filter(Boolean)
    .map((iss) => ({
      number: iss.number,
      title: iss.title,
      assignees: { nodes: iss.assignees.map((login) => ({ login })) },
      labels: { nodes: iss.labels.map((name) => ({ name })) },
      blockedBy: {
        pageInfo: {
          hasNextPage: state.truncateBlockedByForTitle === iss.title,
          endCursor: state.truncateBlockedByForTitle === iss.title ? "more" : null,
        },
        nodes: (state.blockedBy[String(iss.number)] || []).map((b) => ({ number: b })),
      },
    }));
  save();
  process.stdout.write(
    JSON.stringify({
      data: {
        repository: {
          issue: {
            number: Number(parentNum),
            subIssues: {
              pageInfo: { hasNextPage, endCursor },
              nodes,
            },
          },
        },
      },
    }) + "\\n",
  );
  process.exit(0);
}

const getIssueMatch = /^repos\\/([^/]+\\/[^/]+)\\/issues\\/(\\d+)$/.exec(endpoint || "");
if (getIssueMatch && method === "GET") {
  const iss = state.issues[getIssueMatch[2]];
  save();
  if (!iss) {
    process.stderr.write("gh: Not Found (HTTP 404)\\n");
    process.exit(1);
  }
  process.stdout.write(JSON.stringify(iss) + "\\n");
  process.exit(0);
}

const createIssueMatch = /^repos\\/([^/]+\\/[^/]+)\\/issues$/.exec(endpoint || "");
if (createIssueMatch && method === "POST") {
  const number = state.nextNumber++;
  const id = state.nextDbId++;
  const assignees = state.dropAssigneeForTitle === body.title ? [] : (body.assignees || []);
  const labels = state.dropLabelForTitle === body.title ? [] : (body.labels || []);
  const iss = {
    number,
    id,
    title: body.title,
    body: body.body || "",
    state: "OPEN",
    labels,
    assignees,
    html_url: "https://github.com/" + createIssueMatch[1] + "/issues/" + number,
  };
  state.issues[String(number)] = iss;
  save();
  process.stdout.write(JSON.stringify(iss) + "\\n");
  process.exit(0);
}

const subIssueMatch = /^repos\\/([^/]+\\/[^/]+)\\/issues\\/(\\d+)\\/sub_issues$/.exec(endpoint || "");
if (subIssueMatch && method === "POST") {
  const parentNum = subIssueMatch[2];
  const childDbId = Number(body.sub_issue_id);
  const child = Object.values(state.issues).find((x) => x.id === childDbId);
  if (!child) {
    save();
    process.stderr.write("gh: Unprocessable Entity (HTTP 422): unknown sub_issue_id\\n");
    process.exit(1);
  }
  if (state.dropSubIssueForTitle !== child.title) {
    state.subIssues[parentNum] = state.subIssues[parentNum] || [];
    if (!state.subIssues[parentNum].includes(child.number)) {
      state.subIssues[parentNum].push(child.number);
    }
  }
  save();
  process.stdout.write(JSON.stringify({ ok: true }) + "\\n");
  process.exit(0);
}

const blockedByMatch = /^repos\\/([^/]+\\/[^/]+)\\/issues\\/(\\d+)\\/dependencies\\/blocked_by$/.exec(endpoint || "");
if (blockedByMatch && method === "POST") {
  const childNum = blockedByMatch[2];
  const child = state.issues[childNum];
  const blockerDbId = Number(body.issue_id);
  const blocker = Object.values(state.issues).find((x) => x.id === blockerDbId);
  if (!child || !blocker) {
    save();
    process.stderr.write("gh: Unprocessable Entity (HTTP 422): unknown issue_id\\n");
    process.exit(1);
  }
  if (state.dropBlockedByForTitle !== child.title) {
    state.blockedBy[childNum] = state.blockedBy[childNum] || [];
    if (!state.blockedBy[childNum].includes(blocker.number)) {
      state.blockedBy[childNum].push(blocker.number);
    }
  }
  save();
  process.stdout.write(JSON.stringify({ ok: true }) + "\\n");
  process.exit(0);
}

save();
process.stderr.write("fake gh unhandled: " + method + " " + endpoint + "\\n");
process.exit(1);
`,
    "utf8",
  );
  chmodSync(ghPath, 0o755);

  return {
    dir,
    ghPath,
    readState: () => JSON.parse(readFileSync(statePath, "utf8")) as FakeGitHubState,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

const BASE_ISSUES: FakeGitHubState["issues"] = {
  "150": {
    number: 150,
    id: 7500,
    title: "External prerequisite",
    body: "",
    state: "OPEN",
    labels: [],
    assignees: [],
  },
  "200": {
    number: 200,
    id: 8000,
    title: "Spec 02",
    body: "",
    state: "OPEN",
    labels: [],
    assignees: [],
  },
};

const SAMPLE_PLAN: TicketPlan = {
  repo: "chromosphere-org/chromosphere",
  parentIssue: 200,
  tickets: [
    {
      id: "t2",
      title: "Wire PermissionRegistry 3-tuple checks",
      body: "## What to build\n\nPermission checks.\n\nReferences: #200, ADR-0042",
      blockedBy: ["t1"],
    },
    {
      id: "t1",
      title: "Provision Host.Auth schema and AspNetUsers anchor",
      body: "## What to build\n\nAuth schema.\n\nReferences: #200, ADR-0042",
      blockedBy: [],
    },
    {
      id: "t3",
      title: "Build EmployeeSelfService isolated shell",
      body: "## What to build\n\nSelf-service shell.\n\nReferences: #200, ADR-0044",
      blockedBy: ["t1", "t2", 150],
    },
  ],
};

describe("publish-tickets.mts", () => {
  test("validates plan structure, orders tickets topologically, and rejects cycles or duplicate titles", () => {
    const ordered = validateAndOrderPlan(SAMPLE_PLAN);
    assert.deepEqual(
      ordered.map((t) => t.id),
      ["t1", "t2", "t3"],
    );

    assert.throws(
      () =>
        validateAndOrderPlan({
          repo: "o/r",
          parentIssue: 200,
          tickets: [
            { id: "a", title: "A", body: "body", blockedBy: ["b"] },
            { id: "b", title: "B", body: "body", blockedBy: ["a"] },
          ],
        }),
      /cycle/i,
    );

    assert.throws(
      () =>
        validateAndOrderPlan({
          repo: "o/r",
          parentIssue: 200,
          tickets: [
            { id: "a", title: "Same Title", body: "body" },
            { id: "b", title: "same title", body: "body" },
          ],
        }),
      /duplicate title/i,
    );

    assert.throws(
      () =>
        validateAndOrderPlan({
          repo: "o/r",
          parentIssue: 200,
          tickets: [{ id: "a", title: "A", body: "body", blockedBy: ["missing-id"] }],
        }),
      /unknown blocker/i,
    );
  });

  test("Prove-It: --dry-run validates plan, checks duplicates, and executes ZERO writes", async () => {
    const fake = createFakeGitHubGh({ issues: { ...BASE_ISSUES } });
    try {
      const report = await publishTicketPlan(SAMPLE_PLAN, {
        dryRun: true,
        assignMe: true,
        ghCommand: fake.ghPath,
        sleep: async () => {},
        logStderr: () => {},
      });

      assert.equal(report.dryRun, true);
      assert.equal(report.verified, true);
      assert.deepEqual(
        report.tickets.map((t) => t.id),
        ["t1", "t2", "t3"],
      );
      assert.deepEqual(report.assignees, ["IBruteDude"]);

      const state = fake.readState();
      const writeCalls = state.calls.filter(
        (c) => c.method !== "GET" && c.endpoint !== "graphql",
      );
      assert.deepEqual(writeCalls, [], `Expected zero write calls during --dry-run, got: ${JSON.stringify(writeCalls)}`);
      assert.equal(Object.keys(state.issues).length, 2);
    } finally {
      fake.cleanup();
    }
  });

  test("Prove-It: duplicate-title guard paginates subIssues and blocks duplicates on page 2 with zero writes", async () => {
    const fake = createFakeGitHubGh({
      subIssuesPageSize: 1,
      issues: {
        ...BASE_ISSUES,
        "198": {
          number: 198,
          id: 7998,
          title: "Unrelated first page ticket",
          body: "page 1",
          state: "OPEN",
          labels: ["ready-for-agent"],
          assignees: [],
        },
        "199": {
          number: 199,
          id: 7999,
          title: "Provision Host.Auth schema and AspNetUsers anchor",
          body: "already created on page 2",
          state: "OPEN",
          labels: ["ready-for-agent"],
          assignees: [],
        },
      },
      subIssues: { "200": [198, 199] },
    });

    try {
      await assert.rejects(
        () =>
          publishTicketPlan(SAMPLE_PLAN, {
            ghCommand: fake.ghPath,
            sleep: async () => {},
            logStderr: () => {},
          }),
        /already exists.*#199/i,
      );

      const state = fake.readState();
      const postCalls = state.calls.filter((c) => c.method === "POST" && c.endpoint !== "graphql");
      assert.deepEqual(postCalls, []);
      const gqlCalls = state.calls.filter((c) => c.endpoint === "graphql");
      assert.equal(gqlCalls.length, 2, "Expected 2 paginated GraphQL queries");
    } finally {
      fake.cleanup();
    }
  });

  test("creates tickets in topological order, retries POST pre-connect dial timeouts, wires edges + --assign-me, and verifies paginated DAG", async () => {
    const fake = createFakeGitHubGh({
      subIssuesPageSize: 2,
      issues: { ...BASE_ISSUES },
      preConnectFailOnceOn: [
        "POST:repos/chromosphere-org/chromosphere/issues",
        "POST:dependencies/blocked_by",
      ],
    });

    try {
      const report = await publishTicketPlan(SAMPLE_PLAN, {
        assignMe: true,
        ghCommand: fake.ghPath,
        sleep: async () => {},
        logStderr: () => {},
      });

      assert.equal(report.dryRun, false);
      assert.equal(report.verified, true);
      assert.deepEqual(report.verificationErrors, []);
      assert.equal(report.tickets.length, 3);

      const byId = new Map(report.tickets.map((t) => [t.id, t]));
      const t1 = byId.get("t1")!;
      const t2 = byId.get("t2")!;
      const t3 = byId.get("t3")!;

      assert.equal(t1.number, 201);
      assert.equal(t2.number, 202);
      assert.equal(t3.number, 203);
      assert.deepEqual(t1.blockedByNumbers, []);
      assert.deepEqual(t2.blockedByNumbers, [201]);
      assert.deepEqual(t3.blockedByNumbers, [201, 202, 150]);

      const state = fake.readState();
      // Confirm POST .../issues was actually retried (4 POST calls for 3 created issues)
      const createPosts = state.calls.filter(
        (c) => c.method === "POST" && c.endpoint === "repos/chromosphere-org/chromosphere/issues",
      );
      assert.equal(createPosts.length, 4, "Expected 1 retried pre-connect failure + 3 successful issue creates");
      const blockedByPosts = state.calls.filter(
        (c) => c.method === "POST" && (c.endpoint || "").includes("dependencies/blocked_by"),
      );
      assert.equal(blockedByPosts.length, 5, "Expected 1 retried pre-connect failure + 4 successful blocked_by edges");
      assert.deepEqual(state.subIssues["200"], [201, 202, 203]);
      assert.deepEqual(state.blockedBy["202"], [201]);
      assert.deepEqual(state.blockedBy["203"], [201, 202, 150]);
      assert.deepEqual(state.issues["201"]?.assignees, ["IBruteDude"]);
      assert.deepEqual(state.issues["201"]?.labels, ["ready-for-agent"]);
    } finally {
      fake.cleanup();
    }
  });

  test("Prove-It: post-publish GraphQL DAG verification catches missing sub-issues, blocked_by, labels, assignees, and truncated blocked_by pages", async () => {
    const cases: Array<[string, Partial<FakeGitHubState>, PublishOptions, RegExp]> = [
      [
        "missing sub-issue",
        { dropSubIssueForTitle: "Wire PermissionRegistry 3-tuple checks" },
        {},
        /sub-issue.*#202/i,
      ],
      [
        "missing blocked_by edge",
        { dropBlockedByForTitle: "Build EmployeeSelfService isolated shell" },
        {},
        /blocked_by.*#203/i,
      ],
      [
        "missing assignee",
        { dropAssigneeForTitle: "Provision Host.Auth schema and AspNetUsers anchor" },
        { assignMe: true },
        /assignee.*IBruteDude.*#201/i,
      ],
      [
        "missing label",
        { dropLabelForTitle: "Provision Host.Auth schema and AspNetUsers anchor" },
        {},
        /label.*ready-for-agent.*#201/i,
      ],
      [
        "truncated blocked_by page (>50 blockers)",
        { truncateBlockedByForTitle: "Build EmployeeSelfService isolated shell" },
        {},
        /truncated blocked_by.*#203/i,
      ],
    ];

    for (const [label, stateOverrides, opts, expectedPattern] of cases) {
      const fake = createFakeGitHubGh({
        issues: { ...BASE_ISSUES },
        ...stateOverrides,
      });
      try {
        const report = await publishTicketPlan(SAMPLE_PLAN, {
          ...opts,
          ghCommand: fake.ghPath,
          sleep: async () => {},
          logStderr: () => {},
        });
        assert.equal(report.verified, false, `${label}: expected verified=false`);
        assert.ok(
          report.verificationErrors.some((e) => expectedPattern.test(e)),
          `${label}: expected error matching ${expectedPattern}, got: ${JSON.stringify(report.verificationErrors)}`,
        );
      } finally {
        fake.cleanup();
      }
    }
  });

  test("reports already-created issue numbers on mid-publish failure so operators can reconcile safely", async () => {
    const fake = createFakeGitHubGh({
      issues: { ...BASE_ISSUES },
      fatalFailOn: ["POST:sub_issues"],
    });
    try {
      await assert.rejects(
        () =>
          publishTicketPlan(SAMPLE_PLAN, {
            ghCommand: fake.ghPath,
            sleep: async () => {},
            logStderr: () => {},
          }),
        /Already created before failure[\s\S]*t1: #201/,
      );
    } finally {
      fake.cleanup();
    }
  });

  test("CLI supports bare piped stdin, --plan -, --plan <file>, --dry-run, --assign-me, and returns exit 1 on verification failure", () => {
    const fake = createFakeGitHubGh({ issues: { ...BASE_ISSUES } });
    try {
      // Bare piped stdin without --plan
      const bareStdinRes = spawnSync(
        process.execPath,
        [CLI_PATH, "--dry-run", "--assign-me"],
        {
          cwd: REPO_ROOT,
          input: JSON.stringify(SAMPLE_PLAN),
          encoding: "utf8",
          env: {
            ...process.env,
            PATH: `${fake.dir}${delimiter}${process.env.PATH ?? ""}`,
            GH_RETRY_BASE_DELAY_MS: "0",
          },
        },
      );
      assert.equal(bareStdinRes.status, 0, bareStdinRes.stderr);
      const bareJson = JSON.parse(bareStdinRes.stdout) as { dryRun: boolean; verified: boolean; tickets: unknown[] };
      assert.equal(bareJson.dryRun, true);
      assert.equal(bareJson.verified, true);
      assert.equal(bareJson.tickets.length, 3);

      // Explicit --plan -
      const dryRes = spawnSync(
        process.execPath,
        [CLI_PATH, "--plan", "-", "--dry-run"],
        {
          cwd: REPO_ROOT,
          input: JSON.stringify(SAMPLE_PLAN),
          encoding: "utf8",
          env: {
            ...process.env,
            PATH: `${fake.dir}${delimiter}${process.env.PATH ?? ""}`,
            GH_RETRY_BASE_DELAY_MS: "0",
          },
        },
      );
      assert.equal(dryRes.status, 0, dryRes.stderr);

      // --plan <file> returns exit 1 when DAG verification detects a missing edge
      const fakeVerifyFail = createFakeGitHubGh({
        issues: { ...BASE_ISSUES },
        dropBlockedByForTitle: "Build EmployeeSelfService isolated shell",
      });
      try {
        const planPath = join(fakeVerifyFail.dir, "plan.json");
        writeFileSync(planPath, JSON.stringify(SAMPLE_PLAN), "utf8");
        const failRes = spawnSync(process.execPath, [CLI_PATH, "--plan", planPath], {
          cwd: REPO_ROOT,
          encoding: "utf8",
          env: {
            ...process.env,
            PATH: `${fakeVerifyFail.dir}${delimiter}${process.env.PATH ?? ""}`,
            GH_RETRY_BASE_DELAY_MS: "0",
          },
        });
        assert.equal(failRes.status, 1, `Expected exit 1 on verification failure, got ${failRes.status}`);
        const failJson = JSON.parse(failRes.stdout) as { verified: boolean; verificationErrors: string[] };
        assert.equal(failJson.verified, false);
        assert.ok(failJson.verificationErrors.some((e) => /blocked_by/i.test(e)));
      } finally {
        fakeVerifyFail.cleanup();
      }
    } finally {
      fake.cleanup();
    }
  });
});

type PublishOptions = Parameters<typeof publishTicketPlan>[1];
