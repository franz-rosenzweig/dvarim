// /mcp: Dvarim as an MCP server, so Claude (or any MCP client) can read the
// lists and add, change, move and complete to-dos (docs/claude.md).
//
// Streamable HTTP, answered with plain JSON: one JSON-RPC message per POST,
// no session, nothing kept between requests. It speaks the protocol up to
// revision 2025-11-25, which starts with `initialize`; a client that asks
// for a revision it does not know gets 400, as that revision says, and a
// client that speaks both falls back to it.
//
// Every tool is one or two calls to the same router the app uses
// (engine/src/api.js), for whoever signed in: the rules stay the engine's,
// and nothing here writes a file.
export const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'];
export const SERVER_INFO = { name: 'dvarim', title: 'Dvarim', version: '1.0.0' };

const INSTRUCTIONS = [
  'Dvarim is a to-do app. To-dos live in the Inbox, in a project, in an area, or on their own.',
  '"When" is the day a to-do is planned for (it shows in Today from that day on); "deadline" is when it is due.',
  'Dates are YYYY-MM-DD in the server\'s time zone; list_projects gives today\'s date. add_task and update_task also take words like "tomorrow", "fri", "in 3 days" or "someday" for when and deadline.',
  'Look up ids with list_projects, list_tasks or search_tasks before you move or change something.',
].join(' ');

const READ = { readOnlyHint: true, openWorldHint: false };
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

const str = (description) => ({ type: 'string', description });
const bool = (description) => ({ type: 'boolean', description });
const strOrNull = (description) => ({ type: ['string', 'null'], description });
const id = str('The to-do\'s id (8 letters and digits), from list_tasks, search_tasks or get_task');
const LIST_NAMES = ['inbox', 'today', 'tomorrow', 'upcoming', 'anytime', 'someday', 'deadlines', 'repeating', 'logbook'];
const checklist = {
  type: 'array', description: 'Checklist items: plain strings, or {text, done}. Replaces the whole checklist.',
  items: { anyOf: [{ type: 'string' }, { type: 'object', properties: { text: { type: 'string' }, done: { type: 'boolean' } }, required: ['text'] }] },
};
const fields = {
  notes: str('Notes, in Markdown'),
  when: strOrNull('The day it is planned for: YYYY-MM-DD, "today", "tomorrow", "fri", "in 3 days", "someday". null clears it'),
  evening: bool('This Evening: in Today, but after the rest'),
  deadline: strOrNull('When it is due: YYYY-MM-DD or words as for when. null clears it'),
  reminder: strOrNull('A reminder time, HH:MM in 24-hour time, on its When day. null clears it'),
  repeat: strOrNull('A repeat in words, as the app writes it: "every week", "every 2 days when done", "every month on the 1st". null clears it'),
  tags: { type: 'array', items: { type: 'string' }, description: 'Tags, without the #. Replaces the whole list' },
  checklist,
};

