import assert from 'node:assert/strict';
import test from 'node:test';
import { desktop, createLanServer, browser } from './helpers/lan-webui-fixture.mjs';

test('LAN grants are issued on Desktop; CSRF and session scope apply to one-use tool responses', async t => {
  const f = desktop();
  const pending = [{id:'tool-1', sessionId:'s-a1', turnId:'t', summary:'Read a file', kind:'tool', allowedDecisions:['allow-session','allow-once','deny']}];
  const host = f.workspaceDeps.getBridge().agentHost;
  host.pendingApprovals = () => pending;
  host.respondApproval = async (p, {approvalId,decision}) => {
    assert.ok(p.subject.startsWith('lan:')); assert.equal(p.pairedDevice,false); assert.ok(p.roles.includes('approver'));
    assert.equal(approvalId,'tool-1'); assert.equal(decision,'allow-once'); pending.pop(); return {status:'resolved'};
  };
  const server=createLanServer({handler:f.workspace,assets:new Map()});
  await server.start('127.0.0.1',0); t.after(async()=>{await server.stop();f.workspace.dispose()});
  const ordinary=browser(server.origin()), phone=browser(server.origin());
  const path='/v1/sessions/s-a1';
  assert.equal((await ordinary.request('GET',path+'/approvals')).status,401);
  await ordinary.request('POST','/pair',{code:server.issueCode().value, mobileControl:true}); await ordinary.signIn();
  assert.equal((await ordinary.request('GET','/v1/directories')).status,403);
  assert.equal((await ordinary.request('GET',path+'/approvals')).status,403);
  const code=server.issueCode(true).value; await phone.request('POST','/pair',{code}); await phone.signIn();
  const nativePair=await fetch(server.origin()+'/pair',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code:server.issueCode('modes').value})});
  const setCookie=nativePair.headers.getSetCookie()[0];
  for(const flag of ['HttpOnly','SameSite=Strict','Secure'])assert.ok(setCookie.split('; ').includes(flag));
  const cookie=setCookie.split(';')[0];
  const me=await (await fetch(server.origin()+'/v1/me',{headers:{cookie}})).json();
  assert.equal(me.allowAuto, true);
  for (const device of [ordinary, phone]) {
    assert.equal((await device.request('GET', '/v1/me')).body.allowAuto, false);
    for (const permissionMode of ['auto', 'accept-edits', 'inherit', null]) {
      assert.equal((await device.request('POST','/v1/sessions',{projectId:null, permissionMode, modeControl:true})).status,403);
    }
  }
  assert.equal(f.calls.some(([channel]) => channel === 'create'), false);
  const nativeHeaders={cookie,'X-CSRF-Token':me.csrf,'Content-Type':'application/json'};
  for (const [input, expected] of [[{}, 'ask'], [{permissionMode:'read-only'}, 'read-only'], [{permissionMode:'ask'}, 'ask']]) {
    const response = await fetch(server.origin()+'/v1/sessions',{method:'POST',headers:nativeHeaders,body:JSON.stringify({projectId:null,...input})});
    assert.equal(response.status,200);
    assert.equal(f.calls.filter(([channel]) => channel === 'create').at(-1)[1][0].lanPermissionMode,expected);
  }
  assert.equal(f.calls.some(([channel]) => channel === 'configure'), false);
  assert.equal((await fetch(server.origin()+path+'/permissions',{method:'POST',headers:nativeHeaders,body:JSON.stringify({mode:'auto'})})).status,200);
  assert.equal((await fetch(server.origin()+'/v1/sessions/s-tmp/turns',{method:'POST',headers:nativeHeaders,body:JSON.stringify({text:'hello'})})).status,200);
  assert.equal(f.turns.at(-1).principal.approverOverride,true);assert.equal(f.turns.at(-1).principal.pairedDevice,false);
  server.revoke(me.access.deviceId);
  assert.equal((await fetch(server.origin()+path+'/permissions',{headers:nativeHeaders})).status,401);
  assert.equal((await ordinary.request('POST','/pair',{code})).status,403);
  assert.equal((await phone.request('GET',path+'/usage')).body.totalTokens,42);
  assert.equal((await phone.request('GET','/v1/sessions/s-ssh/usage')).status,404);
  const dirs=await phone.request('GET','/v1/directories'); assert.equal(dirs.status,200); assert.ok(dirs.body.items[0].id);
  assert.equal((await phone.request('POST','/v1/projects/open',{project:'forged'})).status,400);
  assert.deepEqual((await phone.request('GET',path+'/permissions')).body,{mode:'inherit',allowedModes:['ask']});
  assert.equal((await phone.request('POST',path+'/permissions',{mode:'auto'})).status,403);
  assert.equal((await phone.request('POST',path+'/permissions',{mode:'ask'})).status,200);
  assert.deepEqual((await phone.request('GET',path+'/approvals')).body.items[0].allowedDecisions,['allow-once','deny']);
  const body={approvalId:'tool-1',decision:'allow-once'};
  assert.equal((await phone.request('POST',path+'/approvals',body,{'X-CSRF-Token':''})).status,403);
  assert.equal((await phone.request('POST','/v1/sessions/s-b1/approvals',body)).status,404);
  assert.equal((await phone.request('POST',path+'/approvals',{...body,decision:'allow-session'})).status,400);
  assert.equal((await phone.request('POST',path+'/approvals',body)).status,200);
  assert.equal((await phone.request('POST',path+'/approvals',body)).status,404);
});

