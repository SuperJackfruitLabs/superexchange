/**
 * SuperExchange: the suite's communication server. Reads its settings, opens its store, builds
 * the speaker's encryption (its device and keys), wires board chat to the transport (gate cards,
 * questions, follow-ups and waiting cards out, the board's notices about them, people's answers,
 * pull-backs and check overrides back), then listens,
 * gives back any answer a stopped run left unfinished, queues every card delivered but not yet
 * posted, tries again every encrypted event still waiting for its key, and starts the gate,
 * question, follow-up and waiting-card sweeps (once now, then every
 * `SUPEREXCHANGE_SWEEP_SECONDS`). When its settings are present, it also serves superdial's
 * LiveKit token service and runs its delayed-leave loop, resuming the leaves it kept.
 */
import { join } from "node:path";
import {
  countEventTypes,
  createClient,
  createCryptoTransport,
  createSpeakerCrypto,
} from "./appservice/index.ts";
import {
  READ_BACK_MS,
  answerAttentionAtSuperpipeline,
  answerFollowupAtSuperpipeline,
  answerQuestionAtSuperpipeline,
  createAccounts,
  createApprovalScope,
  createAttentionAnswers,
  createBoardChat,
  createBoardRooms,
  createCheckOverrides,
  createEscalationRecipients,
  createFollowupAnswers,
  createPullBacks,
  createGateAnswers,
  createQuestionAnswers,
  createRoomSender,
  createServiceTokens,
  createSuperpipelineReads,
  describe,
  overrideCheckAtSuperpipeline,
  pullBackAtSuperpipeline,
  resolveGateAtSuperpipeline,
  startAttentionSweep,
  startFollowupSweep,
  startGateSweep,
  startQuestionSweep,
  startSweeper,
} from "./board-chat/index.ts";
import {
  createCallHomeserver,
  createDelayedLeaves,
  createLiveKit,
  createMembershipCheck,
} from "./calls/index.ts";
import { loadConfig } from "./config.ts";
import { SERVICE, createHandler } from "./routes/index.ts";
import { openStore } from "./store/index.ts";

const config = loadConfig(process.env);
const store = openStore(config.dataDir);
console.log(`${SERVICE}: store at schema version ${store.schemaVersion()}`);

if (config.plaintextRooms) {
  console.log(
    `${SERVICE}: new board rooms are made WITHOUT end-to-end encryption (staging only)`,
  );
}

const log = (line: string) => console.log(line);
const client = createClient(config);
const rooms = createBoardRooms({
  store,
  client,
  serverName: config.serverName,
  encryptNewRooms: !config.plaintextRooms,
  log,
});
const crypto =
  config.cryptoPassphrase === null
    ? null
    : createSpeakerCrypto({
        userId: rooms.speaker,
        storeDir: join(config.dataDir, "crypto"),
        passphrase: config.cryptoPassphrase,
        store,
        client,
        transport: createCryptoTransport(config),
        log,
      });
const sender = createRoomSender({
  store,
  client,
  crypto,
  plaintextRooms: config.plaintextRooms,
});
const accounts = createAccounts({
  url: config.orgPlaneUrl,
  credential: config.orgPlaneCredential,
});
// Named for the board that verifies it: SuperPipeline checks `aud` against its own URL.
const mint = (subject: { principalId: string; senderMxid: string }) =>
  accounts.assert({ ...subject, audience: config.superpipelineUrl });
// This service's own token, for reading only: SuperPipeline checks `aud` against its URL. One
// holder for the sweeps, the notices, the approval-request rule and reading a gate back.
const serviceTokens = createServiceTokens({
  accounts,
  audience: config.superpipelineUrl,
});
const reads = createSuperpipelineReads({
  baseUrl: config.superpipelineUrl,
  tokens: serviceTokens,
});
const readBack = createSuperpipelineReads({
  baseUrl: config.superpipelineUrl,
  tokens: serviceTokens,
  timeoutMs: READ_BACK_MS,
});
const answers = createGateAnswers({
  store,
  client: sender,
  speaker: rooms.speaker,
  accounts,
  resolveGate: (input) =>
    resolveGateAtSuperpipeline(input, {
      baseUrl: config.superpipelineUrl,
      // Named for the board that verifies it: SuperPipeline checks `aud` against its own URL.
      mint,
    }),
  // An approval taken is read back: a quorum's completing approval and a held one say so. The
  // read runs in board chat's one queue, so its request gives up at the answer's own budget.
  readGate: (boardId, gateId) => readBack.gate(boardId, gateId),
  labelFor: (principalId) => accounts.principalLabel(principalId),
  log,
});
const questions = createQuestionAnswers({
  store,
  client: sender,
  speaker: rooms.speaker,
  accounts,
  answerQuestion: (input) =>
    answerQuestionAtSuperpipeline(input, {
      baseUrl: config.superpipelineUrl,
      mint,
    }),
  log,
});
const followups = createFollowupAnswers({
  store,
  client: sender,
  speaker: rooms.speaker,
  accounts,
  answerFollowup: (input) =>
    answerFollowupAtSuperpipeline(input, {
      baseUrl: config.superpipelineUrl,
      mint,
    }),
  log,
});
const attention = createAttentionAnswers({
  store,
  client: sender,
  speaker: rooms.speaker,
  accounts,
  answerAttention: (input) =>
    answerAttentionAtSuperpipeline(input, {
      baseUrl: config.superpipelineUrl,
      mint,
    }),
  log,
});
const pullBacks = createPullBacks({
  store,
  client: sender,
  speaker: rooms.speaker,
  accounts,
  pullBack: (input) =>
    pullBackAtSuperpipeline(input, { baseUrl: config.superpipelineUrl, mint }),
  log,
});
const overrides = createCheckOverrides({
  store,
  client: sender,
  speaker: rooms.speaker,
  accounts,
  override: (input) =>
    overrideCheckAtSuperpipeline(input, {
      baseUrl: config.superpipelineUrl,
      mint,
    }),
  log,
});
const boardChat = createBoardChat({
  store,
  sender,
  rooms,
  crypto,
  answers,
  questions,
  followups,
  attention,
  pullBacks,
  overrides,
  notices: {
    invite: (roomId, userId) => client.invite(rooms.speaker, roomId, userId),
    recipients: createEscalationRecipients({
      tokens: serviceTokens,
      accounts,
      log,
    }),
    labelFor: (principalId) => accounts.principalLabel(principalId),
    reads,
  },
  // Unset, no card links anywhere.
  boardUrl: config.boardUrl,
  log,
});
const approvalRequestAllowed = createApprovalScope({
  tokens: serviceTokens,
  log,
});
const countEvents = countEventTypes(log);

