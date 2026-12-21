// Loaded with --import into a bot started by test/bot.test.mjs: plays Discord (gateway and REST) so the whole bot
// runs with no network. Every REST call is reported to the test over IPC; the test sends gateway events back.
export const G = '100000000000000001';
export const CH = { general: '200000000000000001', log: '200000000000000002', joins: '200000000000000003' };
export const USERS = { bot: '300000000000000001', anna: '300000000000000002', bert: '300000000000000003' };
export const APP = '400000000000000001';
const ADMIN_ROLE = '500000000000000001';

if (process.send) {
  let seq = 1;
  let nextId = 900000000000000001n;
  let sock = null;
  const emit = (p) => sock && sock.onmessage && sock.onmessage({ data: JSON.stringify(p) });
  const dispatch = (t, d) => emit({ op: 0, t, d, s: seq++ });

  const guild = {
    id: G, name: 'Test Server', owner_id: '1', member_count: 3,
    roles: [{ id: G, name: '@everyone', permissions: '0', position: 0 }, { id: ADMIN_ROLE, name: 'Bots', permissions: '8', position: 1 }],
    channels: [
      { id: CH.general, type: 0, name: 'general', permission_overwrites: [] },
      { id: CH.log, type: 0, name: 'alerts', permission_overwrites: [] },
      { id: CH.joins, type: 0, name: 'system-messages', permission_overwrites: [] },
    ],
  };
  const members = [
    { user: { id: USERS.bot, username: 'cibot', bot: true }, roles: [ADMIN_ROLE] },
    { user: { id: USERS.anna, username: 'anna' }, roles: [] },
    { user: { id: USERS.bert, username: 'bert' }, roles: [] },
  ];

  globalThis.WebSocket = class {
    constructor() {
      this.readyState = 1;
      sock = this;
      setTimeout(() => emit({ op: 10, d: { heartbeat_interval: 45000 } }), 5);
    }
    send(raw) {
      const p = JSON.parse(raw);
      if (p.op === 1) emit({ op: 11 });
      if (p.op === 2) {
        dispatch('READY', { user: { id: USERS.bot, username: 'cibot' }, session_id: 's', resume_gateway_url: 'wss://x', application: { id: APP }, guilds: [{ id: G }] });
        dispatch('GUILD_CREATE', guild);
      }
      if (p.op === 8) dispatch('GUILD_MEMBERS_CHUNK', { guild_id: G, members, chunk_index: 0, chunk_count: 1 });
    }
    close() { this.readyState = 3; }
  };

  const realFetch = globalThis.fetch;
  const API = 'https://discord.com/api/v10';
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (!u.startsWith(API)) {
      if (/^http:\/\/127\.0\.0\.1:/.test(u)) return realFetch(url, init);
      throw new Error(`no network in tests: ${u}`);
    }
    const path = u.slice(API.length);
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : null;
    process.send({ rest: { method, path, body } });
    let out = null;
    if (method === 'GET' && /^\/applications\/\d+\/guilds\/\d+\/commands$/.test(path)) out = [{ id: '6001', name: 'relay' }, { id: '6002', name: 'ci' }];
    else if (method === 'POST' && /^\/channels\/\d+\/messages$/.test(path)) out = { id: String(nextId++), ...body };
    else if (method === 'POST' && /^\/guilds\/\d+\/members-search$/.test(path)) out = { members: [] };
    return out == null ? new Response(null, { status: 204 }) : new Response(JSON.stringify(out), { status: 200, headers: { 'content-type': 'application/json' } });
  };

  process.on('message', (m) => {
    if (m && m.dispatch) dispatch(m.dispatch.t, m.dispatch.d);
    if (m && m.reconnect) dispatch('GUILD_CREATE', guild); // what Discord sends again after a new session
  });
  process.channel.unref();
}