test('only a trusted listener can issue an elevated code', async t => {
  const f = desktop();
  t.after(() => f.workspace.dispose());
  for (const [address, publicOrigin, allowed] of [
    ['127.0.0.1', 'https://192.168.1.42:4040', true],
    ['127.0.0.1', 'http://192.168.1.42:4040', false],
    ['127.0.0.2', 'https://192.168.1.42:4040', false],
  ]) {
    const server = createLanServer({handler:f.workspace,assets:new Map(),publicOrigin});
    await server.start(address,0);
    try {
      if (allowed) assert.ok(server.issueCode('modes').value);
      else assert.throws(() => server.issueCode('modes'), {code:'FORBIDDEN'});
    } finally { await server.stop(); }
  }
});

test('account binding routes all seven mobile commands through the session workspace', {timeout:10000}, async t => {
  const { createDesktopLink } = await import('../electron/main/mixai/desktop-link.ts');
  const f=desktop(), secret='a'.repeat(64), pending=[{id:'open-1',sessionId:'s-a1',turnId:'t',kind:'tool',summary:'Read',allowedDecisions:['deny']}];
  const agent=f.workspaceDeps.getBridge().agentHost;
  agent.pendingApprovals=()=>pending;
  agent.respondApproval=async (principal,input)=>{assert.equal(principal.subject,'desktop-link:bound');assert.equal(input.approvalId,pending.pop().id);return {status:'resolved'}};
  const session={user:{id:1,email:'test'},access:'access',sid:'sid',cookie:'cookie',expiresAt:Date.now()+60000};
  const values=new Map([['mixai:imixai.xyz:session:v1',JSON.stringify(session)]]);
  const host={call:async (method,p)=>method==='secrets.getForRuntime'?{value:values.get(p.secretRef)}:method==='secrets.set'?values.set(p.secretRef,p.value):method==='secrets.delete'?values.delete(p.secretRef):f.workspaceDeps.getHost().call(method,p)};
  const ops=['models','set_model','permissions','set_permission','approvals','decide','usage'];
  const replies=new Map(); let finish; const done=new Promise(resolve=>{finish=resolve});
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    if(new URL(url).pathname==='/api/user/desktops')return Response.json({success:true,data:{id:'bound',secret}});
    assert.equal(new URL(url).pathname,'/api/desktop/exchange');
    const body=JSON.parse(options.body); if(body.id)replies.set(body.id,body);
    const op=ops.shift(); if(!op){finish();return new Response(null,{status:401})}
    let input={};
    if(op==='set_model')input={providerId:'local-ai',modelId:'steady-chat',revision:replies.get('models').result.revision};
    if(op==='set_permission')input={mode:'auto'};
    if(op==='decide')input={approvalId:'open-1',decision:'deny'};
    return Response.json({success:true,data:{id:op,command:{op,session:'s-a1',input}}});
  });
  const link=createDesktopLink(()=>host,f.workspace,()=>{});t.after(()=>{link.dispose();f.workspace.dispose()});
  await link.set(true,'modes'); await done;
  for(const reply of replies.values())assert.equal(reply.error,undefined,reply.id);
  assert.deepEqual(replies.get('permissions').result.allowedModes,['inherit','ask','accept-edits','auto','read-only']);
  assert.ok(f.calls.some(([channel,args])=>channel==='configure' && args[1].permissionMode==='auto'));
  assert.equal(replies.size,7);assert.equal(replies.get('approvals').result.items[0].id,'open-1');assert.equal(replies.get('usage').result.totalTokens,42);
});

