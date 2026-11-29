import { fetchPoll, type Poll } from "../integrations/anonylist/poll.js";
import type { DraftStore, Draft } from "../drafts/store.js";
import {
  resolveSelections,
  validateOutput,
  type Notes,
} from "../renderers/poll-summary.js";
import {
  generateOutput,
  type Generate,
  type OutputKind,
} from "./anonylist-summary.js";
export class PollService {
  constructor(
    readonly store: DraftStore,
    private generate: Generate,
    private fetchOptions: {
      timeoutMs: number;
      retries: number;
      signal?: AbortSignal;
    },
  ) {}
  create = async ({
    url,
    instructions = "",
    selected = [],
  }: {
    url: string;
    instructions?: string;
    selected?: string[];
  }): Promise<Draft> => {
    const poll = await fetchPoll({ url, ...this.fetchOptions });
    const notes: Notes = {
      instructions,
      selected: resolveSelections(poll, selected),
    };
    const discord = await generateOutput({
      poll,
      notes,
      kind: "discord",
      generate: this.generate,
    });
    const outline = await generateOutput({
      poll,
      notes,
      kind: "outline",
      generate: this.generate,
    });
    return this.store.create({
      discord,
      outline,
      pollUrl: poll.url,
      pollTimestamp: poll.fetchedAt,
      instructions,
      poll: { data: poll, notes },
    });
  };
  edit = ({
    id,
    revision,
    field,
    text,
  }: {
    id: string;
    revision: number;
    field: OutputKind;
    text: string;
  }): Draft => {
    const d = this.store.get(id);
    validateOutput({ text, kind: field, pollUrl: d.pollUrl });
    return this.store.edit({ id, revision, field, text });
  };
  regenerate = async ({
    id,
    field,
  }: {
    id: string;
    field: OutputKind;
  }): Promise<Draft> => {
    const d = this.store.get(id);
    const { data: poll, notes } = d.poll as { data: Poll; notes: Notes };
    const text = await generateOutput({
      poll,
      notes,
      kind: field,
      generate: this.generate,
    });
    return this.edit({ id, field, text, revision: d.revision });
  };
}
