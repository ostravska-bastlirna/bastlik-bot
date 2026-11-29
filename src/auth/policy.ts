import { AppError } from "../observability/errors.js";
export type Policy = {
  ownerId: string;
  guildId: string;
  sourceChannelId: string;
  publishChannelIds: string[];
};
export type Role = "owner" | "core-team" | "member";
type AuthorizeParams = {
  policy: Policy;
  userId: string;
  guildId: string | null;
  channelId: string;
  destination?: string;
};
export const authorize = ({
  policy,
  userId,
  guildId,
  channelId,
  destination,
}: AuthorizeParams): void => {
  if (
    userId !== policy.ownerId ||
    guildId !== policy.guildId ||
    channelId !== policy.sourceChannelId ||
    (destination !== undefined &&
      !policy.publishChannelIds.includes(destination))
  )
    throw new AppError("FORBIDDEN");
};