test("child sessions stay under their parent and use the assigned assistant and mobile grant", async t => {
  const { TRUSTED_CHAT_AGENT } = await import("@pi-desktop/agent-host");
  const { createLanWorkspace } = await import("../electron/main/lan-webui/workspace.ts");
  const f = desktop();
  f.sessions.push({ id: "child", projectPath: "/work/a", mode: "agent", title: "Check UI", updatedAt: "2026-11-01" });
  const workspace = createLanWorkspace({
    ...f.workspaceDeps, availableAgents: () => ["claude"],
    assistantLink: id => id === "child" ? { parentId: "s-a1", agent: "claude", status: "completed" } : undefined,
    organization: { read: () => structuredClone(f.meta) }, notifyDesktop() {},
  });
  t.after(() => { workspace.dispose(); f.workspace.dispose(); });
  const call = (path, body, modeControl = true) => workspace.handle({
    method: body ? "POST" : "GET", path: "/v1/sessions" + path, mobileControl: true, modeControl,
    deviceId: "phone", query: new URLSearchParams(), body: body ?? {},
  }, null);
  assert.equal((await call("")).items.some(item => item.id === "child"), false);
  assert.equal((await call("/s-a1")).children[0].id, "child");
  assert.equal((await call("/child")).parentId, "s-a1");
  assert.equal((await call("/child", undefined, false)).session.readOnly, true);
  await assert.rejects(call("/child/turns", { text: "change" }, false), e => e.status === 403);
  await call("/child/turns", { text: "change" });
  assert.equal(f.turns[0].params[TRUSTED_CHAT_AGENT], "claude");
  assert.equal(f.turns[0].params.sessionId, "child");
  f.workspaceDeps.getBridge().agentHost.pendingApprovals = id => [{ id:"external:child", sessionId:id, kind:"tool" }];
  assert.equal((await call("/s-a1")).children[0].status, "waiting");
});

