import { USER_SERVER } from "../tools/askUser.ts";

export const APP_LOOK = `mcp__${USER_SERVER}__app_look`;
export const APP_DO = `mcp__${USER_SERVER}__app_do`;
/** All that stands in every conversation; the rest Claude asks the tool. */
export const APP_LINE = `${APP_LOOK} and ${APP_DO}: what this app has a button for: commit, push, pull requests, reviews, chats, automations, tickets, plugins, skills, MCP servers, artifacts, settings, limits. The first looks, the second shows the user a card they press. Not git commit, git push or gh.`;
/** When the user corrects how something is done. */
export const REMEMBER_LINE = `${APP_DO} with remember_rule: the user corrects how you work in a way that is not about this repo. Do it, and offer once at the end of that answer to remember it for every repo.`;
/** In a chat that works alone. */
export const APP_LOOK_LINE = `${APP_LOOK}: look at changes, pull requests, chats, automations and tickets in this app.`;
