# Changelog

Each release deploys SuperExchange to production. The host builds the tag's image, checks it,
and puts the release before it back when the checks fail.

## Unreleased

## v0.0.10 — 2026-12-18

- Board chat carries access requests. An agent's request for access, hosted on the board as an
  approval request with an `access-request/v1` subject, is posted in the room with **Grant access**
  and **Deny**, and a workspace owner's answer is carried back. As for every approval request, an
  agent's answer is refused without a word. For every question bound to a subject, a preview that
  is incomplete is posted without its approving options and keeps its decline (an approval
  answered anyway is refused still). Treaty 0.0.31.

## v0.0.9 — 2026-12-01

- Cards link to the board. With the new optional setting `SUPERPIPELINE_BOARD_URL` (the board web
  app's base URL, the AgentPod hub's setting of the same name; https only, a path allowed, no user,
  password, query or fragment), every gate, question, follow-up, waiting card, overdue checks card
  and escalation posted in a room, and every card moved below for an admin who joined, carries
  `deep_link` to `<url>/b/<board>/c/<card>`, in the hub's shape. The link is shown to everyone in
  the room. Unset, nothing links, as before. A broker approval request belongs to no card and
  never links.
- An approval answered in chat is read back from the board before its receipt, as the hub does,
  and said the way the sweep says it (one mapping). An approval held until its release time says
  when it goes ahead, and the receipt carries `held_until`. The approval that completes a quorum
  gate gets its receipt at once, with the board's decision, decider, choice and hold; before, it
  waited for the next sweep. One pulled back before the read is changes requested. A gate the
  board still reads as pending is recorded and nothing is said. The read gives up after 4 s.
- SuperPipeline and Accounts requests give up on a timer of their own instead of
  `AbortSignal.timeout`, which on Bun 1.2.8 fired late or not at all. A board or a plane that
  never answered could hold board chat's queue, which asks the plane who a sender is, for their
  assertion and for a decider's label, and asks the board to resolve and read back a gate.

## v0.0.8 — 2026-11-29

- Board rooms are made on homeservers whose default room version is 12 or later (tuwunel 2.x).
  Before, creating one failed with `400 M_INVALID_PARAM: creator user IDs are not allowed in
the users field`. The service reads the server's default room version
  (`m.room_versions`), names it in `createRoom`, and lists the speaker in the power levels only
  for versions before 12, where the creator's power still comes from `users`. On a server whose
  default is before 12 a board room is made as before (the speaker at 100), now in the version
  the server named.

## v0.0.7 — 2026-11-27

- superdial's LiveKit token service (contract C5), off unless `LIVEKIT_URL`, `LIVEKIT_API_KEY`,
  `LIVEKIT_API_SECRET`, `SUPERDIAL_HUB_URL` and `SUPERDIAL_MEMBERSHIP_TOKEN` are set.
  `POST /v1/token` trades a Matrix OpenID token for a LiveKit token once the AgentPod hub's
  membership check allows the call; a refusal is 403 with the hub's reason.
  `POST /v1/delayed-leave` and `POST /v1/livekit-webhook` keep a caller's delayed leave alive
  while LiveKit has it connected and send it when it leaves, so a client that dies leaves the
  call. The leaves are kept in the store (schema version 10). Supported homeserver: tuwunel
  2.0.0. Needs the hub's membership check (AgentPod) and LiveKit (estate).

## v0.0.6 — 2026-11-24

- A gate cancelled on the board (its card moved by hand or archived while the review was pending)
  now closes its card in chat. The sweep reads the gate as `cancelled` and posts treaty's
  `cancelled` receipt, naming nobody, once; a cancelled gate not yet posted is never posted.
  Before, the card stayed open and answerable. Needs treaty v0.0.18.

## v0.0.5 — 2026-11-23

- Relay deliveries follow the suite's receiver status contract. A reminder, an escalation or a
  quorum, release or pull-back notice for a gate or question that has arrived but is not yet
  posted is answered 503, so the relay sends it again instead of losing it; a delivery the
  service could not handle just now (its store failed) is 503 too, rather than an unhandled 500.
- A principal id is asked about only when it is in treaty's grammar (`prn_` and 20 hex digits);
  a looser id names nobody and reaches neither the organization plane nor an invite.
- No change in behaviour: `treaty.json` declares what SuperExchange produces and consumes, and CI
  runs `treaty verify` against it. Tests hold every request the SuperPipeline and Accounts clients
  send to treaty's `decisions.v1` and `plane.v1` contracts, and run the plane's refusals through
  the Accounts client.
- Treaty 0.0.17.

## v0.0.4 — 2026-11-16

- Gate messages in board rooms now list the opening run's linked artifacts, preserving pinned
  SuperLibrary version links; gates with no linked artifact say so explicitly.

## v0.0.3 — 2026-11-13

- A waiting card raised an hour or more before it is posted says when it was raised and how long
  before the post that was, at the head of its summary ("Raised 6 Nov, 06:32 UTC, 7 days before
  this card was posted; what it says is as of then."), in the prose and in the card's summary
  field. A card re-posted for an escalation says it as of that post.
- A waiting card's receipt line is a reply to the card it settles, so any client shows which card
  it closed. The structured outcome at the card is unchanged.
- No change in behaviour. Lint is type-aware (oxlint with oxlint-tsgolint) and held by a
  per-rule ratchet; the architecture test also refuses runtime import cycles and files over
  1,000 lines; the store is split into a migrations list, a model and one module per table
  group, behind the same `Store` interface. `docs/code-quality.md` describes the checks.
- Releases run on the suite's shared release workflow: the tag gate reads forge CI's result for
  the tag's commit, and every tag gets release notes on GitHub.

## v0.0.2 — 2026-11-12

- First release in production: everything listed under v0.0.1.
- The release checks that the tag is on main without fetching again, which a private repository
  refused.

## v0.0.1 — 2026-11-12

Never deployed: the release stopped at its tag check (fixed in v0.0.2).

- SuperExchange, the Matrix application service for SuperPipeline's board rooms: an operator opts
  a board in, and its gates, questions, approval requests, delivery follow-ups and waiting cards
  are posted to the board's room once, from the event relay.
- A person answers in the room, and the answer acts at SuperPipeline as that person, with one
  receipt. Reminders, escalations, quorum progress, held approvals, checks, pull-backs and
  overrides are said once, in reply to their card.
- A periodic sweep settles gates decided elsewhere and posts what the relay missed
  (`SUPEREXCHANGE_SWEEP_SECONDS`).
- Board rooms are end-to-end encrypted. Plaintext rooms are a staging-only switch.
- A person whose Matrix account is linked to nobody is told how to link it, at most once a day
  per room.
- The store is SQLite with versioned migrations; a production release snapshots it first and
  restores it on a rollback that crosses a migration.
