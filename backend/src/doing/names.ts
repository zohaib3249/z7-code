import { USER_SERVER } from "../tools/askUser.ts";

export const APP_LOOK = `mcp__${USER_SERVER}__app_look`;
export const APP_DO = `mcp__${USER_SERVER}__app_do`;
/** All that stands in every conversation; the rest Claude asks the tool. */
export const APP_LINE = `${APP_LOOK} and ${APP_DO}: what this app has a button for, when the user asks for it: commit, push, pull requests, reviews, other chats, automations, tickets, plugins, skills, MCP servers, artifacts, settings, limits. The first one looks, the second shows the user a card they press. Use them and not git commit, git push or gh.`;
/** When the user corrects how something is done. */
export const REMEMBER_LINE = `The user corrects HOW you work in a way that holds next time too ("use pnpm here")? Do it, and at the end of that answer offer once to remember it: ${APP_DO} with remember_rule. Not what only this task needs or the rules say already, and not again after a no.`;
/** In a chat that works alone. */
export const APP_LOOK_LINE = `${APP_LOOK}: look at changes, pull requests, chats, automations and tickets in this app.`;