export const TOOLS = [
  {
    name: 'list_tasks',
    title: 'List to-dos',
    description: 'The to-dos in one of Dvarim\'s lists, or in one project or area. Today includes calendar events when there are any. Upcoming is grouped by day.',
    inputSchema: {
      type: 'object',
      properties: {
        list: { type: 'string', enum: LIST_NAMES, description: 'Which list. Ignored when project_id or area_id is given' },
        project_id: str('A project\'s id: its to-dos, done ones included'),
        area_id: str('An area\'s id: the to-dos loose in it'),
        days: { type: 'integer', minimum: 1, maximum: 366, description: 'Upcoming only: how many days ahead (default 14)' },
        limit: { type: 'integer', minimum: 1, maximum: 500, description: 'Logbook only: how many (default 50)' },
      },
    },
    annotations: READ,
  },
  {
    name: 'search_tasks',
    title: 'Search',
    description: 'Search to-dos, projects, areas and tags by words in their title (case does not matter). Start with #tag to search tags.',
    inputSchema: { type: 'object', properties: { query: str('What to look for') }, required: ['query'] },
    annotations: READ,
  },
  {
    name: 'get_task',
    title: 'Get a to-do',
    description: 'One to-do with everything about it: notes, checklist, dates, where it lives.',
    inputSchema: { type: 'object', properties: { id }, required: ['id'] },
    annotations: READ,
  },
  {
    name: 'list_projects',
    title: 'Areas, projects and tags',
    description: 'Today\'s date, the counts for Inbox and Today, every area with its projects (ids, names, open counts, headings), the projects in no area, and the tags.',
    inputSchema: { type: 'object', properties: {} },
    annotations: READ,
  },
  {
    name: 'add_task',
    title: 'Add a to-do',
    description: 'Make a new to-do. With no project_id, area_id, when or someday it goes in the Inbox. Set quick to true to have the title read as the app\'s Quick Add line instead, which understands "Call the plumber tomorrow 3pm #home !fri".',
    inputSchema: {
      type: 'object',
      properties: {
        title: str('What to do'),
        quick: bool('Read the title as a Quick Add line (dates, @time, #tags, !deadline); the other fields but notes are then ignored'),
        ...fields,
        someday: bool('Put it in Someday'),
        project_id: str('A project to put it in'),
        heading_id: str('A heading in that project, as list_projects gives it'),
        area_id: str('An area to put it in, loose'),
      },
      required: ['title'],
    },
    annotations: WRITE,
  },
  {
    name: 'update_task',
    title: 'Change a to-do',
    description: 'Change a to-do\'s title, notes, dates, reminder, repeat, tags or checklist. Only the fields given change.',
    inputSchema: {
      type: 'object',
      properties: { id, title: str('A new title'), ...fields, someday: bool('In Someday, or out of it') },
      required: ['id'],
    },
    annotations: { ...WRITE, idempotentHint: true },
  },
  {
    name: 'complete_task',
    title: 'Complete a to-do',
    description: 'Tick a to-do off. A repeating to-do answers with its next one.',
    inputSchema: { type: 'object', properties: { id }, required: ['id'] },
    annotations: { ...WRITE, idempotentHint: true },
  },
  {
    name: 'reopen_task',
    title: 'Reopen a to-do',
    description: 'Undo completing (or canceling) a to-do.',
    inputSchema: { type: 'object', properties: { id }, required: ['id'] },
    annotations: { ...WRITE, idempotentHint: true },
  },
  {
    name: 'move_task',
    title: 'Move a to-do',
    description: 'Move a to-do to the Inbox, into a project (optionally under a heading), into an area, or out on its own.',
    inputSchema: {
      type: 'object',
      properties: {
        id,
        to: { type: 'string', enum: ['inbox', 'project', 'area', 'standalone'], description: 'Where to' },
        project_id: str('With to = project'),
        heading_id: str('With to = project: a heading in it'),
        area_id: str('With to = area'),
      },
      required: ['id', 'to'],
    },
    annotations: { ...WRITE, idempotentHint: true },
  },
];

/** What Claude needs of a to-do, without the bookkeeping. */
function slim(t) {
  if (!t || typeof t !== 'object') return t;
  const out = { id: t.id, title: t.title, status: t.status };
  for (const k of ['notes', 'when', 'deadline', 'reminder', 'repeat', 'completed']) if (t[k]) out[k] = t[k];
  for (const k of ['evening', 'someday', 'inbox']) if (t[k]) out[k] = true;
  if (t.tags && t.tags.length) out.tags = t.tags;
  if (t.checklist && t.checklist.length) out.checklist = t.checklist;
  if (t.projectId) out.project = { id: t.projectId, name: t.projectName };
  if (t.headingId) out.heading = { id: t.headingId, name: t.headingName };
  if (t.areaId) out.area = { id: t.areaId, name: t.areaName };
  return out;
}

function slimProject(p) {
  if (!p || typeof p !== 'object') return p;
  const out = { id: p.id, name: p.name, status: p.status, openCount: p.openCount };
  for (const k of ['when', 'deadline', 'someday', 'areaName']) if (p[k]) out[k] = p[k];
  if (p.headings && p.headings.length) out.headings = p.headings.filter((h) => !h.archived).map((h) => ({ id: h.id, name: h.name }));
  return out;
}

class ToolError extends Error {}

/**
 * @param {(method: string, path: string, body?: object) => Promise<{status: number, body: any}>} call
 *   the router, for whoever signed in
 */
export class McpTools {
  constructor(call) {
    this.call = call;
  }

