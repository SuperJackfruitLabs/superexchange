/**
 * The client-server API, spoken as this appservice's registration: every request carries the
 * `as_token`, and may assert one of the namespace's users with `?user_id=` (the spec's identity
 * assertion). What the board rooms need: `whoami`, registering a localpart with
 * `m.login.application_service` and naming it, logging it in for an encryption device, creating
 * a room, reading whether a room is encrypted, resolving an alias, inviting, reading who has
 * joined, and sending an event under a caller-chosen transaction id. For superdial's token
 * service: the devices a user has (`keys/query`).
 *
 * `fetch` is injected so tests run without a homeserver. An error names the endpoint, the status
 * and the Matrix `errcode`, never the token and never the body the homeserver sent.
 */

export interface ClientDeps {
  /** Where the homeserver's client-server API answers. */
  homeserverUrl: string;
  /** The homeserver's server name, the part of a user id after the colon. */
  serverName: string;
  /** The registration's `as_token`. */
  asToken: string;
  fetch?: typeof fetch;
}

export class MatrixClientError extends Error {
  constructor(
    readonly endpoint: string,
    readonly status: number,
    readonly errcode: string | null,
  ) {
    super(`${endpoint} answered ${status}${errcode ? ` ${errcode}` : ""}`);
    this.name = "MatrixClientError";
  }
}

/** A localpart the spec allows in a user id (lowercase, historical characters excluded). */
const LOCALPART = /^[a-z0-9._=\-/+]{1,200}$/;

export interface AppserviceClient {
  /**
   * Who the homeserver says this token is, or the asserted user when `asUser` is given. Throws
   * when the homeserver answers for somebody else.
   */
  whoami(asUser?: string): Promise<{ userId: string }>;
  /**
   * Register a user in this appservice's namespace. `created` is false when it already existed
   * (`M_USER_IN_USE`), which is not an error: registration is idempotent here.
   */
  register(localpart: string): Promise<{ userId: string; created: boolean }>;
  /** Set a user's display name, as that user. */
  setDisplayName(userId: string, displayName: string): Promise<void>;
  /**
   * Log a namespace user in with `m.login.application_service`, for the device the homeserver
   * issues. Only the device id is answered: the access token that comes with it is dropped,
   * because every request is made as the appservice (`?user_id=&device_id=`).
   */
  login(localpart: string): Promise<{ deviceId: string }>;
  /**
   * Is the room end-to-end encrypted? Read from its `m.room.encryption` state, as `asUser`.
   * Throws when the homeserver cannot say: an unknown answer is never taken as "no".
   */
  roomEncrypted(asUser: string, roomId: string): Promise<boolean>;
  /**
   * Create a private room as `asUser`, under the alias localpart `aliasLocalpart`. An alias already
   * taken throws with `M_ROOM_IN_USE`. `encrypted` puts `m.room.encryption` (Megolm) in the
   * room's initial state; without it the room is made in plaintext.
   */
  createRoom(asUser: string, options: CreateRoomOptions): Promise<string>;
  /** The room a full alias (`#localpart:server`) points at, or null when it points nowhere. */
  resolveAlias(alias: string): Promise<string | null>;
  /** Invite `userId` into a room, as `asUser`. */
  invite(asUser: string, roomId: string, userId: string): Promise<void>;
  /** The users who have joined a room, asked as `asUser` (who must be in it). */
  joinedMembers(asUser: string, roomId: string): Promise<string[]>;
  /**
   * The ids of the devices `userId` has published keys for (`POST /keys/query`), asked as the
   * registration's own user (its `sender_localpart`, which always exists). Every device that can
   * take part in an encrypted call has keys.
   */
  userDevices(userId: string): Promise<string[]>;
  /**
   * Send an event as `asUser` under transaction id `txnId`, answering its event id. The
   * homeserver answers a repeated transaction id with the first send's event id rather than
   * sending again, so a retry under the same id is idempotent.
   */
  sendEvent(
    asUser: string,
    roomId: string,
    eventType: string,
    txnId: string,
    content: Record<string, unknown>,
  ): Promise<string>;
}

export interface CreateRoomOptions {
  aliasLocalpart: string;
  name: string;
  topic: string;
  /** Invited on creation. */
  invite: string[];
  /**
   * The users given a power level other than the preset's, by id. In a room version with
   * creator privilege (12 on) the creator is left out: it holds unlimited power by being the
   * creator, and a homeserver refuses it in `users`.
   */
  powerLevels?: Record<string, number>;
  encrypted: boolean;
}

