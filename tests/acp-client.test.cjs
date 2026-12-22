'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { AcpClient, PERMISSION_POLICIES } = require('../packages/agent/electron/shared/acp');

const FAKE_SERVER = String.raw`
const scenario = process.argv[1] || 'normal';
let input = '';
let sessionCounter = 0;
let promptCounter = 0;
let permissionCounter = 0;
let currentMode = 'default';
const prompts = new Map();
const permissions = new Map();
const sessions = new Map();
const send = value => process.stdout.write(JSON.stringify(value) + '\n');
const respond = (id, result) => send({jsonrpc:'2.0',id,result});
const fail = (id, code, message) => send({jsonrpc:'2.0',id,error:{code,message}});
const update = (sessionId, value) => send({jsonrpc:'2.0',method:'session/update',params:{sessionId,update:value}});
const configOptions = () => [
  {id:'model',category:'model',type:'select',currentValue:'model-a',options:[{value:'model-a',name:'Model A'},{value:'model-b',name:'Model B'}]},
  {id:'thought_level',category:'thought_level',type:'select',currentValue:'low',options:[{value:'low',name:'Low'},{value:'high',name:'High'}]},
  {id:'mode',category:'mode',type:'select',currentValue:currentMode,options:[{value:'default',name:'Default'},{value:'plan',name:'Plan'}]},
];
function sessionResult(sessionId) {
  return {
    sessionId,
    models:{availableModels:[{modelId:'model-a',name:'Model A'},{modelId:'model-b',name:'Model B'}],currentModelId:'model-a'},
    modes:{currentModeId:'default',availableModes:[{id:'default',name:'Default'},{id:'plan',name:'Plan'}]},
    configOptions:configOptions(),
  };
}
function finishCancelled(sessionId) {
  const pending = prompts.get(sessionId);
  if (!pending) return;
  prompts.delete(sessionId);
  const result = {stopReason:'cancelled'};
  if (pending.kind === 'cancel-partial') {
    result.usage = {inputTokens:10,outputTokens:4,cachedReadTokens:2,cachedWriteTokens:0,thoughtTokens:1,totalTokens:16};
  }
  respond(pending.id, result);
}
function onPermissionResponse(message) {
  const pending = permissions.get(String(message.id));
  if (!pending) return;
  permissions.delete(String(message.id));
  const outcome = message.result && message.result.outcome;
  send({jsonrpc:'2.0',method:'test/permissionResponse',params:{outcome}});
  if (pending.cancelRequested || !outcome || outcome.outcome === 'cancelled') {
    finishCancelled(pending.sessionId);
    return;
  }
  const allowed = outcome.optionId === 'allow';
  update(pending.sessionId, {
    sessionUpdate:'tool_call_update',toolCallId:pending.toolCallId,kind:'edit',title:'Write note.txt',
    status:allowed ? 'completed' : 'failed',rawOutput:allowed ? {} : 'permission denied',
    content:allowed ? [{type:'diff',path:'/workspace/note.txt',newText:'hello\n'}] : [{type:'content',content:{type:'text',text:'permission denied'}}],
  });
  update(pending.sessionId,{sessionUpdate:'agent_message_chunk',messageId:'step-tool',content:{type:'text',text:allowed ? 'allowed' : 'denied'}});
  const prompt = prompts.get(pending.sessionId);
  prompts.delete(pending.sessionId);
  respond(prompt.id,{stopReason:'end_turn'});
}
function onRequest(message) {
  const {id,method,params} = message;
  if (method === 'initialize') {
    respond(id,{protocolVersion:1,agentInfo:{name:'Fake ACP',version:'1'},agentCapabilities:{loadSession:true,promptCapabilities:{image:true},sessionCapabilities:{list:{},load:{}}},authMethods:[{id:'test-auth',name:'Test auth'}]});
    return;
  }
  if (method === 'authenticate') { respond(id,{}); return; }
  if (method === 'session/new') {
    if (scenario === 'unauth') { fail(id,-32000,'Authentication required'); return; }
    const sessionId = 'session-' + (++sessionCounter);
    sessions.set(sessionId,{sessionId,cwd:params.cwd,title:'Test session',updatedAt:'2026-12-15T00:00:00Z'});
    respond(id,sessionResult(sessionId));
    return;
  }
  if (method === 'session/list') {
    respond(id,{sessions:[...sessions.values()]});
    return;
  }
  if (method === 'session/load') {
    if (!sessions.has(params.sessionId)) { fail(id,-32002,'Session not found: ' + params.sessionId); return; }
    update(params.sessionId,{sessionUpdate:'user_message_chunk',content:{type:'text',text:'remember 8731'}});
    update(params.sessionId,{sessionUpdate:'agent_thought_chunk',messageId:'step-old',content:{type:'text',text:'old thought'}});
    update(params.sessionId,{sessionUpdate:'agent_message_chunk',messageId:'step-old',content:{type:'text',text:'remembered 8731'}});
    respond(id,sessionResult(params.sessionId));
    return;
  }
  if (method === 'session/prompt') {
    const text = params.prompt.filter(block => block.type === 'text').map(block => block.text).join('\n');
    if (text.includes('tool')) {
      const toolCallId = 'call-' + (++permissionCounter);
      prompts.set(params.sessionId,{id,kind:'permission'});
      update(params.sessionId,{sessionUpdate:'tool_call',toolCallId,name:'write_file',kind:'edit',title:'Write note.txt',status:'in_progress',locations:[{path:'/workspace/note.txt'}],rawInput:{Path:'/workspace/note.txt'}});
      update(params.sessionId,{sessionUpdate:'tool_call_update',toolCallId,name:'write_file',kind:'edit',title:'Write note.txt',status:'pending'});
      const requestId = 'permission-' + permissionCounter;
      permissions.set(requestId,{sessionId:params.sessionId,promptId:id,toolCallId,cancelRequested:false});
      send({jsonrpc:'2.0',id:requestId,method:'session/request_permission',params:{
        sessionId:params.sessionId,
        toolCall:{sessionUpdate:'tool_call',toolCallId,name:'write_file',kind:'edit',title:'Write note.txt',status:'pending'},
        options:[{optionId:'allow',name:'Allow',kind:'allow_once'},{optionId:'deny',name:'Deny',kind:'reject_once'}],
      }});
      return;
    }
    if (text.includes('cancel-empty') || text.includes('cancel-partial')) {
      const kind = text.includes('cancel-empty') ? 'cancel-empty' : 'cancel-partial';
      prompts.set(params.sessionId,{id,kind});
      if (kind === 'cancel-partial') {
        update(params.sessionId,{sessionUpdate:'agent_message_chunk',messageId:'step-partial',content:{type:'text',text:'partial answer'}});
      }
      return;
    }
    const turn = ++promptCounter;
    update(params.sessionId,{sessionUpdate:'available_commands_update',availableCommands:[{name:'goal',description:'Run a goal'}]});
    if (turn === 1) {
      update(params.sessionId,{sessionUpdate:'agent_message_chunk',messageId:'step-' + turn,content:{type:'text',text:'remembered '}});
    }
    update(params.sessionId,{sessionUpdate:'agent_message_chunk',messageId:'step-' + turn,content:{type:'text',text:'8731'}});
    update(params.sessionId,{sessionUpdate:'usage_update',used:16,size:1048576,_meta:{test:{turnUsage:{totalTokens:16}}}});
    respond(id,{stopReason:'end_turn',usage:{inputTokens:10,outputTokens:4,cachedReadTokens:2,cachedWriteTokens:0,thoughtTokens:1,totalTokens:16}});
    return;
  }
  if (method === 'session/cancel') {
    const pendingPermission = [...permissions.values()].find(item => item.sessionId === params.sessionId);
    if (pendingPermission) {
      pendingPermission.cancelRequested = true;
      return;
    }
    finishCancelled(params.sessionId);
    return;
  }
  if (method === 'session/set_mode') {
    if (!['default','plan'].includes(params.modeId)) { fail(id,-32602,'Invalid mode'); return; }
    currentMode = params.modeId;
    respond(id,{});
    // 模拟真实 AGY：set_mode 响应先到，current_mode_update/config_option_update 稍后才到。
    if (scenario === 'delayed-mode') return;
    update(params.sessionId,{sessionUpdate:'current_mode_update',currentModeId:params.modeId});
    const options = configOptions();
    options[2].currentValue = params.modeId;
    update(params.sessionId,{sessionUpdate:'config_option_update',configOptions:options});
    return;
  }
  if (method === 'session/set_model') {
    respond(id,{});
    const options = configOptions();
    options[0].currentValue = params.modelId;
    update(params.sessionId,{sessionUpdate:'config_option_update',configOptions:options});
    return;
  }
  if (method === 'session/set_config_option') {
    const options = configOptions();
    const option = options.find(item => item.id === params.configId);
    if (option) option.currentValue = params.value;
    respond(id,{configOptions:options});
    update(params.sessionId,{sessionUpdate:'config_option_update',configOptions:options});
    return;
  }
  fail(id,-32601,'Method not found');
}
process.stdin.on('data', chunk => {
  input += chunk;
  let index;
  while ((index = input.indexOf('\n')) >= 0) {
    const line = input.slice(0,index);
    input = input.slice(index + 1);
    if (!line) continue;
    const message = JSON.parse(line);
    if (message.method) onRequest(message);
    else onPermissionResponse(message);
  }
});
process.stdin.on('end', () => process.exit(0));
`;

