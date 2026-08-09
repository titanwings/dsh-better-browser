import { defineTool } from "@deepseek-ai/dsh-tools";
//#region lib/types/client.js
/**
* Kimi WebBridge daemon client: one POST /command call per browser action.
*
* The daemon lives at `http://127.0.0.1:10086` (installed by
* `curl -fsSL https://cdn.kimi.com/webbridge/install.sh | bash`). Every
* request carries a top-level `session` naming the current task; tabs opened
* under one session form one browser tab group. The daemon answers
* `{ok:true, data}` on success and `{ok:false, error:{code,message}}` on
* failure (extension not connected, unknown action, page errors, ...).
*
* @module @deepseek-ai/dsh-webbridge
*/
/** Daemon base URL; overridable for tests. */
const WEBBRIDGE_DEFAULT_URL = "http://127.0.0.1:10086";
/** A rejected daemon call. */
var WebBridgeError = class extends Error {
	code;
	action;
	constructor(message, code, action) {
		super(message);
		this.code = code;
		this.action = action;
		this.name = "WebBridgeError";
	}
};
/**
* Call the daemon once. Throws {@link WebBridgeError} on transport failure
* (daemon down) and returns the daemon's own rejection verbatim as a
* {@link WebBridgeFail} — the caller decides how to surface either.
*/
async function webbridgeCommand(action, args, session, baseUrl = WEBBRIDGE_DEFAULT_URL) {
	let response;
	try {
		response = await fetch(`${baseUrl}/command`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				action,
				args,
				session
			}),
			signal: AbortSignal.timeout(3e4)
		});
	} catch (error) {
		throw new WebBridgeError(`kimi-webbridge daemon unreachable at ${baseUrl} (start it with ~/.kimi-webbridge/bin/kimi-webbridge start): ${error instanceof Error ? error.message : String(error)}`, "daemon_unreachable", action);
	}
	if (!response.ok) throw new WebBridgeError(`kimi-webbridge daemon returned HTTP ${response.status}`, "http_error", action);
	const body = await response.json();
	if (body.ok) return body;
	throw new WebBridgeError(body.error.message, body.error.code, action);
}
//#endregion
//#region lib/types/tools.js
/**
* Kimi WebBridge model tools: browser control through the local daemon.
*
* Every tool talks to `127.0.0.1:10086` (the kimi-webbridge daemon), which
* drives the user's REAL browser (their login sessions included) through the
* WebBridge extension. Tools cover navigation, page reading (accessibility
* tree snapshot), interaction (click/fill), JS evaluation, screenshots, and
* tab management. A single `webbridge_session` parameter names the current
* task on every call — tabs opened under one session form one tab group.
*
* @module @deepseek-ai/dsh-webbridge
*/
/** Session label the model passes with every call (one task = one group). */
const SESSION_ARG = { session: {
	type: "string",
	required: true,
	description: [
		"Task/session name: one task = one name, kept constant across ALL calls of the",
		"task (never switch mid-task — that fragments tab groups). Name it after the",
		"task, not the site (e.g. \"camping-research\"). Tabs opened under one session",
		"form one browser tab group. On the first navigate of a task, tell the user",
		"once that the task's pages are collected under the group's visible label, and",
		"that you will close them whenever they ask."
	].join(" ")
} };
/** Shared output: the daemon's raw JSON payload plus a readable summary. */
const RAW_OUTPUT = {
	schema: {
		type: "object",
		additionalProperties: false,
		properties: {
			ok: { type: "boolean" },
			summary: { type: "string" },
			detail: { type: "json" }
		}
	},
	render: (_args, value) => [{
		type: "text",
		text: value.summary
	}]
};
/** Shared call presentation: a generic card with the action + URL. */
function present(title) {
	return (args) => ({
		card: "generic",
		title,
		kind: "other",
		rawInput: args
	});
}
/** Run one daemon action and fold the result into the shared output shape. */
async function run(action, args, session, baseUrl) {
	const result = await webbridgeCommand(action, args, session, baseUrl);
	if (!result.ok) return {
		ok: false,
		summary: "browser action failed",
		detail: {}
	};
	const data = result.data;
	return {
		ok: true,
		summary: compactSummary(data),
		detail: data
	};
}
/** Build a compact one-line summary from an action payload. */
function compactSummary(data) {
	const parts = [];
	for (const key of [
		"url",
		"title",
		"success",
		"tabId",
		"mode",
		"format",
		"sizeBytes",
		"type"
	]) {
		const value = data[key];
		if (value !== void 0 && value !== null) parts.push(`${key}=${typeof value === "object" ? JSON.stringify(value) : String(value)}`);
	}
	if (parts.length > 0) return parts.join(" ");
	const text = JSON.stringify(data);
	return text.length > 200 ? `${text.slice(0, 200)}…` : text;
}
/** Registry-ready tool set. `baseUrl` overrides the daemon address (tests). */
function webbridgeTools(baseUrl = WEBBRIDGE_DEFAULT_URL) {
	return {
		navigate: defineTool({
			name: "webbridge_navigate",
			description: [
				"Open a URL in the user's real browser (their login sessions included) and make",
				"that tab the current one. Use newTab=true when pages should coexist; omit it to",
				"send the current tab to a new URL. group_title sets the tab group's visible",
				"label (write it in the user's language)."
			].join(" "),
			parameters: {
				...SESSION_ARG,
				url: {
					type: "string",
					required: true,
					description: "Full URL to open (https://…)."
				},
				newTab: {
					type: "boolean",
					description: "Open in a new tab (default false)."
				},
				group_title: {
					type: "string",
					description: "Human-readable label for the tab group, set on the first navigate of a task."
				}
			},
			output: RAW_OUTPUT,
			presentCall: present("Open in browser"),
			execute: async (args) => run("navigate", {
				url: String(args.url),
				...args.newTab === true ? { newTab: true } : {},
				...typeof args.group_title === "string" && args.group_title !== "" ? { group_title: args.group_title } : {}
			}, String(args.session), baseUrl)
		}),
		findTab: defineTool({
			name: "webbridge_find_tab",
			description: [
				"Re-select a tab this task opened (or, with active=true, borrow the tab the user",
				"is currently viewing). Pass the tab's full URL from list_tabs or the earlier",
				"navigate result. Prefer this over opening a duplicate when the page may",
				"already be open in this session."
			].join(" "),
			parameters: {
				...SESSION_ARG,
				url: {
					type: "string",
					required: true,
					description: "Full URL of the tab to select."
				},
				active: {
					type: "boolean",
					description: "Borrow the tab the user is currently viewing (default false)."
				}
			},
			output: RAW_OUTPUT,
			presentCall: present("Select browser tab"),
			execute: async (args) => run("find_tab", {
				url: String(args.url),
				...args.active === true ? { active: true } : {}
			}, String(args.session), baseUrl)
		}),
		snapshot: defineTool({
			name: "webbridge_snapshot",
			description: [
				"Read the current page's accessibility tree (interactive elements with @e refs,",
				"text content, headings, links, buttons). Use this to understand what is on the",
				"page and to locate elements for click/fill. Prefer this over CSS selectors:",
				"@e refs survive CSS class hash changes."
			].join(" "),
			parameters: { ...SESSION_ARG },
			output: RAW_OUTPUT,
			presentCall: present("Snapshot page"),
			execute: async (args) => run("snapshot", {}, String(args.session), baseUrl)
		}),
		click: defineTool({
			name: "webbridge_click",
			description: [
				"Click an element on the current page. Pass the @e ref from snapshot (e.g. @e12)",
				"or a CSS selector. Fires a DOM-level synthetic click — sites that strictly",
				"check event.isTrusted (banking portals, captchas) may ignore it."
			].join(" "),
			parameters: {
				...SESSION_ARG,
				selector: {
					type: "string",
					required: true,
					description: "@e ref from snapshot or a CSS selector."
				}
			},
			output: RAW_OUTPUT,
			presentCall: present("Click element"),
			execute: async (args) => run("click", { selector: String(args.selector) }, String(args.session), baseUrl)
		}),
		fill: defineTool({
			name: "webbridge_fill",
			description: [
				"Type into an input, textarea, or contenteditable rich editor (ProseMirror,",
				"TipTap, Lexical, Slate, Quill). Clear-and-insert: existing content is",
				"replaced. To append, read the current value via evaluate first."
			].join(" "),
			parameters: {
				...SESSION_ARG,
				selector: {
					type: "string",
					required: true,
					description: "@e ref from snapshot or a CSS selector."
				},
				value: {
					type: "string",
					required: true,
					description: "Text to insert."
				}
			},
			output: RAW_OUTPUT,
			presentCall: present("Fill input"),
			execute: async (args) => run("fill", {
				selector: String(args.selector),
				value: String(args.value)
			}, String(args.session), baseUrl)
		}),
		evaluate: defineTool({
			name: "webbridge_evaluate",
			description: [
				"Run JavaScript in the current page (async/await supported). Use for reading",
				"attributes, dispatching complex event sequences, or scrolling. Wrap",
				"re-declarations in an IIFE — evaluate calls share the page's JS realm."
			].join(" "),
			parameters: {
				...SESSION_ARG,
				code: {
					type: "string",
					required: true,
					description: "JavaScript expression to evaluate (compact, no formatting whitespace)."
				}
			},
			output: RAW_OUTPUT,
			presentCall: present("Evaluate JS"),
			execute: async (args) => run("evaluate", { code: String(args.code) }, String(args.session), baseUrl)
		}),
		screenshot: defineTool({
			name: "webbridge_screenshot",
			description: [
				"Screenshot the current page (or one element via selector). Returns a file",
				"path on disk — read the file to see the image. Use for visual verification",
				"of the current browser state."
			].join(" "),
			parameters: {
				...SESSION_ARG,
				format: {
					type: "string",
					description: "png (default) or jpeg."
				},
				quality: {
					type: "integer",
					description: "JPEG quality 0-100 (default 80)."
				},
				selector: {
					type: "string",
					description: "@e ref or CSS selector to capture just that element."
				}
			},
			output: RAW_OUTPUT,
			presentCall: present("Screenshot page"),
			execute: async (args) => run("screenshot", {
				...typeof args.format === "string" ? { format: args.format } : {},
				...typeof args.quality === "number" ? { quality: args.quality } : {},
				...typeof args.selector === "string" && args.selector !== "" ? { selector: args.selector } : {}
			}, String(args.session), baseUrl)
		}),
		listTabs: defineTool({
			name: "webbridge_list_tabs",
			description: "List the tabs opened in this task session (tabId, url, title, active).",
			parameters: { ...SESSION_ARG },
			output: RAW_OUTPUT,
			presentCall: present("List session tabs"),
			execute: async (args) => run("list_tabs", {}, String(args.session), baseUrl)
		}),
		network: defineTool({
			name: "webbridge_network",
			description: [
				"Inspect network activity of the current page: start/stop capturing, list",
				"captured requests, or get request/response detail by requestId. Use for",
				"debugging API calls and verifying page behavior."
			].join(" "),
			parameters: {
				...SESSION_ARG,
				cmd: {
					type: "string",
					required: true,
					description: "start | stop | list | detail."
				},
				filter: {
					type: "string",
					description: "URL filter for start/list."
				},
				requestId: {
					type: "string",
					description: "requestId for detail."
				}
			},
			output: RAW_OUTPUT,
			presentCall: present("Inspect network"),
			execute: async (args) => run("network", {
				cmd: String(args.cmd),
				...typeof args.filter === "string" && args.filter !== "" ? { filter: args.filter } : {},
				...typeof args.requestId === "string" && args.requestId !== "" ? { requestId: args.requestId } : {}
			}, String(args.session), baseUrl)
		}),
		closeTab: defineTool({
			name: "webbridge_close_tab",
			description: "Close the current tab of this task session.",
			parameters: { ...SESSION_ARG },
			output: RAW_OUTPUT,
			presentCall: present("Close session tab"),
			execute: async (args) => run("close_tab", {}, String(args.session), baseUrl)
		}),
		closeSession: defineTool({
			name: "webbridge_close_session",
			description: [
				"Close ALL tabs of this task session (one call clears the whole tab group).",
				"CLOSING IS USER-INITIATED: call this ONLY when the user explicitly asks to",
				"close/clear the tabs (\"close those\", \"clear the tabs\"). Never close tabs",
				"automatically at the end of a task — the user decides when to dismiss them."
			].join(" "),
			parameters: { ...SESSION_ARG },
			output: RAW_OUTPUT,
			presentCall: present("Close task tab group"),
			execute: async (args) => run("close_session", {}, String(args.session), baseUrl)
		})
	};
}
//#endregion
//#region lib/types/index.js
/**
* dsh-webbridge host plugin: registers the Kimi WebBridge model tools
* (browser control through the local kimi-webbridge daemon).
*
* The daemon is installed independently (`curl -fsSL
* https://cdn.kimi.com/webbridge/install.sh | bash`) and runs at
* `http://127.0.0.1:10086`. The plugin surfaces it to the model as
* `webbridge_*` tools; every call names a session (task), and the user's
* real browser (with their logins) is the controlled surface.
*
* @module @deepseek-ai/dsh-webbridge
*/
/** Stable plugin name used by loader diagnostics. */
const name = "dsh-webbridge";
/** Services required by the plugin. */
const inject = ["tools"];
/**
* Mount the plugin.
* @param ctx - host root context.
*/
function apply(ctx) {
	const tools = webbridgeTools();
	for (const tool of Object.values(tools)) ctx.effect(() => ctx.tools.register(tool), `dsh-webbridge: register ${tool.name}`);
}
//#endregion
export { apply, inject, name };
