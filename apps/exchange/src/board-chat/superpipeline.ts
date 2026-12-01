/**
 * SuperPipeline, as board chat needs it: resolving a gate, answering a question, recording a
 * follow-up's live link (or switching it to automatic delivery), resuming or archiving a waiting
 * card, pulling a held approval back and overriding a check, each as the person who answered; and
 * reading a board's gates, questions, follow-ups, waiting cards and a card's checks with this
 * service's own token for the sweeps and the notices.
 *
 * Resolving **as the person who answered**, with an assertion minted for that answer, is ported
 * from the AgentPod hub's `services/board-chat/gate-resolve.ts` (`resolveGateAtSuperpipeline`):
 * `POST /v1/boards/:boardId/gates/:gateId/resolve` with `Authorization: Bearer <assertion>` and
 * `{ decision, comment?, approvalSubjectId?, approvalSubjectDigest? }`. Calling with this
 * service's own token instead would attribute every approval to one account and void
 * SuperPipeline's separation-of-duties check; that is why the token is minted per answer rather
 * than held.
 *
 * The outcome is `{ ok: true }` or a code: the assertion's (`IDENTITY_UNAVAILABLE`,
 * `ASSERTION_REFUSED`, `ASSERTION_MISMATCH`), `UNREACHABLE` when the board could not be reached,
 * or the board's own `{ error: { code } }` (`GATE_NOT_PENDING`, …), else `HTTP_<status>`.
 *
 * Reading (`createSuperpipelineReads`) is this service's own: a service token on `gates:read`
 * (the organization plane's, `accounts.ts`), on `GET /v1/boards/:boardId/gates/pending` (the
 * board's pending gates, each a `gate.pending` body) and `GET /v1/boards/:boardId/gates/:gateId`
 * (one gate, and how it was decided); and, on `approval-requests:relay`,
 * `GET /v1/boards/:boardId/elicitations/pending` (the board's pending questions, broker approval
 * requests included, each an `elicitation.pending` body). On the same `gates:read`, also
 * `GET /v1/boards/:boardId/deliveries/pending` (`delivery.pending` bodies),
 * `GET /v1/boards/:boardId/attention/pending` (`attention.pending` bodies) and
 * `GET /v1/boards/:boardId/cards/:cardId/checks` (a card's checks, which an escalation of overdue
 * checks lists). Treaty's `decisions.v1` contract holds every one of these routes. Only reads:
 * deciding stays with the person. A refusal (an `error.v1` body) throws `SuperpipelineError`,
 * because "nothing pending" and "this token is refused" must never read alike; a 401 also drops
 * the held token, so the next read asks the plane for a new one.
 */
import { assertionFailureCode, type ServiceTokens } from "./accounts.ts";

export interface ResolveInput {
  boardId: string;
  gateId: string;
  /** The option id the person chose. Not checked against a list here: the board judges it. */
  decision: string;
  comment: string | null;
  principalId: string;
  senderMxid: string;
  /** gate.v2: the subject the person was shown, so the board can bind to it. */
  approvalSubject?: { id: string; digest: string };
}

