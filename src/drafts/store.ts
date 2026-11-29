import { AppError } from "../observability/errors.js";
import { DatabaseSync } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { migrate } from "../persistence/migrations.js";
import { acquireInstanceLock } from "../runtime/instance-lock.js";
export type DraftContent = {
  discord: string;
  outline: string;
  pollUrl: string;
  pollTimestamp: string;
  instructions: string;
  poll: unknown;
};
export type Draft = DraftContent & {
  id: string;
  revision: number;
  state:
    "draft" | "approved" | "sending" | "uncertain" | "published" | "rejected";
  createdAt: string;
  destination?: string;
  approvalHash?: string;
  actor?: string;
  messageId?: string;
};
type VersionParams = { id: string; revision: number };
type DestinationParams = VersionParams & { destination: string };
const digest = (d: Draft, destination: string): string =>
  createHash("sha256")
    .update(
      JSON.stringify([d.id, d.revision, d.discord, d.outline, destination]),
    )
    .digest("hex");
export class DraftStore {
  private db: DatabaseSync;
  private releaseLock: () => void;
  constructor(path: string) {
    this.releaseLock =
      path === ":memory:" ? () => {} : acquireInstanceLock(path);
    try {
      this.db = new DatabaseSync(path);
    } catch (error) {
      this.releaseLock();
      throw error;
    }
    try {
      this.db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;");
      migrate(this.db);
      // A crash after reserving a send has an unknown external outcome.
      this.transaction(() => {
        const pending = this.db
          .prepare(
            "SELECT body FROM drafts WHERE json_extract(body,'$.state')='sending'",
          )
          .all();
        for (const row of pending) {
          const draft = JSON.parse(String(row.body)) as Draft;
          this.save(
            { ...draft, state: "uncertain" },
            "recovered-uncertain",
            "system",
          );
        }
      });
    } catch (error) {
      this.db.close();
      this.releaseLock();
      throw error;
    }
  }
  close = (): void => {
    this.db.close();
    this.releaseLock();
  };
  private transaction = <T>(fn: () => T): T => {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  };
  private save = (d: Draft, event: string, actor = ""): Draft => {
    this.db
      .prepare("INSERT OR REPLACE INTO drafts VALUES(?,?)")
      .run(d.id, JSON.stringify(d));
    this.db
      .prepare("INSERT OR IGNORE INTO revisions VALUES(?,?,?)")
      .run(d.id, d.revision, JSON.stringify(d));
    this.db
      .prepare(
        "INSERT INTO audit(at,draft_id,event,actor,revision,details) VALUES(?,?,?,?,?,?)",
      )
      .run(
        new Date().toISOString(),
        d.id,
        event,
        actor,
        d.revision,
        JSON.stringify({
          destination: d.destination,
          approvalHash: d.approvalHash,
          messageId: d.messageId,
          state: d.state,
        }),
      );
    return d;
  };
  get = (id: string): Draft => {
    const r = this.db.prepare("SELECT body FROM drafts WHERE id=?").get(id);
    if (!r) throw new AppError("DRAFT_NOT_FOUND");
    return JSON.parse(String(r.body)) as Draft;
  };
  list = (): Draft[] =>
    this.db
      .prepare("SELECT body FROM drafts ORDER BY rowid DESC LIMIT 100")
      .all()
      .map((r) => JSON.parse(String(r.body)) as Draft);
  create = (content: DraftContent): Draft =>
    this.transaction(() =>
      this.save(
        {
          ...content,
          id: randomUUID(),
          revision: 1,
          state: "draft",
          createdAt: new Date().toISOString(),
        },
        "created",
      ),
    );
  edit = ({
    id,
    revision,
    field,
    text,
  }: VersionParams & { field: "discord" | "outline"; text: string }): Draft =>
    this.transaction(() => {
      const d = this.get(id);
      if (d.revision !== revision || !["draft", "approved"].includes(d.state))
        throw new AppError("DRAFT_CONFLICT");
      const next: Draft = {
        ...d,
        [field]: text,
        revision: d.revision + 1,
        state: "draft",
      };
      delete next.destination;
      delete next.approvalHash;
      delete next.actor;
      return this.save(next, "edited");
    });
  approve = ({
    id,
    revision,
    destination,
    actor,
  }: DestinationParams & { actor: string }): Draft =>
    this.transaction(() => {
      const d = this.get(id);
      if (d.revision !== revision || !["draft", "approved"].includes(d.state))
        throw new AppError("DRAFT_CONFLICT");
      return this.save(
        {
          ...d,
          state: "approved",
          destination,
          approvalHash: digest(d, destination),
          actor,
        },
        "approved",
        actor,
      );
    });
  reserve = ({ id, revision, destination }: DestinationParams): Draft =>
    this.transaction(() => {
      const d = this.get(id);
      if (
        d.revision !== revision ||
        d.state !== "approved" ||
        d.destination !== destination ||
        d.approvalHash !== digest(d, destination)
      )
        throw new AppError("APPROVAL_INVALID");
      return this.save({ ...d, state: "sending" }, "send-reserved", d.actor);
    });
  uncertain = (id: string): Draft =>
    this.transaction(() => {
      const d = this.get(id);
      if (d.state !== "sending") throw new AppError("DRAFT_CONFLICT");
      return this.save({ ...d, state: "uncertain" }, "send-uncertain");
    });
  published = ({ id, messageId }: { id: string; messageId: string }): Draft =>
    this.transaction(() => {
      const d = this.get(id);
      if (d.state !== "sending") throw new AppError("DRAFT_CONFLICT");
      return this.save({ ...d, state: "published", messageId }, "published");
    });
  reject = (id: string): Draft =>
    this.transaction(() => {
      const d = this.get(id);
      if (!["draft", "approved"].includes(d.state))
        throw new AppError("DRAFT_CONFLICT");
      return this.save({ ...d, state: "rejected" }, "rejected");
    });
}
