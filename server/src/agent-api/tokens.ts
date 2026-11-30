import { randomBytes } from "node:crypto";

/**
 * The tokens agent sessions use the app's API with, in place of the user's session cookie: one per
 * session, made the first time it's asked for. A token is good while its session exists, and is only
 * held in memory, so a restart makes new ones.
 */
export class AgentTokens {
  private readonly tokens = new Map<string, string>();
  private readonly sessions = new Map<string, string>();

  constructor(private readonly exists: (sessionId: string) => boolean) {}

  /** The session's token. */
  of(sessionId: string): string {
    let token = this.tokens.get(sessionId);
    if (!token) {
      token = randomBytes(32).toString("base64url");
      this.tokens.set(sessionId, token);
      this.sessions.set(token, sessionId);
    }
    return token;
  }

  /** The session a token is for, while that session exists. */
  sessionOf(token: string): string | undefined {
    const id = this.sessions.get(token);
    return id && this.exists(id) ? id : undefined;
  }
}
