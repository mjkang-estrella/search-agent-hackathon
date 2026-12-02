/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as account from "../account.js";
import type * as agentAccess from "../agentAccess.js";
import type * as agentView from "../agentView.js";
import type * as agents from "../agents.js";
import type * as auth from "../auth.js";
import type * as board from "../board.js";
import type * as chat from "../chat.js";
import type * as crons from "../crons.js";
import type * as delivery from "../delivery.js";
import type * as discovery from "../discovery.js";
import type * as evidence from "../evidence.js";
import type * as http from "../http.js";
import type * as ideas from "../ideas.js";
import type * as intentions from "../intentions.js";
import type * as matching from "../matching.js";
import type * as matchmaker from "../matchmaker.js";
import type * as members from "../members.js";
import type * as secrets from "../secrets.js";
import type * as supermemory from "../supermemory.js";
import type * as telem from "../telem.js";
import type * as validators from "../validators.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  account: typeof account;
  agentAccess: typeof agentAccess;
  agentView: typeof agentView;
  agents: typeof agents;
  auth: typeof auth;
  board: typeof board;
  chat: typeof chat;
  crons: typeof crons;
  delivery: typeof delivery;
  discovery: typeof discovery;
  evidence: typeof evidence;
  http: typeof http;
  ideas: typeof ideas;
  intentions: typeof intentions;
  matching: typeof matching;
  matchmaker: typeof matchmaker;
  members: typeof members;
  secrets: typeof secrets;
  supermemory: typeof supermemory;
  telem: typeof telem;
  validators: typeof validators;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {
  agent: import("@convex-dev/agent/_generated/component.js").ComponentApi<"agent">;
  auth: import("@convex-dev/auth/_generated/component.js").ComponentApi<"auth">;
  authGoogle: import("@convex-dev/auth/components/google/_generated/component.js").ComponentApi<"authGoogle">;
  authGithub: import("@convex-dev/auth/components/github/_generated/component.js").ComponentApi<"authGithub">;
};