  async api(method, path, body) {
    const out = await this.call(method, path, body);
    if (out.status >= 400) throw new ToolError((out.body && out.body.error) || `failed (${out.status})`);
    return out.body;
  }

  /** "tomorrow" → the date the app's own When popover would pick. */
  async date(value, { forWhen } = {}) {
    if (value === null) return { when: null };
    const v = String(value).trim();
    if (/^\d{4}-\d{2}-\d{2}$/u.test(v)) return { when: v };
    const options = await this.api('POST', '/api/parse-date', { text: v });
    const pick = Array.isArray(options) ? options[0] : null;
    if (!pick || (!pick.when && !(forWhen && pick.someday))) throw new ToolError(`could not read "${v}" as a date`);
    return pick;
  }

  /** Dates, checklist and tags into what PATCH and POST /todos take. */
  async fields(args, out = {}) {
    for (const k of ['title', 'notes', 'evening', 'reminder', 'repeat', 'tags', 'someday']) if (args[k] !== undefined) out[k] = args[k];
    if (args.checklist !== undefined) {
      out.checklist = (args.checklist || []).map((c) => (typeof c === 'string' ? { text: c, done: false } : { text: String(c.text), done: !!c.done }));
    }
    if (args.when !== undefined) {
      const d = await this.date(args.when, { forWhen: true });
      if (d.someday && !d.when) { out.someday = true; out.when = null; } else {
        out.when = d.when;
        if (d.when && args.someday === undefined) out.someday = false;
        if (d.evening && args.evening === undefined) out.evening = true;
        if (d.reminder && args.reminder === undefined) out.reminder = d.reminder;
      }
    }
    if (args.deadline !== undefined) out.deadline = (await this.date(args.deadline)).when;
    return out;
  }

  async run(name, a) {
    switch (name) {
      case 'list_tasks': {
        if (a.project_id) {
          const r = await this.api('GET', `/api/projects/${encodeURIComponent(a.project_id)}`);
          return { project: slimProject(r.project), items: r.items.map(slim) };
        }
        if (a.area_id) {
          const r = await this.api('GET', `/api/areas/${encodeURIComponent(a.area_id)}`);
          return { area: { id: r.area.id, name: r.area.name, projects: (r.area.projects || []).map(slimProject) }, items: r.items.map(slim) };
        }
        const list = a.list || 'today';
        if (!LIST_NAMES.includes(list)) throw new ToolError(`no list called ${list}`);
        if (list === 'logbook') {
          const r = await this.api('GET', `/api/lists/logbook?limit=${Math.min(500, a.limit || 50)}`);
          return { groups: r.groups.map((g) => ({ date: g.date, items: g.items.map(slim), projects: (g.projects || []).map(slimProject) })) };
        }
        if (list === 'upcoming') {
          const r = await this.api('GET', '/api/lists/upcoming');
          const state = await this.api('GET', '/api/state');
          const until = new Date(`${state.today}T00:00:00Z`);
          until.setUTCDate(until.getUTCDate() + (a.days || 14));
          const last = until.toISOString().slice(0, 10);
          return { today: state.today, days: r.days.filter((d) => d.date <= last).map((d) => ({ date: d.date, events: d.events, items: d.items.map(slim) })) };
        }
        const r = await this.api('GET', `/api/lists/${list}`);
        const out = {};
        if (r.date) out.date = r.date;
        if (r.events && r.events.length) out.events = r.events;
        out.items = (r.items || []).map(slim);
        if (r.headings) out.headings = r.headings;
        if (r.groups) out.groups = r.groups.map((g) => ({ project: g.project ? { id: g.project.id, name: g.project.name } : null, area: g.area ? { id: g.area.id, name: g.area.name } : null, items: g.items.map(slim) }));
        if (r.projects && r.projects.length) out.projects = r.projects.map(slimProject);
        return out;
      }
      case 'search_tasks': {
        const r = await this.api('GET', `/api/search?q=${encodeURIComponent(String(a.query || ''))}`);
        return {
          todos: (r.todos || []).map(slim), projects: (r.projects || []).map(slimProject),
          areas: (r.areas || []).map((x) => ({ id: x.id, name: x.name })), tags: r.tags || [],
        };
      }
      case 'get_task':
        return slim(await this.api('GET', `/api/todos/${encodeURIComponent(a.id)}`));
      case 'list_projects': {
        const s = await this.api('GET', '/api/state');
        return {
          today: s.today, counts: s.counts,
          areas: (s.areas || []).map((x) => ({ id: x.id, name: x.name, openCount: x.openCount, projects: (x.projects || []).map(slimProject) })),
          projects: (s.looseProjects || []).map(slimProject), tags: s.tags || [],
        };
      }
      case 'add_task': {
        if (!String(a.title || '').trim()) throw new ToolError('a to-do needs a title');
        if (a.quick) return slim(await this.api('POST', '/api/quick-add', { text: a.title, ...(a.notes ? { notes: a.notes } : {}) }));
        const body = await this.fields(a);
        if (a.project_id) body.projectId = a.project_id;
        if (a.heading_id) body.headingId = a.heading_id;
        if (a.area_id) body.areaId = a.area_id;
        // as the app's own Quick Add does: a to-do with a day, or for someday, is not an Inbox one
        if (!a.project_id && !a.area_id && !body.when && !body.someday) body.inbox = true;
        return slim(await this.api('POST', '/api/todos', body));
      }
      case 'update_task': {
        const body = await this.fields(a);
        if (!Object.keys(body).length) throw new ToolError('nothing to change');
        return slim(await this.api('PATCH', `/api/todos/${encodeURIComponent(a.id)}`, body));
      }
      case 'complete_task': {
        const r = await this.api('POST', `/api/todos/${encodeURIComponent(a.id)}/complete`, {});
        return { todo: slim(r.todo), next: r.next ? slim(r.next) : null };
      }
      case 'reopen_task':
        return slim(await this.api('POST', `/api/todos/${encodeURIComponent(a.id)}/reopen`, {}));
      case 'move_task': {
        const body = a.to === 'inbox' ? { inbox: true }
          : a.to === 'standalone' ? { standalone: true }
            : a.to === 'project' ? { projectId: a.project_id, ...(a.heading_id ? { headingId: a.heading_id } : {}) }
              : a.to === 'area' ? { areaId: a.area_id } : null;
        if (!body) throw new ToolError('to must be inbox, project, area or standalone');
        if (a.to === 'project' && !a.project_id) throw new ToolError('moving into a project needs project_id');
        if (a.to === 'area' && !a.area_id) throw new ToolError('moving into an area needs area_id');
        return slim(await this.api('POST', `/api/todos/${encodeURIComponent(a.id)}/move`, body));
      }
      default:
        return undefined;
    }
  }