// superdial's token service (C5): only with its settings. It reaches the homeserver tokenless
// (OpenID userinfo, the MSC4140 delayed-event action), and as this registration's own user only
// to list a caller's devices.
const calls = (() => {
  if (config.superdial === null) return null;
  const homeserver = createCallHomeserver({
    homeserverUrl: config.homeserverUrl,
    serverName: config.serverName,
  });
  const livekit = createLiveKit(config.superdial);
  const leaves = createDelayedLeaves({ store, homeserver, livekit, log });
  return {
    leaves,
    deps: {
      homeserver,
      hub: createMembershipCheck({
        hubUrl: config.superdial.hubUrl,
        token: config.superdial.membershipToken,
      }),
      livekit,
      leaves,
      userDevices: (userId: string) => client.userDevices(userId),
      log,
    },
  };
})();

const server = Bun.serve({
  port: config.port,
  fetch: createHandler({
    config,
    store,
    ...(crypto
      ? {
          onCrypto: async (tx) => {
            await crypto.receive(tx);
            // New keys may open events that were waiting for them.
            void boardChat
              .retryPending()
              .catch((error: unknown) =>
                log(
                  `board-chat: waiting encrypted events could not be retried (${describe(error)})`,
                ),
              );
          },
        }
      : {}),
    onEvents: async (txnId, events) => {
      await countEvents(txnId, events);
      await boardChat.onEvents(txnId, events);
    },
    onGateAccepted: boardChat.gateAccepted,
    onQuestionAccepted: boardChat.questionAccepted,
    onFollowupAccepted: boardChat.followupAccepted,
    onAttentionAccepted: boardChat.attentionAccepted,
    onNoticeAccepted: boardChat.noticeAccepted,
    approvalRequestAllowed,
    ...(calls ? { superdial: calls.deps } : {}),
    log,
  }),
});
console.log(`${SERVICE}: listening on :${server.port}`);
if (crypto) {
  // Built now, so the speaker's device and keys are published before anybody encrypts to it.
  // A failure is logged and tried again by the next transaction or send.
  crypto.start().then(
    () => console.log(`${SERVICE}: end-to-end encryption ready`),
    (error: unknown) =>
      console.log(
        `${SERVICE}: end-to-end encryption is not ready (${describe(error)}); it is tried again on the next use`,
      ),
  );
}
boardChat.resume();
if (calls) {
  calls.leaves.start();
  log(`${SERVICE}: the superdial token service is on`);
}
const sweep = startGateSweep(
  {
    store,
    board: reads,
    chat: boardChat,
    labelFor: (principalId) => accounts.principalLabel(principalId),
    log,
  },
  { intervalMs: config.sweepSeconds * 1000 },
);
const questionSweep = startQuestionSweep(
  { store, board: reads, chat: boardChat, approvalRequestAllowed, log },
  { intervalMs: config.sweepSeconds * 1000 },
);

// The follow-ups a board is still owed and the cards waiting on a person, read on the same
// `gates:read` token. Each sweep backs off on its own while every board fails.
const followupSweep = startFollowupSweep(
  { store, board: reads, chat: boardChat, log },
  { intervalMs: config.sweepSeconds * 1000 },
);
const attentionSweep = startAttentionSweep(
  { store, board: reads, chat: boardChat, log },
  { intervalMs: config.sweepSeconds * 1000 },
);

// Notices not yet posted (a send that failed) and joins still owed their re-posts: nothing
// redelivers them, so they are tried again on the sweep's interval. Reads no board.
const noticeRetry = startSweeper(
  async () => {
    boardChat.retryNotices();
    await boardChat.idle();
    return { boards: 0, failedBoards: 0 };
  },
  (error) =>
    log(`board-chat: notices could not be retried (${describe(error)})`),
  { intervalMs: config.sweepSeconds * 1000 },
);

async function shutdown() {
  calls?.leaves.stop();
  noticeRetry.stop();
  sweep.stop();
  questionSweep.stop();
  followupSweep.stop();
  attentionSweep.stop();
  await server.stop();
  // Before exit: an encryption machine open at exit aborts the process.
  await crypto?.close();
  store.close();
  process.exit(0);
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