function createClient(options = {}) {
  const { scenario = 'normal', ...rest } = options;
  return new AcpClient({
    command: process.execPath,
    args: ['-e', FAKE_SERVER, scenario],
    env: {},
    startupTimeoutMs: 5_000,
    requestTimeoutMs: 5_000,
    shutdownGraceMs: 100,
    killWaitMs: 200,
    ...rest,
  });
}

async function newReadyClient(options = {}) {
  const client = createClient(options);
  try {
    await client.initialize({ clientInfo: { name: 'contract-test', version: '1' } });
    const session = await client.newSession({ cwd: '/workspace' });
    return { client, session };
  } catch (error) {
    await client.close().catch(() => {});
    throw error;
  }
}

async function waitFor(check, timeoutMs = 1_000) {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for fake ACP activity');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

test('initialize, authenticate and session/new expose capabilities, models, modes and config options', async t => {
  const client = createClient();
  t.after(() => client.close());
  const initialized = await client.initialize();
  assert.equal(initialized.protocolVersion, 1);
  assert.equal(client.agentCapabilities.promptCapabilities.image, true);
  assert.equal(client.authMethods[0].id, 'test-auth');
  assert.deepEqual(await client.authenticate('test-auth'), {});
  const session = await client.newSession({ cwd: '/workspace' });
  assert.equal(session.models.availableModels.length, 2);
  assert.equal(session.modes.availableModes.length, 2);
  assert.deepEqual(session.configOptions.map(option => option.id), ['model', 'thought_level', 'mode']);
  assert.equal(client.getSessionState(session.sessionId).sessionId, session.sessionId);
});

test('multiple prompts preserve live chunk ordering and per-turn usage', async t => {
  const { client, session } = await newReadyClient();
  t.after(() => client.close());
  const events = [];
  client.onSessionUpdate(session.sessionId, event => events.push(event));
  for (const prompt of ['first', 'second']) {
    const result = await client.prompt({ sessionId: session.sessionId, prompt: [{ type: 'text', text: prompt }] });
    assert.equal(result.stopReason, 'end_turn');
    assert.equal(result.usage.totalTokens, 16);
  }
  const text = events.filter(event => event.update.sessionUpdate === 'agent_message_chunk')
    .map(event => event.update.content.text).join('|');
  assert.equal(text, 'remembered |8731|8731');
  assert.ok(events.every(event => event.phase === 'live' && event.replay === false));
  assert.equal(events.at(-1).update.sessionUpdate, 'usage_update');
});

test('tool_call → permission allow → tool_call_update completed follows the measured card model', async t => {
  const { client, session } = await newReadyClient({ permissionPolicy: PERMISSION_POLICIES.ALLOW });
  t.after(() => client.close());
  const events = [];
  client.onSessionUpdate(session.sessionId, event => events.push(event));
  const result = await client.prompt({ sessionId: session.sessionId, prompt: [{ type: 'text', text: 'run tool' }] });
  assert.equal(result.stopReason, 'end_turn');
  const cards = events.filter(event => ['tool_call', 'tool_call_update'].includes(event.update.sessionUpdate));
  assert.deepEqual(cards.map(event => event.update.status), ['in_progress', 'pending', 'completed']);
  assert.equal(cards[0].update.toolCallId, cards.at(-1).update.toolCallId);
  assert.equal(cards.at(-1).update.content[0].type, 'diff');
});

test('permission deny produces a failed tool card while the turn still ends normally', async t => {
  const { client, session } = await newReadyClient({ permissionPolicy: PERMISSION_POLICIES.DENY });
  t.after(() => client.close());
  const events = [];
  client.onSessionUpdate(session.sessionId, event => events.push(event));
  const result = await client.prompt({ sessionId: session.sessionId, prompt: [{ type: 'text', text: 'run tool' }] });
  assert.equal(result.stopReason, 'end_turn');
  const finalCard = events.filter(event => event.update.sessionUpdate === 'tool_call_update').at(-1);
  assert.equal(finalCard.update.status, 'failed');
});

test('pending permission does not block set_mode; cancel responds cancelled before ending prompt', async t => {
  const permissionRequests = [];
  const { client, session } = await newReadyClient({
    permissionPolicy: PERMISSION_POLICIES.CALLBACK,
    onPermissionRequest(request) { permissionRequests.push(request); },
  });
  t.after(() => client.close());
  const permissionResponses = [];
  client.connection.onNotification('test/permissionResponse', params => permissionResponses.push(params));
  const prompting = client.prompt({ sessionId: session.sessionId, prompt: [{ type: 'text', text: 'run tool' }] });
  await waitFor(() => permissionRequests.length === 1);
  assert.deepEqual(await client.setMode({ sessionId: session.sessionId, modeId: 'plan' }), {});
  await client.cancelSession(session.sessionId);
  const result = await prompting;
  assert.equal(result.stopReason, 'cancelled');
  assert.equal(permissionRequests[0].settled, true);
  assert.deepEqual(permissionResponses[0].outcome, { outcome: 'cancelled' });
  assert.equal(client.permission.getPendingRequests(session.sessionId).length, 0);
});

test('session/cancel covers generation before output and after partial output', async t => {
  const { client, session } = await newReadyClient();
  t.after(() => client.close());
  const emptyPrompt = client.prompt({ sessionId: session.sessionId, prompt: [{ type: 'text', text: 'cancel-empty' }] });
  await waitFor(() => client.connection.pending.size === 1);
  await client.cancelSession(session.sessionId);
  assert.deepEqual(await emptyPrompt, { stopReason: 'cancelled' });

  const events = [];
  client.onSessionUpdate(session.sessionId, event => events.push(event));
  const partialPrompt = client.prompt({ sessionId: session.sessionId, prompt: [{ type: 'text', text: 'cancel-partial' }] });
  await waitFor(() => events.some(event => event.update.content?.text === 'partial answer'));
  await client.cancelSession(session.sessionId);
  const partial = await partialPrompt;
  assert.equal(partial.stopReason, 'cancelled');
  assert.equal(partial.usage.totalTokens, 16);
});

test('session/load marks replay notifications; subsequent prompt events are live; list stays unfiltered', async t => {
  const { client, session } = await newReadyClient();
  t.after(() => client.close());
  const events = [];
  client.onSessionUpdate(session.sessionId, event => events.push(event));
  const loaded = await client.loadSession({ sessionId: session.sessionId, cwd: '/workspace' });
  assert.equal(loaded.sessionId, session.sessionId);
  assert.deepEqual(events.map(event => [event.update.sessionUpdate, event.phase]), [
    ['user_message_chunk', 'replay'],
    ['agent_thought_chunk', 'replay'],
    ['agent_message_chunk', 'replay'],
  ]);
  await client.prompt({ sessionId: session.sessionId, prompt: [{ type: 'text', text: 'next' }] });
  assert.ok(events.slice(3).every(event => event.phase === 'live'));
  const all = await client.listSessions();
  const withCwd = await client.listSessions({ cwd: '/another-workspace' });
  assert.deepEqual(withCwd, all);
  assert.equal(all.sessions[0].cwd, '/workspace');
});

test('set_mode, set_model and set_config_option return measured shapes and sync session state', async t => {
  const { client, session } = await newReadyClient();
  t.after(() => client.close());
  assert.deepEqual(await client.setMode({ sessionId: session.sessionId, modeId: 'plan' }), {});
  const afterMode = client.getSessionState(session.sessionId);
  assert.equal(afterMode.modes.currentModeId, 'plan', 'set_mode response synchronizes mode before notifications arrive');
  assert.equal(afterMode.configOptions.find(option => option.id === 'mode').currentValue, 'plan');
  assert.deepEqual(await client.setModel({ sessionId: session.sessionId, modelId: 'model-b' }), {});
  const configured = await client.setConfigOption({ sessionId: session.sessionId, configId: 'thought_level', value: 'high' });
  assert.equal(configured.configOptions.length, 3);
  assert.equal(configured.configOptions.find(option => option.id === 'thought_level').currentValue, 'high');
  await waitFor(() => client.getSessionState(session.sessionId).configOptions[1].currentValue === 'high');
  assert.equal(client.getSessionState(session.sessionId).modes.currentModeId, 'plan', 'model/thought config updates keep the current mode');
  await assert.rejects(
    client.setMode({ sessionId: session.sessionId, modeId: 'unsupported' }),
    error => error.code === -32602 && error.method === 'session/set_mode',
  );
  assert.equal(client.getSessionState(session.sessionId).modes.currentModeId, 'plan', 'a failed set_mode does not corrupt local state');
});

test('set_mode response exposes the selected mode before current_mode_update/config_option_update arrive', async t => {
  const { client, session } = await newReadyClient({ scenario: 'delayed-mode' });
  t.after(() => client.close());
  assert.deepEqual(await client.setMode({ sessionId: session.sessionId, modeId: 'plan' }), {});
  const state = client.getSessionState(session.sessionId);
  assert.equal(state.modes.currentModeId, 'plan');
  assert.equal(state.configOptions.find(option => option.id === 'mode').currentValue, 'plan');
});

test('authentication and missing-session errors preserve JSON-RPC code, method and message', async t => {
  const unauthClient = createClient({ scenario: 'unauth' });
  t.after(() => unauthClient.close());
  await unauthClient.initialize();
  await assert.rejects(unauthClient.newSession({ cwd: '/workspace' }), error => {
    assert.equal(error.code, -32000);
    assert.equal(error.method, 'session/new');
    assert.equal(error.message, 'Authentication required');
    return true;
  });

  const { client } = await newReadyClient();
  t.after(() => client.close());
  await assert.rejects(client.loadSession({ sessionId: 'missing', cwd: '/workspace' }), error => {
    assert.equal(error.code, -32002);
    assert.match(error.message, /Session not found/);
    return true;
  });
});
