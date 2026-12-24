/** What the user's Slack app may do: each of them only reads. */
export const SLACK_RIGHTS: Readonly<Record<string, string>> = {
  "channels:history": "read messages in public channels",
  "groups:history": "read messages in private channels you are in",
  "im:history": "read your direct messages",
  "mpim:history": "read your group messages",
  "channels:read": "see the names of public channels",
  "groups:read": "see the names of private channels you are in",
  "im:read": "see who you have direct messages with",
  "mpim:read": "see your group messages in the list",
  "users:read": "see the names of people",
  "search:read": "search messages",
};
