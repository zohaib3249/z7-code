import { USER_SERVER } from "../tools/askUser.ts";

export const APP_LOOK = `mcp__${USER_SERVER}__app_look`;
export const APP_DO = `mcp__${USER_SERVER}__app_do`;
/** All that stands in every conversation; the rest Claude asks the tool. */
export const APP_LINE = `${APP_LOOK} and ${APP_DO}: what this app has a button for, when the user asks for it: accept and commit changes, push, pull requests, reviews, other chats, automations, tickets, plugins, skills, MCP servers, artifacts, settings, limits, a page of the app. The first one looks, the second one shows the user a card they press. For these use them, not commands like git commit, git push or gh.`;
/** When the user corrects how something is done. */
export const REMEMBER_LINE = `When the user corrects HOW you work in a way that will hold next time too ("use pnpm here", "no comments in the code"), do it, and at the end of that answer offer once to remember it: ${APP_DO} with remember_rule. Not for what only this task needs, not for what the rules say already, and not again after a no.`;
/** In a chat that works alone. */
export const APP_LOOK_LINE = `${APP_LOOK}: how things stand in this app: changes, pull requests, chats, automations, tickets, limits. It only looks.`;