/** The state event that turns a room's end-to-end encryption on. */
export const ROOM_ENCRYPTION_STATE = {
  type: "m.room.encryption",
  state_key: "",
  content: { algorithm: "m.megolm.v1.aes-sha2" },
} as const;

/**
 * Does this room version give its creators unlimited power (MSC4289), so that a creator may not
 * be named in the power levels' `users`? Room version 12 and every numbered version after it,
 * and the unstable hydra version that carried the change before 12. Any other version is the
 * older rule, where the creator's power is whatever `users` says.
 */
export function creatorsPrivileged(roomVersion: string): boolean {
  if (roomVersion === "org.matrix.hydra.11") return true;
  return /^\d+$/.test(roomVersion) && Number(roomVersion) >= 12;
}

/** A member of an object, or undefined when there is no object or no such member. */
const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null
    ? Object.entries(value).find(([name]) => name === key)?.[1]
    : undefined;

export function createClient(deps: ClientDeps): AppserviceClient {
  const fetchFn = deps.fetch ?? fetch;
  const base = deps.homeserverUrl.replace(/\/+$/, "");

  async function call(
    endpoint: string,
    path: string,
    init: {
      method: string;
      body?: unknown;
      query?: Record<string, string>;
      /** Assert this namespace user (`?user_id=`). */
      asUser?: string;
    },
  ): Promise<{ status: number; json: Record<string, unknown> }> {
    const url = new URL(base + path);
    for (const [k, v] of Object.entries(init.query ?? {}))
      url.searchParams.set(k, v);
    if (init.asUser !== undefined) url.searchParams.set("user_id", init.asUser);
    const headers: Record<string, string> = {
      authorization: `Bearer ${deps.asToken}`,
    };
    if (init.body !== undefined) headers["content-type"] = "application/json";
    let response: Response;
    try {
      response = await fetchFn(url, {
        method: init.method,
        headers,
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      });
    } catch {
      throw new MatrixClientError(endpoint, 0, null);
    }
    let json: Record<string, unknown> = {};
    try {
      const parsed: unknown = await response.json();
      if (typeof parsed === "object" && parsed !== null)
        json = parsed as Record<string, unknown>;
    } catch {
      // A body that is not JSON reads as empty; the status still says what happened.
    }
    return { status: response.status, json };
  }

  const errcodeOf = (json: Record<string, unknown>) =>
    typeof json.errcode === "string" ? json.errcode.slice(0, 64) : null;

  /** The answer's JSON when it is a 2xx; otherwise a MatrixClientError. */
  async function ok(
    endpoint: string,
    path: string,
    init: Parameters<typeof call>[2],
  ): Promise<Record<string, unknown>> {
    const { status, json } = await call(endpoint, path, init);
    if (status < 200 || status >= 300)
      throw new MatrixClientError(endpoint, status, errcodeOf(json));
    return json;
  }

  /**
   * The room version the homeserver makes rooms in by default (`m.room_versions`). A server that
   * answers without the capability means version 1, as the spec says; one that does not answer
   * throws, because guessing would make a room the server refuses or one the speaker cannot run.
   */
  async function defaultRoomVersion(asUser: string): Promise<string> {
    const json = await ok("capabilities", "/_matrix/client/v3/capabilities", {
      method: "GET",
      asUser,
    });
    const version = field(
      field(field(json, "capabilities"), "m.room_versions"),
      "default",
    );
    return typeof version === "string" && version !== "" ? version : "1";
  }

  const room = (roomId: string) =>
    `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}`;

  return {
    async whoami(asUser) {
      const endpoint = "whoami";
      const { status, json } = await call(
        endpoint,
        "/_matrix/client/v3/account/whoami",
        { method: "GET", ...(asUser ? { query: { user_id: asUser } } : {}) },
      );
      if (status !== 200)
        throw new MatrixClientError(endpoint, status, errcodeOf(json));
      const userId = json.user_id;
      if (typeof userId !== "string")
        throw new MatrixClientError(endpoint, status, null);
      if (asUser !== undefined && userId !== asUser) {
        throw new MatrixClientError(endpoint, status, "M_WRONG_USER");
      }
      return { userId };
    },

    async register(localpart) {
      const endpoint = "register";
      if (!LOCALPART.test(localpart)) {
        throw new MatrixClientError(endpoint, 0, "M_INVALID_USERNAME");
      }
      const { status, json } = await call(
        endpoint,
        "/_matrix/client/v3/register",
        {
          method: "POST",
          body: {
            type: "m.login.application_service",
            username: localpart,
            inhibit_login: true,
          },
        },
      );
      if (status === 200 && typeof json.user_id === "string") {
        return { userId: json.user_id, created: true };
      }
      const errcode = errcodeOf(json);
      if (status === 400 && errcode === "M_USER_IN_USE") {
        return { userId: `@${localpart}:${deps.serverName}`, created: false };
      }
      throw new MatrixClientError(endpoint, status, errcode);
    },

    async setDisplayName(userId, displayName) {
      await ok(
        "displayname",
        `/_matrix/client/v3/profile/${encodeURIComponent(userId)}/displayname`,
        { method: "PUT", asUser: userId, body: { displayname: displayName } },
      );
    },

    async login(localpart) {
      const endpoint = "login";
      if (!LOCALPART.test(localpart)) {
        throw new MatrixClientError(endpoint, 0, "M_INVALID_USERNAME");
      }
      const json = await ok(endpoint, "/_matrix/client/v3/login", {
        method: "POST",
        body: {
          type: "m.login.application_service",
          identifier: { type: "m.id.user", user: localpart },
        },
      });
      const deviceId = json.device_id;
      if (typeof deviceId !== "string" || deviceId === "")
        throw new MatrixClientError(endpoint, 200, null);
      return { deviceId };
    },

    async roomEncrypted(asUser, roomId) {
      const endpoint = "room_encryption";
      const { status, json } = await call(
        endpoint,
        `${room(roomId)}/state/m.room.encryption/`,
        { method: "GET", asUser },
      );
      if (status === 200) return true;
      if (status === 404 && errcodeOf(json) === "M_NOT_FOUND") return false;
      throw new MatrixClientError(endpoint, status, errcodeOf(json));
    },

    async createRoom(asUser, options) {
      const endpoint = "createRoom";
      // The power levels depend on the room version, so the version is the server's default
      // read first and then named in the request: the room is made in the version decided on.
      const roomVersion = await defaultRoomVersion(asUser);
      const users = Object.fromEntries(
        Object.entries(options.powerLevels ?? {}).filter(
          ([userId]) => !(creatorsPrivileged(roomVersion) && userId === asUser),
        ),
      );
      const json = await ok(endpoint, "/_matrix/client/v3/createRoom", {
        method: "POST",
        asUser,
        body: {
          room_alias_name: options.aliasLocalpart,
          name: options.name,
          topic: options.topic,
          preset: "private_chat",
          visibility: "private",
          invite: options.invite,
          room_version: roomVersion,
          initial_state: options.encrypted ? [ROOM_ENCRYPTION_STATE] : [],
          ...(Object.keys(users).length > 0
            ? { power_level_content_override: { users } }
            : {}),
        },
      });
      if (typeof json.room_id !== "string" || json.room_id === "")
        throw new MatrixClientError(endpoint, 200, null);
      return json.room_id;
    },

    async resolveAlias(alias) {
      const endpoint = "directory";
      const { status, json } = await call(
        endpoint,
        `/_matrix/client/v3/directory/room/${encodeURIComponent(alias)}`,
        { method: "GET" },
      );
      if (status === 404) return null;
      if (status !== 200)
        throw new MatrixClientError(endpoint, status, errcodeOf(json));
      return typeof json.room_id === "string" && json.room_id !== ""
        ? json.room_id
        : null;
    },

    async invite(asUser, roomId, userId) {
      await ok("invite", `${room(roomId)}/invite`, {
        method: "POST",
        asUser,
        body: { user_id: userId },
      });
    },

    async joinedMembers(asUser, roomId) {
      const json = await ok(
        "joined_members",
        `${room(roomId)}/joined_members`,
        {
          method: "GET",
          asUser,
        },
      );
      const joined = json.joined;
      return typeof joined === "object" && joined !== null
        ? Object.keys(joined)
        : [];
    },

    async userDevices(userId) {
      const json = await ok("keys/query", "/_matrix/client/v3/keys/query", {
        method: "POST",
        body: { device_keys: { [userId]: [] } },
      });
      const devices: unknown = Reflect.get(json.device_keys ?? {}, userId);
      return typeof devices === "object" && devices !== null
        ? Object.keys(devices)
        : [];
    },

    async sendEvent(asUser, roomId, eventType, txnId, content) {
      const endpoint = "send";
      const json = await ok(
        endpoint,
        `${room(roomId)}/send/${encodeURIComponent(eventType)}/${encodeURIComponent(txnId)}`,
        { method: "PUT", asUser, body: content },
      );
      if (typeof json.event_id !== "string" || json.event_id === "")
        throw new MatrixClientError(endpoint, 200, null);
      return json.event_id;
    },
  };
}
