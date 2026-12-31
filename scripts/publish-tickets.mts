#!/usr/bin/env node
/**
 * scripts/publish-tickets.mts — bulk GitHub ticket publisher for `/to-tickets`.
 *
 * Reads a structured JSON ticket plan (`--plan <file|->` or piped stdin),
 * validates the DAG topologically, guards against duplicate titles under the
 * parent spec issue, creates tickets via `runGhWithRetry`, wires native GitHub
 * sub-issue and `blocked_by` (numeric database ID) edges, optionally assigns
 * to `@me`, and verifies the live GraphQL DAG automatically.
 *
 * Runs natively on Node 26 LTS (compatible with Node 22+) with zero dependencies.
 */
import { spawnSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { readRetryEnvOptions, runGhWithRetry, type GhRetryOptions } from "./gh-retry.mts";

export type TicketPlanItem = {
  id: string;
  title: string;
  body: string;
  labels?: string[];
  blockedBy?: Array<string | number>;
};

export type TicketPlan = {
  repo?: string;
  parentIssue: number;
  defaultLabels?: string[];
  assignees?: string[];
  tickets: TicketPlanItem[];
};

export type NormalizedBlocker =
  | { kind: "local"; id: string }
  | { kind: "external"; number: number };

export type OrderedTicket = {
  id: string;
  title: string;
  body: string;
  labels: string[];
  blockers: NormalizedBlocker[];
};

export type PublishedTicketResult = {
  id: string;
  title: string;
  number: number | null;
  databaseId: number | null;
  url: string | null;
  labels: string[];
  blockedByIds: string[];
  blockedByNumbers: number[];
};

export type PublishReport = {
  repo: string;
  parentIssue: number;
  dryRun: boolean;
  assignees: string[];
  tickets: PublishedTicketResult[];
  verified: boolean;
  verificationErrors: string[];
};

export type PublishOptions = {
  repo?: string;
  dryRun?: boolean;
  assignMe?: boolean;
  cwd?: string;
  ghCommand?: string;
  maxAttempts?: number;
  baseDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  logStderr?: (message: string) => void;
};

type LiveSubIssueNode = {
  number: number;
  title: string;
  assignees: string[];
  labels: string[];
  blockedBy: number[];
  blockedByHasNextPage: boolean;
};

const REPO_SLUG_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

const USAGE = `Usage: node scripts/publish-tickets.mts [--plan <path|->] [options]

Publish a structured JSON ticket plan as native GitHub sub-issues with native blocked_by edges.
Reads from stdin when --plan is '-' or omitted on a non-TTY pipe.

Options:
  --plan <path|->      Path to JSON ticket plan file, or '-' to read from stdin.
  --repo <owner/repo>  Target GitHub repository (defaults to plan.repo or git origin remote).
  --dry-run            Validate plan, check existing duplicates under parent, and print plan with zero writes.
  --assign-me          Assign created tickets to the authenticated GitHub login (gh api user).
  -h, --help           Show this help message and exit.
`;

function parseBlockerRef(raw: string | number, ticketId: string, localIds: ReadonlySet<string>): NormalizedBlocker {
  if (typeof raw === "number") {
    if (!Number.isInteger(raw) || raw <= 0) {
      throw new Error(`Ticket '${ticketId}' has invalid numeric blocker '${raw}'; expected a positive issue number.`);
    }
    return { kind: "external", number: raw };
  }

  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error(`Ticket '${ticketId}' contains an empty blocker entry.`);
  }
  if (localIds.has(trimmed)) {
    if (trimmed === ticketId) {
      throw new Error(`Ticket '${ticketId}' cannot block itself.`);
    }
    return { kind: "local", id: trimmed };
  }
  const externalHash = /^#(\d+)$/.exec(trimmed);
  if (externalHash) {
    const num = Number.parseInt(externalHash[1], 10);
    if (num > 0) return { kind: "external", number: num };
  }
  throw new Error(
    `Ticket '${ticketId}' references unknown blocker '${raw}' (must match a local ticket id or an external issue number).`,
  );
}