  /** One JSON-RPC request or notification: the response, or null for none. */
  async rpc(msg) {
    const isRequest = msg && Object.prototype.hasOwnProperty.call(msg, 'id') && msg.id !== null;
    const answer = (result) => ({ jsonrpc: '2.0', id: msg.id, result });
    const error = (code, message, data) => ({ jsonrpc: '2.0', id: isRequest ? msg.id : null, error: { code, message, ...(data ? { data } : {}) } });
    if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return error(-32600, 'Invalid Request');
    if (!isRequest) return null;                      // notifications/initialized, cancelled: nothing to say
    const params = msg.params && typeof msg.params === 'object' ? msg.params : {};
    switch (msg.method) {
      case 'initialize': {
        const asked = String(params.protocolVersion || '');
        return answer({
          protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO,
          instructions: INSTRUCTIONS,
        });
      }
      case 'ping':
        return answer({});
      case 'tools/list':
        return answer({ tools: TOOLS });
      case 'tools/call': {
        const name = String(params.name || '');
        if (!TOOLS.some((t) => t.name === name)) return error(-32602, `Unknown tool: ${name}`);
        const args = params.arguments && typeof params.arguments === 'object' ? params.arguments : {};
        try {
          const result = await this.run(name, args);
          return answer({ content: [{ type: 'text', text: JSON.stringify(result, null, 1) }], structuredContent: Array.isArray(result) ? { result } : result });
        } catch (e) {
          if (e instanceof ToolError) return answer({ content: [{ type: 'text', text: e.message }], isError: true });
          throw e;
        }
      }
      case 'resources/list':
        return answer({ resources: [] });
      case 'prompts/list':
        return answer({ prompts: [] });
      default:
        return error(-32601, `Method not found: ${msg.method}`);
    }
  }
}