export interface ResolveDeps {
  /** SuperPipeline's API URL. */
  baseUrl: string;
  /** An assertion for the person: the organization plane's, never this service's own token. */
  mint(subject: { principalId: string; senderMxid: string }): Promise<string>;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export type ResolveResult = { ok: true } | { ok: false; code: string };

export async function resolveGateAtSuperpipeline(
  input: ResolveInput,
  deps: ResolveDeps,
): Promise<ResolveResult> {
  return postAsPerson(
    input,
    `/v1/boards/${encodeURIComponent(input.boardId)}/gates/${encodeURIComponent(input.gateId)}/resolve`,
    {
      decision: input.decision,
      ...(input.comment ? { comment: input.comment } : {}),
      ...(input.approvalSubject
        ? {
            approvalSubjectId: input.approvalSubject.id,
            approvalSubjectDigest: input.approvalSubject.digest,
          }
        : {}),
    },
    deps,
  );
}

export interface QuestionAnswerInput {
  boardId: string;
  elicitationId: string;
  /** The option chosen; absent for a free-text answer to a question with no options. */
  option?: string;
  /** What the person typed: a free-text answer, or the input an option asked for. */
  text?: string;
  /** On a subject-bound question: the binding recorded when it was posted. */
  subject?: { id: string; digest: string };
  principalId: string;
  senderMxid: string;
}

/**
 * Answer a board question as the person who answered (the hub's
 * `answerElicitationAtSuperpipeline`): `POST /v1/boards/:boardId/elicitations/:elicitationId/answer`
 * with the person's assertion and `{ option?, text?, subject? }`. A broker approval request
 * (`apr_…`) answers through the same route; the board refuses the asking agent itself, and only
 * owners and admins may allow a request. The outcome is read as a gate's is.
 */
export async function answerQuestionAtSuperpipeline(
  input: QuestionAnswerInput,
  deps: ResolveDeps,
): Promise<ResolveResult> {
  return postAsPerson(
    input,
    `/v1/boards/${encodeURIComponent(input.boardId)}/elicitations/${encodeURIComponent(input.elicitationId)}/answer`,
    {
      ...(input.option !== undefined ? { option: input.option } : {}),
      ...(input.text !== undefined ? { text: input.text } : {}),
      ...(input.subject !== undefined ? { subject: input.subject } : {}),
    },
    deps,
  );
}

export interface FollowupAnswerInput {
  boardId: string;
  gateId: string;
  /** The live link the person recorded, or a switch to automatic delivery. */
  change: { liveUrl: string } | { mode: "automatic" };
  principalId: string;
  senderMxid: string;
}

/**
 * Record a manual delivery's live link, or switch it to automatic delivery, as the person who
 * answered the follow-up (the hub's `updateDeliveryAtSuperpipeline`):
 * `POST /v1/boards/:boardId/gates/:gateId/delivery` with the person's assertion and `{ liveUrl }` or
 * `{ mode: "automatic" }`. The board checks who decided the gate, so this is never this service.
 */
export async function answerFollowupAtSuperpipeline(
  input: FollowupAnswerInput,
  deps: ResolveDeps,
): Promise<ResolveResult> {
  return postAsPerson(
    input,
    `/v1/boards/${encodeURIComponent(input.boardId)}/gates/${encodeURIComponent(input.gateId)}/delivery`,
    "liveUrl" in input.change
      ? { liveUrl: input.change.liveUrl }
      : { mode: "automatic" },
    deps,
  );
}

/** What an answer to a waiting card asks the board for. */
export type AttentionAction =
  | { kind: "resume"; toStageKey: string | null; comment: string }
  | { kind: "archive"; comment: string | null };

export interface AttentionAnswerInput {
  boardId: string;
  cardId: string;
  waitId: string;
  action: AttentionAction;
  principalId: string;
  senderMxid: string;
}

/**
 * Resume a waiting card (here, or at an earlier stage), or archive it, as the person who answered
 * (the hub's `answerAttentionAtSuperpipeline`): `POST /v1/boards/:boardId/cards/:cardId/resume`
 * with `{ comment, toStageKey?, expectedWaitId }`, or `…/archive` with `{ expectedWaitId, comment? }`.
 * The wait goes as `expectedWaitId`, so a late answer never acts on another wait: the board refuses
 * a stale one `WAIT_CHANGED` and changes nothing.
 */
export async function answerAttentionAtSuperpipeline(
  input: AttentionAnswerInput,
  deps: ResolveDeps,
): Promise<ResolveResult> {
  const card = `/v1/boards/${encodeURIComponent(input.boardId)}/cards/${encodeURIComponent(input.cardId)}`;
  const a = input.action;
  if (a.kind === "resume") {
    return postAsPerson(
      input,
      `${card}/resume`,
      {
        comment: a.comment,
        ...(a.toStageKey !== null ? { toStageKey: a.toStageKey } : {}),
        expectedWaitId: input.waitId,
      },
      deps,
    );
  }
  return postAsPerson(
    input,
    `${card}/archive`,
    {
      expectedWaitId: input.waitId,
      ...(a.comment !== null ? { comment: a.comment } : {}),
    },
    deps,
  );
}

export interface PullBackInput {
  boardId: string;
  gateId: string;
  comment: string;
  principalId: string;
  senderMxid: string;
}

/**
 * Pull a held approval back before its release time, as the person who sent the pull-back (the
 * hub's `pullBackAtSuperpipeline`): `POST /v1/boards/:boardId/gates/:gateId/pull-back` with the
 * person's assertion and `{ comment }`. A person-only route, judged like a decision on the gate.
 */
export async function pullBackAtSuperpipeline(
  input: PullBackInput,
  deps: ResolveDeps,
): Promise<ResolveResult> {
  return postAsPerson(
    input,
    `/v1/boards/${encodeURIComponent(input.boardId)}/gates/${encodeURIComponent(input.gateId)}/pull-back`,
    { comment: input.comment },
    deps,
  );
}

export interface CheckOverrideInput {
  boardId: string;
  cardId: string;
  checkName: string;
  comment: string;
  principalId: string;
  senderMxid: string;
}

/**
 * Override a machine check, as the person who sent the override (the hub's
 * `overrideCheckAtSuperpipeline`): `POST /v1/boards/:boardId/cards/:cardId/checks/:name/override`
 * with the person's assertion and `{ comment }`. The board judges who may (a workspace owner or
 * admin by the role in the verified token, never the producer of the work).
 */
export async function overrideCheckAtSuperpipeline(
  input: CheckOverrideInput,
  deps: ResolveDeps,
): Promise<ResolveResult> {
  return postAsPerson(
    input,
    `/v1/boards/${encodeURIComponent(input.boardId)}/cards/${encodeURIComponent(input.cardId)}/checks/${encodeURIComponent(input.checkName)}/override`,
    { comment: input.comment },
    deps,
  );
}

/** POST `body` to `path` as the person: an assertion minted for them, never this service's token. */
async function postAsPerson(
  who: { principalId: string; senderMxid: string },
  path: string,
  body: Record<string, unknown>,
  deps: ResolveDeps,
): Promise<ResolveResult> {
  let token: string;
  try {
    token = await deps.mint({
      principalId: who.principalId,
      senderMxid: who.senderMxid,
    });
  } catch (error) {
    // Refused or unreachable is a failed outcome the caller reports, never a token-less call to
    // the board. Anything else throws.
    const code = assertionFailureCode(error);
    if (code === null) throw error;
    return { ok: false, code };
  }

  const base = deps.baseUrl.replace(/\/+$/, "");
  let answered: { ok: boolean; status: number; json: unknown };
  try {
    // Answers are carried one at a time: a board that never answers must not stall the rest.
    answered = await within(deps.timeoutMs ?? 10_000, async (signal) => {
      const response = await (deps.fetch ?? fetch)(`${base}${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(body),
        signal,
      });
      if (response.ok) return { ok: true, status: response.status, json: null };
      return {
        ok: false,
        status: response.status,
        json: await response.json().catch(() => null),
      };
    });
  } catch {
    // The network, not a refusal: a refusal is final and this is not.
    return { ok: false, code: "UNREACHABLE" };
  }
  if (answered.ok) return { ok: true };

  // The code is what matters: the board answers 403 for SEPARATION_OF_DUTIES and 409 for
  // GATE_NOT_PENDING, different situations with the same shape.
  return {
    ok: false,
    code: errorCode(answered.json) ?? `HTTP_${answered.status}`,
  };
}

/**
 * Run a request with a signal that aborts after `ms`, on a timer of our own, not
 * `AbortSignal.timeout`: Bun's fires late, or not at all, when nothing else holds the event loop
 * (as `calls/hub.ts` found). The body is read inside the budget too.
 */
async function within<T>(
  ms: number,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await work(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

/** `{ error: { code } }`'s code, or null. */
function errorCode(body: unknown): string | null {
  if (typeof body !== "object" || body === null || !("error" in body))
    return null;
  const error = body.error;
  if (typeof error !== "object" || error === null || !("code" in error))
    return null;
  return typeof error.code === "string" && error.code !== ""
    ? error.code.slice(0, 64)
    : null;
}

/** SuperPipeline did not answer a read: its status (0 when it could not be reached) and code. */
export class SuperpipelineError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(
      `SuperPipeline answered ${status === 0 ? "nothing" : status} (${code})`,
    );
    this.name = "SuperpipelineError";
  }
}

/** One gate as its board reads it now, kept to what a receipt needs. */
export interface BoardGate {
  /**
   * `pending`, `resolved` or `cancelled` (a card moved or archived with its review pending).
   * `resolved` with a decision, or `cancelled`, settles a card here (`gate-sweep.ts`); anything
   * else is left alone.
   */
  status: string;
  decision: string | null;
  /** Who decided: a principal id, never said in a room; null when the board does not say. */
  decidedBy: string | null;
  /** On a choice gate, the variant an approval chose; null otherwise. */
  chosen: { id: string; label: string } | null;
  /** A held approval's release time, when the board says one holds it. */
  heldUntil: string | null;
  /** Who pulled a held approval back (a principal id), when one was. */
  pulledBackBy: string | null;
}

export interface SuperpipelineReads {
  /** The board's pending gates, unchecked: each is read with treaty's `isGatePending`. */
  pendingGates(boardId: string): Promise<unknown[]>;
  /** One gate. Throws `SuperpipelineError` when the board does not answer with one. */
  gate(boardId: string, gateId: string): Promise<BoardGate>;
  /**
   * The board's pending questions, broker approval requests included, unchecked: each is read
   * with treaty's `isElicitationPending`. Needs `approval-requests:relay`.
   */
  pendingQuestions(boardId: string): Promise<unknown[]>;
  /** The follow-ups the board is still owed, unchecked: each is read with `isDeliveryPending`. */
  pendingFollowups(boardId: string): Promise<unknown[]>;
  /** The cards waiting on a person, unchecked: each is read with `isAttentionPending`. */
  pendingAttention(boardId: string): Promise<unknown[]>;
  /**
   * A card's checks on its latest arrival at a stage with checks, unchecked (treaty's `checksV2`
   * reads them), or null when it never reached one or the board answers in another shape.
   */
  cardChecks(
    boardId: string,
    cardId: string,
  ): Promise<{ stageKey: string; status: string; checks: unknown[] } | null>;
}

export interface ReadsDeps {
  /** SuperPipeline's API URL. */
  baseUrl: string;
  /** This service's token for SuperPipeline. */
  tokens: ServiceTokens;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export function createSuperpipelineReads(deps: ReadsDeps): SuperpipelineReads {
  const base = deps.baseUrl.replace(/\/+$/, "");
  const doFetch = deps.fetch ?? fetch;
  const enc = encodeURIComponent;

  async function read(path: string): Promise<unknown> {
    const token = await deps.tokens.get();
    let answered: { ok: boolean; status: number; json: unknown };
    try {
      // Boards are swept one at a time: one that never answers must not stall the rest.
      answered = await within(deps.timeoutMs ?? 10_000, async (signal) => {
        const response = await doFetch(`${base}${path}`, {
          method: "GET",
          headers: {
            authorization: `Bearer ${token}`,
            accept: "application/json",
          },
          signal,
        });
        return {
          ok: response.ok,
          status: response.status,
          json: await response.json().catch(() => null),
        };
      });
    } catch {
      // Not chained: a fetch error can quote its request, and the request carries the token.
      throw new SuperpipelineError(0, "unreachable");
    }
    if (answered.ok) return answered.json;
    if (answered.status === 401) deps.tokens.invalidate();
    throw new SuperpipelineError(
      answered.status,
      errorCode(answered.json) ?? `HTTP_${answered.status}`,
    );
  }

  return {
    async pendingGates(boardId) {
      const body = await read(`/v1/boards/${enc(boardId)}/gates/pending`);
      const gates = field(body, "gates");
      if (!Array.isArray(gates))
        throw new SuperpipelineError(200, "malformed_response");
      return gates as unknown[];
    },

    async pendingQuestions(boardId) {
      const body = await read(
        `/v1/boards/${enc(boardId)}/elicitations/pending`,
      );
      const questions = field(body, "elicitations");
      // Absence from this list closes a question: a body without one is never read as empty.
      if (!Array.isArray(questions))
        throw new SuperpipelineError(200, "malformed_response");
      return questions as unknown[];
    },

    async pendingFollowups(boardId) {
      const body = await read(`/v1/boards/${enc(boardId)}/deliveries/pending`);
      const followups = field(body, "deliveries");
      // Absence from this list settles a follow-up: a body without one is never read as empty.
      if (!Array.isArray(followups))
        throw new SuperpipelineError(200, "malformed_response");
      return followups as unknown[];
    },

    async pendingAttention(boardId) {
      const body = await read(`/v1/boards/${enc(boardId)}/attention/pending`);
      const waiting = field(body, "attention");
      // Absence from this list closes a waiting card: a body without one is never read as empty.
      if (!Array.isArray(waiting))
        throw new SuperpipelineError(200, "malformed_response");
      return waiting as unknown[];
    },

    async cardChecks(boardId, cardId) {
      const body = await read(
        `/v1/boards/${enc(boardId)}/cards/${enc(cardId)}/checks`,
      );
      const view = field(body, "checks");
      const stageKey = field(view, "stageKey");
      const status = field(view, "status");
      const checks = field(view, "checks");
      if (
        typeof stageKey !== "string" ||
        typeof status !== "string" ||
        !Array.isArray(checks)
      )
        return null;
      return { stageKey, status, checks: checks as unknown[] };
    },

    async gate(boardId, gateId) {
      const body = await read(
        `/v1/boards/${enc(boardId)}/gates/${enc(gateId)}`,
      );
      const g = field(body, "gate");
      const status = field(g, "status");
      if (typeof status !== "string")
        throw new SuperpipelineError(200, "malformed_response");
      const text = (v: unknown) =>
        typeof v === "string" && v !== "" ? v : null;
      return {
        status,
        decision: text(field(g, "decision")),
        decidedBy: text(field(g, "decidedBy")),
        chosen: chosenVariantOf(field(g, "variants")),
        heldUntil: text(field(g, "heldUntil")),
        pulledBackBy: text(field(field(g, "pulledBack"), "by")),
      };
    },
  };
}

/** A field of a JSON value, or undefined when it is not an object or lacks it. */
function field(json: unknown, key: string): unknown {
  return typeof json === "object" && json !== null && key in json
    ? (json as Record<string, unknown>)[key]
    : undefined;
}

/**
 * The variant a choice gate's read marks `chosen`, or null when there is none or it cannot be
 * named from the read (the hub's `chosenVariantOf`). Its label is cut to one short line.
 */
function chosenVariantOf(
  variants: unknown,
): { id: string; label: string } | null {
  if (!Array.isArray(variants)) return null;
  for (const v of variants) {
    if (field(v, "chosen") !== true) continue;
    const id = field(v, "id");
    const label = field(v, "label");
    if (typeof id === "string" && typeof label === "string" && label.trim()) {
      return { id, label: label.replace(/\s+/g, " ").trim().slice(0, 80) };
    }
  }
  return null;
}