export function validateAndOrderPlan(plan: TicketPlan): OrderedTicket[] {
  if (!plan || typeof plan !== "object") {
    throw new Error("Ticket plan must be a JSON object.");
  }
  if (!Number.isInteger(plan.parentIssue) || plan.parentIssue <= 0) {
    throw new Error(`Invalid parentIssue '${String(plan.parentIssue)}'; expected a positive integer.`);
  }
  if (plan.repo !== undefined && !REPO_SLUG_RE.test(plan.repo)) {
    throw new Error(`Invalid repo '${plan.repo}'; expected '<owner>/<repo>'.`);
  }
  if (!Array.isArray(plan.tickets) || plan.tickets.length === 0) {
    throw new Error("Ticket plan must include a non-empty 'tickets' array.");
  }

  const defaultLabels = plan.defaultLabels ?? ["ready-for-agent"];
  const localIds = new Set<string>();
  const seenTitles = new Map<string, string>();

  for (const item of plan.tickets) {
    if (!item || typeof item !== "object") {
      throw new Error("Every entry in 'tickets' must be an object.");
    }
    const id = typeof item.id === "string" ? item.id.trim() : "";
    const title = typeof item.title === "string" ? item.title.trim() : "";
    const body = typeof item.body === "string" ? item.body : "";
    if (!id) throw new Error("Every ticket must have a non-empty string 'id'.");
    if (!title) throw new Error(`Ticket '${id}' must have a non-empty string 'title'.`);
    if (!body.trim()) throw new Error(`Ticket '${id}' must have a non-empty string 'body'.`);

    if (localIds.has(id)) {
      throw new Error(`Duplicate ticket id '${id}' in plan.`);
    }
    localIds.add(id);

    const normalizedTitle = title.toLowerCase();
    const existingId = seenTitles.get(normalizedTitle);
    if (existingId !== undefined) {
      throw new Error(`Duplicate title '${title}' in plan (tickets '${existingId}' and '${id}').`);
    }
    seenTitles.set(normalizedTitle, id);
  }

  const normalizedById = new Map<string, OrderedTicket>();
  const inputOrder = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  const inDegree = new Map<string, number>();

  plan.tickets.forEach((item, index) => {
    const id = item.id.trim();
    inputOrder.set(id, index);
    dependents.set(id, []);
    inDegree.set(id, 0);
  });

  for (const item of plan.tickets) {
    const id = item.id.trim();
    const labels = (item.labels ?? defaultLabels).map((l) => l.trim()).filter(Boolean);
    const seenBlockerKeys = new Set<string>();
    const blockers: NormalizedBlocker[] = [];

    for (const rawBlocker of item.blockedBy ?? []) {
      const parsed = parseBlockerRef(rawBlocker, id, localIds);
      const key = parsed.kind === "local" ? `local:${parsed.id}` : `ext:${parsed.number}`;
      if (seenBlockerKeys.has(key)) continue;
      seenBlockerKeys.add(key);
      blockers.push(parsed);
      if (parsed.kind === "local") {
        dependents.get(parsed.id)!.push(id);
        inDegree.set(id, (inDegree.get(id) ?? 0) + 1);
      }
    }

    normalizedById.set(id, {
      id,
      title: item.title.trim(),
      body: item.body,
      labels,
      blockers,
    });
  }

  // Deterministic Kahn topological sort preserving input order among ready nodes
  const ready: string[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) ready.push(id);
  }
  ready.sort((a, b) => (inputOrder.get(a) ?? 0) - (inputOrder.get(b) ?? 0));

  const ordered: OrderedTicket[] = [];
  while (ready.length > 0) {
    const current = ready.shift()!;
    ordered.push(normalizedById.get(current)!);
    for (const next of dependents.get(current) ?? []) {
      const nextDeg = (inDegree.get(next) ?? 0) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg === 0) {
        ready.push(next);
        ready.sort((a, b) => (inputOrder.get(a) ?? 0) - (inputOrder.get(b) ?? 0));
      }
    }
  }

  if (ordered.length !== plan.tickets.length) {
    const cyclic = [...inDegree.entries()]
      .filter(([, deg]) => deg > 0)
      .map(([id]) => id);
    throw new Error(`Dependency cycle detected among tickets: ${cyclic.join(", ")}.`);
  }

  return ordered;
}

