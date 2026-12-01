# SuperExchange

The suite's communication server: a Matrix Application Service that carries board work into chat
and the answers back. A gate, a question, a follow-up or a waiting card on a SuperPipeline board
appears in that board's room, the board's reminders, escalations and other notices about it are said
there, and an answer given in chat reaches the board. It takes those
events from the suite's event relay, and it speaks in board rooms under its own registration on
the homeserver.

Agent puppeting stays in AgentPod, and the push gateway moves to SuperMessage. The event formats
are treaty's ([`@superjackfruitlabs/treaty-matrix-events`](https://www.npmjs.com/package/@superjackfruitlabs/treaty-matrix-events)):
SuperExchange carries them, it does not define them.

Nothing requires it. SuperPipeline remains a board without it, and SuperMessage remains a plain
Matrix client. SuperExchange itself needs a SuperPipeline, an event relay and a Matrix homeserver.

## Status

In production, carrying the boards an operator has opted in. Each board moves one at a time. The
full picture, with the limits, is on the docs site's
[Status and limits](https://docs.superexchange.dev/status/) page.

What it carries today:

- **Board rooms**, made once, end-to-end encrypted with SuperExchange's own keys, with the
  board's people invited.
- **Gates, agent questions and SuperToolkit approval requests, delivery follow-ups and waiting
  cards.** Each is posted exactly once after a person has joined, and a person answers it from the
  room. The answer reaches SuperPipeline as that person.
- **Notices about those cards**: reminders, escalations, quorum progress, released and pulled-back
  approvals, failed and overridden checks. Each is said once, in reply to its card.
- **Pull-backs and check overrides** sent from chat.
- **Sweeps** that post cards the relay missed and settle in chat the cards settled on the board.
- **Calls (superdial)**: a LiveKit token service and the cleanup after a dead call client, in
  releases since v0.0.7. It is off until its five settings are present.

Only a person answers. An agent, a sender linked to nobody, another message or another room is
ignored. It needs SuperPipeline v0.0.30 or later for the notices, the follow-up and waiting-card
sweeps and the checks read. `SUPEREXCHANGE_PLAINTEXT_ROOMS=on` makes new rooms in plaintext, and
is refused on any homeserver whose server name does not start with `staging-`.

The docs site has the detail: [board chat](https://docs.superexchange.dev/board-chat/rooms/),
[events](https://docs.superexchange.dev/reference/events/),
[HTTP routes](https://docs.superexchange.dev/reference/routes/) and
[settings](https://docs.superexchange.dev/operate/settings/).

### Routes

| Route                                                | Who calls it   | What it does                                                                                                                           |
| ---------------------------------------------------- | -------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /healthz`                                       | anyone         | The health check                                                                                                                       |
| `PUT /_matrix/app/v1/transactions/:txn`              | the homeserver | Events in, applied once per transaction id                                                                                             |
| `POST /_matrix/app/v1/ping`                          | the homeserver | `{}`                                                                                                                                   |
| `GET /_matrix/app/v1/users/…`, `rooms/…`             | the homeserver | `M_NOT_FOUND` until rooms move here                                                                                                    |
| `POST /v1/relay/events`                              | the relay      | A signed `gate.pending`, `elicitation.pending`, `delivery.pending`, `attention.pending` or board-room notice, kept for opted-in boards |
| `GET /v1/boards`, `PUT`/`DELETE /v1/boards/:boardId` | the operator   | Opt a board in, disable it, list them                                                                                                  |
| `POST /v1/token`                                     | a call client  | A LiveKit token for a call the hub allows (superdial)                                                                                  |
| `POST /v1/delayed-leave`                             | a call client  | Its delayed leave, restarted while it is connected and sent when it leaves                                                             |
| `POST /v1/livekit-webhook`                           | LiveKit        | Signed participant and room events that drive the delayed leaves                                                                       |

## Run it

```sh
bun install
MATRIX_HOMESERVER_URL=http://127.0.0.1:6167 \
MATRIX_SERVER_NAME=example.test \
MATRIX_AS_TOKEN=… MATRIX_HS_TOKEN=… \
TREATY_RELAY_DELIVERY_SECRET=… \
SUPEREXCHANGE_OPERATOR_TOKEN_SHA256=$(printf %s "$OPERATOR_TOKEN" | shasum -a 256 | cut -d' ' -f1) \
SUPEREXCHANGE_DATA_DIR=$PWD/.data \
ORG_PLANE_URL=https://accounts.example ORG_PLANE_SERVICE_CREDENTIAL=svc_…:… \
SUPEREXCHANGE_CRYPTO_PASSPHRASE=$(openssl rand -base64 32) \
SUPERPIPELINE_URL=https://pipeline.example \
bun apps/exchange/src/main.ts
curl http://127.0.0.1:8080/healthz
```

| Setting                                 | What it is                                                                                                                                                                                                                         |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MATRIX_HOMESERVER_URL`                 | Where the homeserver's client-server API answers                                                                                                                                                                                   |
| `MATRIX_SERVER_NAME`                    | The homeserver's server name                                                                                                                                                                                                       |
| `MATRIX_AS_TOKEN`                       | The `as_token` of this appservice's registration                                                                                                                                                                                   |
| `MATRIX_HS_TOKEN`                       | The `hs_token` of this appservice's registration                                                                                                                                                                                   |
| `TREATY_RELAY_DELIVERY_SECRET`          | The secret the event relay signs its deliveries to this service                                                                                                                                                                    |
| `SUPEREXCHANGE_OPERATOR_TOKEN_SHA256`   | The SHA-256 (64 hex digits) of the operator's bearer token for `/v1/boards`                                                                                                                                                        |
| `SUPEREXCHANGE_DATA_DIR`                | The directory the store's database lives in; `/data` when unset                                                                                                                                                                    |
| `PORT`                                  | Where it listens; 8080 when unset                                                                                                                                                                                                  |
| `SUPEREXCHANGE_PLAINTEXT_ROOMS`         | `on` or `off` (default). Staging only: see Status                                                                                                                                                                                  |
| `SUPEREXCHANGE_CRYPTO_PASSPHRASE`       | At least 32 characters; encrypts the speaker's crypto store. Required while plaintext rooms are off; unset, nothing is encrypted                                                                                                   |
| `ORG_PLANE_URL`                         | Where the organization plane (Accounts) answers                                                                                                                                                                                    |
| `ORG_PLANE_SERVICE_CREDENTIAL`          | This service's credential there, `svc_<20 hex>:<secret>`                                                                                                                                                                           |
| `SUPERPIPELINE_URL`                     | SuperPipeline's API, where gates are resolved and read; also the assertion and service-token audience                                                                                                                              |
| `SUPERPIPELINE_BOARD_URL`               | Optional: the board web app's base URL, https, a path allowed; no user, password, query or fragment. A card posted in a room then links to `<url>/b/<board>/c/<card>`, which everyone in the room sees; unset, cards carry no link |
| `SUPEREXCHANGE_SWEEP_SECONDS`           | How often the gate, question, follow-up and waiting-card sweeps ask each enabled board, and unposted notices are tried again: whole seconds from 15 to 86400; 60 when unset                                                        |
| `LIVEKIT_URL`                           | superdial: LiveKit's public `ws(s)://` URL, given to callers                                                                                                                                                                       |
| `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` | superdial: the LiveKit API key tokens are signed with and webhooks are checked against                                                                                                                                             |
| `LIVEKIT_API_URL`                       | superdial, optional: LiveKit's server API, http(s); `LIVEKIT_URL` with `wss` read as `https` when unset                                                                                                                            |
| `SUPERDIAL_HUB_URL`                     | superdial: the AgentPod hub, where its membership check answers                                                                                                                                                                    |
| `SUPERDIAL_MEMBERSHIP_TOKEN`            | superdial: the bearer for that check                                                                                                                                                                                               |

A missing or malformed setting stops it before it listens, naming the setting, never its value.
The five superdial settings go together: none set, the token service is off; some set, it stops
and names the missing ones.

## Production

A `vX.Y.Z` tag on main deploys production through the suite's shared release workflow
(`.github/workflows/release.yml`, settings in `.github/release-config.json`, on the GitHub mirror
only). It checks that forge CI passed for the tag's commit, or runs `bun run check` at the tag
when it cannot read that; then the production host runs that tag's
`deploy/production/release.sh` through its forced-command deploy key (`superexchange <tag>`), and
the release notes go up on GitHub with the tag's section of [`CHANGELOG.md`](CHANGELOG.md). Only
the operator pushes tags. The deploy needs the mirror's `PROD_HOST` variable and the
`PROD_SSH_KEY` and `PROD_KNOWN_HOSTS` secrets.

`release.sh` builds the tag's image, recreates the service (`deploy/production/compose.yml`),
waits for `/healthz` and checks that the service reaches the homeserver. If the release fails
those checks, the release that ran before is put back. Before each release it takes an online
copy of the store; on a rollback it restores that copy when the new build had moved the schema,
because a build refuses a database written by a newer one.

| What           | Where                                                                                    |
| -------------- | ---------------------------------------------------------------------------------------- |
| Settings       | `/etc/superexchange/superexchange.env`, written by the host's provisioning               |
| Store          | `/var/lib/superexchange` on the host, mounted at `/data`, owned by the image's `bun`     |
| Crypto store   | `/var/lib/superexchange/crypto/`: back it up with the database                           |
| Listens        | `127.0.0.1:8795`: the homeserver's registration url and the operator's board API         |
| Relay delivery | as `superexchange` on the event relay's network (`treaty_relay`): deploy the relay first |
| Homeserver     | at its public name (`MATRIX_HOMESERVER_URL`), which the container resolves to the host   |
| Deployed tag   | `/etc/superexchange/deployed`                                                            |

`SUPEREXCHANGE_PLAINTEXT_ROOMS` is forced `off` in the production compose file, and the service
refuses it on a homeserver whose name does not start with `staging-` regardless.

## Checks

`bun run check` runs what CI runs: format, typecheck, lint and tests.

## Licence

[MIT](LICENSE)