test("mobile agent selection requires mode control, rejects stale changes and never reroutes another device", async t => {
  const { TRUSTED_CHAT_AGENT } = await import("@pi-desktop/agent-host");
  const { createLanWorkspace } = await import("../electron/main/lan-webui/workspace.ts");
  const f = desktop();
  const workspace = createLanWorkspace({
    ...f.workspaceDeps, availableAgents: () => ["codex", "claude"],
    organization: { read: () => structuredClone(f.meta) }, notifyDesktop() {},
  });
  t.after(() => { workspace.dispose(); f.workspace.dispose(); });
  const call = (sub, body, extra = {}) => workspace.handle({
    method: body ? "POST" : "GET", path: "/v1/sessions/s-a1/" + sub,
    deviceId: "one", mobileControl: true, modeControl: true, query: new URLSearchParams(), body: body ?? {}, ...extra,
  }, null);
  const ordinary = await call("models", null, { modeControl: false });
  assert.ok(!ordinary.items.some(item => item.modelId === "claude"));
  const models = await call("models");
  assert.deepEqual(models.items.filter(item => item.providerLabel === "Agent").map(item => item.label), ["Codex", "Claude Code"]);
  const { providerId, modelId } = models.items.find(item => item.modelId === "claude");
  const choice = { providerId, modelId, revision: models.revision };
  await assert.rejects(call("model", choice, { modeControl: false }), error => error.status === 403);
  await assert.rejects(call("model", choice, { requireActive() { throw Error("revoked"); } }), /revoked/);
  await call("model", choice);
  await assert.rejects(call("model", choice), error => error.status === 409);
  assert.equal((await call("models")).selected.modelId, "claude");
  assert.notEqual((await call("models", null, { deviceId: "two" })).selected?.modelId, "claude");
  await assert.rejects(call("turns", { text: "test", images: ["invalid"] }), error => error.status === 400);
  await call("turns", { text: "ask", queue: true });
  assert.equal(f.turns[0].params[TRUSTED_CHAT_AGENT], "claude");
  assert.equal(f.turns[0].params.admission, "reject_if_busy");
  assert.equal(f.turns[0].params.input.text, "ask");
  f.activeTurns.clear();
  await call("model", { providerId, modelId: "pi", revision: (await call("models")).revision });
  await call("turns", { text: "/codex ordinary" });
  assert.equal(f.turns[1].params[TRUSTED_CHAT_AGENT], undefined);
  const agent = f.workspaceDeps.getBridge().agentHost;
  const item = { id: "external:mock", kind: "tool", turnId: "t", sessionId: "s-a1",
    summary: "test command", allowedDecisions: ["allow-once", "deny"] };
  agent.pendingApprovals = () => [item];
  const answer = { approvalId: item.id, decision: "allow-once" };
  assert.deepEqual((await call("approvals", null, { modeControl: false })).items, []);
  await assert.rejects(call("approvals", answer, { modeControl: false }), e => e.status === 404);
  assert.equal((await call("approvals")).items[0].summary, item.summary);
  await assert.rejects(call("approvals", answer, { requireActive() { throw Error("revoked"); } }), /revoked/);
  agent.respondApproval = async (_principal, value) => {
    assert.equal(value.approvalId, item.id);
    assert.equal(value.decision, "allow-once");
    agent.pendingApprovals = () => [];
    return { status: "resolved" };
  };
  assert.deepEqual(await call("approvals", answer), { ok: true });
  await assert.rejects(call("approvals", answer), e => e.status === 404);
});