function inferRepoFromGitOrigin(cwd: string): string | null {
  const res = spawnSync("git", ["-C", cwd, "remote", "get-url", "origin"], { encoding: "utf8" });
  if (res.error || res.status !== 0) return null;
  const raw = (res.stdout ?? "").trim();
  const httpsMatch = /github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?$/.exec(raw);
  if (httpsMatch) return httpsMatch[1];
  const sshMatch = /github\.com:([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?$/.exec(raw);
  if (sshMatch) return sshMatch[1];
  return null;
}

function resolveRepo(plan: TicketPlan, options: PublishOptions): string {
  const repo = options.repo ?? plan.repo ?? inferRepoFromGitOrigin(options.cwd ?? process.cwd());
  if (!repo || !REPO_SLUG_RE.test(repo)) {
    throw new Error(
      `Unable to resolve valid '<owner>/<repo>'; set 'repo' in the ticket plan or pass '--repo <owner>/<repo>'.`,
    );
  }
  return repo;
}

async function runGhJson<T>(
  args: readonly string[],
  retryOptions: GhRetryOptions,
  contextLabel: string,
): Promise<T> {
  const res = await runGhWithRetry(args, retryOptions);
  if (res.status !== 0) {
    throw new Error(`${contextLabel} failed (exit ${res.status}): ${res.stderr.trim() || res.stdout.trim()}`);
  }
  try {
    return JSON.parse(res.stdout) as T;
  } catch (err) {
    throw new Error(
      `${contextLabel} returned invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

type ParentSubIssuesGraphQlResponse = {
  data?: {
    repository?: {
      issue?: {
        subIssues?: {
          pageInfo?: { hasNextPage: boolean; endCursor: string | null };
          nodes?: Array<{
            number: number;
            title: string;
            assignees?: { nodes?: Array<{ login: string }> };
            labels?: { nodes?: Array<{ name: string }> };
            blockedBy?: {
              pageInfo?: { hasNextPage: boolean; endCursor: string | null };
              nodes?: Array<{ number: number }>;
            };
          }>;
        };
      } | null;
    };
  };
  errors?: Array<{ message: string }>;
};

async function fetchParentSubIssues(
  repo: string,
  parentIssue: number,
  retryOptions: GhRetryOptions,
): Promise<LiveSubIssueNode[]> {
  const [owner, name] = repo.split("/");
  const nodes: LiveSubIssueNode[] = [];
  let cursor: string | null = null;

  while (true) {
    const afterClause: string = cursor ? `, after: ${JSON.stringify(cursor)}` : "";
    const query: string = `{ repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { issue(number: ${parentIssue}) { number subIssues(first: 50${afterClause}) { pageInfo { hasNextPage endCursor } nodes { number title assignees(first: 10) { nodes { login } } labels(first: 10) { nodes { name } } blockedBy(first: 50) { pageInfo { hasNextPage endCursor } nodes { number } } } } } } }`;

    const payload: ParentSubIssuesGraphQlResponse = await runGhJson<ParentSubIssuesGraphQlResponse>(
      ["api", "graphql", "-f", `query=${query}`],
      retryOptions,
      `Query parent #${parentIssue} sub-issues`,
    );

    if (payload.errors && payload.errors.length > 0) {
      throw new Error(
        `GraphQL error querying #${parentIssue}: ${payload.errors.map((e) => e.message).join("; ")}`,
      );
    }

    const subIssues = payload.data?.repository?.issue?.subIssues;
    if (!subIssues) {
      throw new Error(`Parent issue #${parentIssue} not found in ${repo}.`);
    }

    for (const node of subIssues.nodes ?? []) {
      nodes.push({
        number: node.number,
        title: node.title,
        assignees: (node.assignees?.nodes ?? []).map((a) => a.login),
        labels: (node.labels?.nodes ?? []).map((l) => l.name),
        blockedBy: (node.blockedBy?.nodes ?? []).map((b) => b.number),
        blockedByHasNextPage: node.blockedBy?.pageInfo?.hasNextPage ?? false,
      });
    }

    const nextCursor = subIssues.pageInfo?.hasNextPage ? subIssues.pageInfo.endCursor : null;
    if (nextCursor) {
      cursor = nextCursor;
    } else {
      break;
    }
  }

  return nodes;
}

async function resolveCurrentUser(retryOptions: GhRetryOptions): Promise<string> {
  const res = await runGhWithRetry(["api", "user", "--jq", ".login"], retryOptions);
  if (res.status !== 0 || !res.stdout.trim()) {
    throw new Error(`Failed to resolve authenticated GitHub login: ${res.stderr.trim() || "empty stdout"}`);
  }
  return res.stdout.trim();
}

function formatPartialCreatedSummary(
  createdById: ReadonlyMap<string, { number: number; title: string }>,
): string {
  if (createdById.size === 0) return "";
  const lines = [...createdById.entries()].map(
    ([id, item]) => `  - ${id}: #${item.number} (${item.title})`,
  );
  return `\nAlready created before failure (reconcile before retrying):\n${lines.join("\n")}`;
}

export async function publishTicketPlan(
  plan: TicketPlan,
  options: PublishOptions = {},
): Promise<PublishReport> {
  const ordered = validateAndOrderPlan(plan);
  const repo = resolveRepo(plan, options);
  const dryRun = options.dryRun ?? false;

  const retryOptions: GhRetryOptions = {
    ...(options.ghCommand ? { ghCommand: options.ghCommand } : {}),
    ...(options.cwd ? { cwd: options.cwd } : {}),
    ...(options.maxAttempts !== undefined ? { maxAttempts: options.maxAttempts } : {}),
    ...(options.baseDelayMs !== undefined ? { baseDelayMs: options.baseDelayMs } : {}),
    ...(options.sleep ? { sleep: options.sleep } : {}),
    ...(options.logStderr ? { logStderr: options.logStderr } : {}),
  };

  // 1. Resolve assignees upfront (read-only)
  const assigneeSet = new Set((plan.assignees ?? []).map((a) => a.trim()).filter(Boolean));
  if (options.assignMe) {
    assigneeSet.add(await resolveCurrentUser(retryOptions));
  }
  const assignees = [...assigneeSet];

  // 2. Duplicate-title guard against existing sub-issues under parentIssue (read-only)
  const existingSubIssues = await fetchParentSubIssues(repo, plan.parentIssue, retryOptions);
  const existingByTitle = new Map<string, LiveSubIssueNode>();
  for (const sub of existingSubIssues) {
    existingByTitle.set(sub.title.trim().toLowerCase(), sub);
  }
  const duplicates: string[] = [];
  for (const ticket of ordered) {
    const match = existingByTitle.get(ticket.title.trim().toLowerCase());
    if (match) {
      duplicates.push(`'${ticket.title}' already exists as #${match.number} under #${plan.parentIssue}`);
    }
  }
  if (duplicates.length > 0) {
    throw new Error(`Duplicate-title guard aborted publish:\n  - ${duplicates.join("\n  - ")}`);
  }

  // 3. Resolve external numeric blockers' database IDs upfront (read-only)
  const externalDbIds = new Map<number, number>();
  for (const ticket of ordered) {
    for (const blocker of ticket.blockers) {
      if (blocker.kind === "external" && !externalDbIds.has(blocker.number)) {
        const extIssue = await runGhJson<{ number: number; id: number }>(
          ["api", `repos/${repo}/issues/${blocker.number}`],
          retryOptions,
          `Fetch external blocker #${blocker.number}`,
        );
        externalDbIds.set(blocker.number, extIssue.id);
      }
    }
  }

  // 4. Dry-run exit: ZERO write calls executed
  if (dryRun) {
    return {
      repo,
      parentIssue: plan.parentIssue,
      dryRun: true,
      assignees,
      tickets: ordered.map((t) => ({
        id: t.id,
        title: t.title,
        number: null,
        databaseId: null,
        url: null,
        labels: t.labels,
        blockedByIds: t.blockers.filter((b) => b.kind === "local").map((b) => b.id),
        blockedByNumbers: t.blockers.filter((b) => b.kind === "external").map((b) => b.number),
      })),
      verified: true,
      verificationErrors: [],
    };
  }

  // 5. Create tickets in topological order and wire native sub-issues + blocked_by edges
  const createdById = new Map<string, { number: number; databaseId: number; url: string; title: string }>();
  const results: PublishedTicketResult[] = [];

  try {
    for (const ticket of ordered) {
      const createPayload: Record<string, unknown> = {
        title: ticket.title,
        body: ticket.body,
        labels: ticket.labels,
      };
      if (assignees.length > 0) {
        createPayload.assignees = assignees;
      }

      const created = await runGhJson<{ number: number; id: number; html_url: string }>(
        ["api", "--method", "POST", `repos/${repo}/issues`, "--input", "-"],
        { ...retryOptions, input: JSON.stringify(createPayload) },
        `Create ticket '${ticket.id}' (${ticket.title})`,
      );

      createdById.set(ticket.id, {
        number: created.number,
        databaseId: created.id,
        url: created.html_url,
        title: ticket.title,
      });

      // Attach native sub-issue edge under parentIssue
      const subRes = await runGhWithRetry(
        ["api", "--method", "POST", `repos/${repo}/issues/${plan.parentIssue}/sub_issues`, "--input", "-"],
        { ...retryOptions, input: JSON.stringify({ sub_issue_id: created.id }) },
      );
      if (subRes.status !== 0) {
        throw new Error(
          `Attach sub-issue #${created.number} under #${plan.parentIssue} failed (exit ${subRes.status}): ${subRes.stderr.trim() || subRes.stdout.trim()}`,
        );
      }

      // Wire native blocked_by edges using blocker numeric database IDs
      const blockedByNumbers: number[] = [];
      for (const blocker of ticket.blockers) {
        let blockerNumber: number;
        let blockerDbId: number;
        if (blocker.kind === "local") {
          const ref = createdById.get(blocker.id)!;
          blockerNumber = ref.number;
          blockerDbId = ref.databaseId;
        } else {
          blockerNumber = blocker.number;
          blockerDbId = externalDbIds.get(blocker.number)!;
        }
        blockedByNumbers.push(blockerNumber);

        const depRes = await runGhWithRetry(
          [
            "api",
            "--method",
            "POST",
            `repos/${repo}/issues/${created.number}/dependencies/blocked_by`,
            "--input",
            "-",
          ],
          { ...retryOptions, input: JSON.stringify({ issue_id: blockerDbId }) },
        );
        if (depRes.status !== 0) {
          throw new Error(
            `Wire blocked_by #${blockerNumber} -> #${created.number} failed (exit ${depRes.status}): ${depRes.stderr.trim() || depRes.stdout.trim()}`,
          );
        }
      }

      results.push({
        id: ticket.id,
        title: ticket.title,
        number: created.number,
        databaseId: created.id,
        url: created.html_url,
        labels: ticket.labels,
        blockedByIds: ticket.blockers.filter((b) => b.kind === "local").map((b) => b.id),
        blockedByNumbers,
      });
    }
  } catch (err) {
    const baseMsg = err instanceof Error ? err.message : String(err);
    throw new Error(`${baseMsg}${formatPartialCreatedSummary(createdById)}`);
  }

  // 6. Automatic post-publish GraphQL DAG verification
  let liveSubIssues: LiveSubIssueNode[];
  try {
    liveSubIssues = await fetchParentSubIssues(repo, plan.parentIssue, retryOptions);
  } catch (err) {
    const baseMsg = err instanceof Error ? err.message : String(err);
    throw new Error(`${baseMsg}${formatPartialCreatedSummary(createdById)}`);
  }
  const liveByNumber = new Map<number, LiveSubIssueNode>(
    liveSubIssues.map((node) => [node.number, node]),
  );
  const verificationErrors: string[] = [];

  for (const ticket of results) {
    const num = ticket.number!;
    const live = liveByNumber.get(num);
    if (!live) {
      verificationErrors.push(
        `Missing native sub-issue link under #${plan.parentIssue} for #${num} (${ticket.title}).`,
      );
      continue;
    }

    if (live.blockedByHasNextPage) {
      verificationErrors.push(
        `Truncated blocked_by page (>50 blockers) on #${num} (${ticket.title}); cannot verify complete DAG.`,
      );
    }

    const liveBlockerSet = new Set(live.blockedBy);
    for (const expectedBlocker of ticket.blockedByNumbers) {
      if (!liveBlockerSet.has(expectedBlocker)) {
        verificationErrors.push(
          `Missing native blocked_by edge on #${num} (${ticket.title}): expected blocker #${expectedBlocker}.`,
        );
      }
    }

    const liveLabelSet = new Set(live.labels.map((l) => l.toLowerCase()));
    for (const expectedLabel of ticket.labels) {
      if (!liveLabelSet.has(expectedLabel.toLowerCase())) {
        verificationErrors.push(
          `Missing expected label '${expectedLabel}' on #${num} (${ticket.title}).`,
        );
      }
    }

    const liveAssigneeSet = new Set(live.assignees.map((a) => a.toLowerCase()));
    for (const expectedAssignee of assignees) {
      if (!liveAssigneeSet.has(expectedAssignee.toLowerCase())) {
        verificationErrors.push(
          `Missing expected assignee '${expectedAssignee}' on #${num} (${ticket.title}).`,
        );
      }
    }
  }

  return {
    repo,
    parentIssue: plan.parentIssue,
    dryRun: false,
    assignees,
    tickets: results,
    verified: verificationErrors.length === 0,
    verificationErrors,
  };
}

async function main(argv: readonly string[]): Promise<number> {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: [...argv],
      strict: true,
      allowPositionals: false,
      options: {
        plan: { type: "string" },
        repo: { type: "string" },
        "dry-run": { type: "boolean", default: false },
        "assign-me": { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n${USAGE}`);
    return 2;
  }

  const values = parsed.values as {
    plan?: string;
    repo?: string;
    "dry-run": boolean;
    "assign-me": boolean;
    help: boolean;
  };

  if (values.help) {
    process.stdout.write(USAGE);
    return 0;
  }

  const planSource = values.plan ?? (!process.stdin.isTTY ? "-" : undefined);
  if (!planSource) {
    process.stderr.write(`Missing required option: --plan (or pipe JSON on stdin)\n${USAGE}`);
    return 2;
  }

  let plan: TicketPlan;
  try {
    const rawJson =
      planSource === "-" ? readFileSync(0, "utf8") : readFileSync(resolve(planSource), "utf8");
    plan = JSON.parse(rawJson) as TicketPlan;
  } catch (err) {
    process.stderr.write(
      `Failed to read ticket plan '${planSource}': ${err instanceof Error ? err.message : String(err)}\n`,
    );
    return 2;
  }

  const { maxAttempts, baseDelayMs } = readRetryEnvOptions(process.env);
  try {
    const report = await publishTicketPlan(plan, {
      repo: values.repo,
      dryRun: values["dry-run"],
      assignMe: values["assign-me"],
      maxAttempts,
      baseDelayMs,
    });
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return report.verified ? 0 : 1;
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }
}

function isDirectInvocation(): boolean {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1]));
  } catch {
    return false;
  }
}

if (isDirectInvocation()) {
  main(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((err) => {
      process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
      process.exit(1);
    });
}