test("linked account reviews a plan and answers questions only in the active session", async t => {
  const f = desktop();
  t.after(() => f.workspace.dispose());
  const agent = f.workspaceDeps.getBridge().agentHost;
  const sessionId = "s-plan";
  const item = { id: "p1", sessionId, kind: "plan", summary: "Cleanup", allowedDecisions: ["approve", "reject"], allowedPermissionModes: ["ask", "auto"] };
  agent.pendingApprovals = () => [item];
  agent.pendingInputRequests = () => [];
  const host = f.workspaceDeps.getHost();
  const call = host.call.bind(host);
  host.call = async (method, params) => method === "plans.pending"
    ? { plans: [{ ...item, status: "pending", markdown: "Move receipts to Finance" }] } : call(method, params);
  const send = (body, extra = {}, sub = "/approvals") => f.workspace.handle({
    path: "/v1/sessions/" + sessionId + sub, deviceId: "phone", desktopLink: true,
    mobileControl: true, modeControl: true, query: new URLSearchParams(),
    method: body ? "POST" : "GET", body: body ?? {}, ...extra,
  }, null);
  const chat = await send(null, {}, "");
  assert.equal(chat.waiting, "approval");
  const task = async () => {
    const page = await send({ action: "activity" }, { path: "/v1/workbench" });
    return page.items.find(row => row.id === sessionId);
  };
  assert.equal((await task()).reason, "approval");
  assert.equal(chat.session.readOnly, true);
  assert.ok(chat.review);
  assert.equal((await send(null, { modeControl: false }, "")).review, undefined);
  await assert.rejects(send({ mode: "auto" }, {}, "/permissions"));
  await assert.rejects(send({ text: "ordinary message" }, {}, "/turns"));
  assert.match((await send()).items[0].summary, /Move receipts to Finance/);
  const approve = { approvalId: item.id, decision: "approve", permissionMode: "ask" };
  await assert.rejects(send(approve, { mobileControl: false }), e => e.status === 403);
  await assert.rejects(send(approve, { modeControl: false }));
  await assert.rejects(send({ ...approve, permissionMode: "auto" }), e => e.status === 403);
  await assert.rejects(send({ ...approve, decision: "allow-once" }));
  await assert.rejects(send(approve, { requireActive() { throw Error("revoked"); } }), /revoked/);
  agent.respondApproval = async (principal, value) => {
    assert.equal(principal.subject, "desktop-link:phone");
    assert.equal(value.permissionMode, "ask");
    assert.equal(value.decision, "approve");
    agent.pendingApprovals = () => [];
    return { status: "resolved" };
  };
  await send(approve);
  await assert.rejects(send(approve));
  const questions = [{ id: "q1:0", question: "Format?", options: ["PDF", "Word"], multiSelect: false }];
  const input = { id: "q1", sessionId, questions };
  agent.pendingInputRequests = () => [{ input }];
  assert.equal((await send(null, {}, "")).waiting, "input");
  assert.equal((await task()).reason, "input");
  assert.deepEqual((await send()).inputs, [{ id: input.id, questions }]);
  const answer = { inputId: "q1", answers: [["PDF"]] };
  await assert.rejects(send({ ...answer, answers: [] }));
  await assert.rejects(send({ ...answer, answers: [["PDF", "Word"]] }));
  await assert.rejects(send(answer, { desktopLink: false }));
  await assert.rejects(send(answer, { requireActive() { throw Error("revoked"); } }), /revoked/);
  agent.respondInput = async (principal, value) => {
    assert.equal(principal.subject, "desktop-link:phone");
    assert.deepEqual(value.answers, answer.answers);
    agent.pendingInputRequests = () => [];
    return { status: "resolved", inputId: value.inputId };
  };
  await send(answer);
  await assert.rejects(send(answer));
  assert.equal((await task())?.reason, undefined);
});

test("account control previews the command and file target without unrelated arguments or credentials", async t => {
  const f = desktop();
  t.after(() => f.workspace.dispose());
  const sessionId = "s-a1";
  const bridge = f.workspaceDeps.getBridge();
  const permissions = [
    { requestId: "shell", sessionId, toolName: "Bash", argsPreview: { command: "echo token=sample-secret", extra: "private value" } },
    { requestId: "write", sessionId, toolName: "Write", argsPreview: { path: "/work/a/report.txt", content: "private value" } },
  ];
  bridge.pendingInteractiveRequests = async () => ({ permissions, asks: [] });
  bridge.agentHost.pendingApprovals = () => permissions.map(p => ({
    id: p.requestId, kind: "tool", sessionId, toolName: p.toolName, summary: "Review operation", allowedDecisions: ["allow-once", "deny"],
  }));
  const result = await f.workspace.handle({ method: "GET", deviceId: "phone", desktopLink: true,
    path: "/v1/sessions/s-a1/approvals", query: new URLSearchParams(), body: {}, mobileControl: true }, null);
  assert.match(result.items[0].summary, /echo token=/);
  assert.match(result.items[1].summary, /report\.txt/);
  assert.doesNotMatch(JSON.stringify(result), /sample-secret|private value|\/work\/a/);
  const lan = await f.workspace.handle({ method: "GET", deviceId: "phone", path: "/v1/sessions/s-a1/approvals",
    query: new URLSearchParams(), body: {}, mobileControl: true }, null);
  assert.deepEqual(lan.items, result.items);
});
