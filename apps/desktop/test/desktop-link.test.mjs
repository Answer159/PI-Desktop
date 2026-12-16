import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { desktop } from "./helpers/lan-webui-fixture.mjs";
const { createDesktopLink } = await import("../electron/main/mixai/desktop-link.ts");

// A one-pixel JPEG.
  const photo = "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==";

test("account binding delivers only supported local conversations and forgets revoked credentials", async t => {
  const root = mkdtempSync(join(tmpdir(), "pi-remote-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const fixture = desktop(root);
  const secret = "a".repeat(64);
  const session = { user: { id: 1, email: "owner" }, access: "access", sid: "sid", cookie: "cookie", expiresAt: Date.now()+60000 };
  const values = new Map([["mixai:imixai.xyz:session:v1", JSON.stringify(session)]]);
  const groups = [];
  const host = { async call(method, args) {
    if (method === "secrets.getForRuntime") return {value: values.get(args.secretRef)};
    if (method === "secrets.set") return values.set(args.secretRef,args.value);
    if (method === "secrets.delete") return values.delete(args.secretRef);
    if (method === "project.groups.list") return { groups };
    if (method === "project.group.create") {
      const group = { id: "new-" + groups.length, primaryPath: args.folders[0] };
      groups.push(group); return { group };
    }
    throw new Error(method);
  }};
  const commands = [
    {id:"roots",command:{op:"directories"}},
    {id:"bad",command:{op:"open_project",project:"not-an-issued-id"}},
    {id:"transcript",command:{op:"conversation",session:"s-a1"}},
    {id:"projects",command:{op:"projects"}},
    {id:"unsafe",command:{op:"send",session:"s-a1",text:"unsafe",input:{images:["../../file"]}}},
    {id:"large",command:{op:"send",session:"s-a1",text:"large",input:{images:[photo.repeat(300)]}}},
    {id:"chat",command:{op:"send",session:"s-a1",text:"Analyze the code",input:{images:[photo]}}},
    {id:"running",command:{op:"conversation",session:"s-a1"}},
    {id:"stale",command:{op:"interrupt",session:"s-a1",input:{turnId:"old-turn"}}},
    {id:"interrupt",command:{op:"interrupt",session:"s-a1",input:{turnId:"run-turn-1"}}},
    {id:"other",command:{op:"shell",text:"unavailable"}},
  ];
  const replies = new Map();
  t.mock.method(globalThis,"fetch",async (url,options) => {
    const path = new URL(url).pathname;
    if (path === "/api/user/desktops") {
      assert.equal(options.headers.get("Authorization"),"Bearer access");
      return Response.json({success:true,data:{id:"device",secret}});
    }
    assert.equal(path,"/api/desktop/exchange");
    assert.equal(options.headers.Authorization,"Bearer "+secret);
    const body = JSON.parse(options.body);
    if (body.id) replies.set(body.id,body);
    if (body.id === "roots") {
      const project = body.result.items[0].id;
      commands.unshift({id:"expand",command:{op:"directories",project}}, {id:"open",command:{op:"open_project",project}}, {id:"reuse",command:{op:"open_project",project}});
    }
    if (!commands.length) return new Response(null,{status:401});
    return Response.json({success:true,data:commands.shift()});
  });
  const link = createDesktopLink(()=>host,fixture.workspace,()=>{});
  t.after(()=>{link.dispose();fixture.workspace.dispose()});
  await link.set(true);
  const until = Date.now()+5000;
  while (link.view().bound && Date.now()<until) await sleep(20);
  assert.equal(link.view().bound,false);
  assert.equal(values.has("mixai:desktop-link:v1"),false);
  assert.ok(replies.get("roots").result.items.length > 0);
  assert.ok(Array.isArray(replies.get("expand").result.items));
  assert.deepEqual(replies.get("open").result, {id:"new-0"});
  assert.deepEqual(replies.get("reuse").result, {id:"new-0"});
  assert.equal(groups.length, 1);
  assert.equal(replies.get("bad").error,"INVALID_PROJECT");
  assert.ok(replies.get("transcript").result.messages.items.every(m => m.role === "user" || m.role === "assistant"));
  assert.ok(replies.get("projects").result.items.some(item=>item.id==="g-a"));
  assert.equal(replies.get("transcript").result.supportsImages, true);
  assert.equal(replies.get("unsafe").error, "INVALID_ARGUMENT");
  assert.equal(replies.get("large").error, "INVALID_ARGUMENT");
  assert.equal(replies.get("chat").result.id,"turn-1");
  assert.equal(replies.get("running").result.activeTurnId, "run-turn-1");
  assert.equal(replies.get("stale").result.stopped, false);
  assert.equal(replies.get("interrupt").result.stopped, true);
  assert.equal(fixture.turns.length, 1);
  const [image] = fixture.turns[0].params.input.attachments;
  assert.match(image.path, /^attachments\/[a-f0-9]{64}$/);
  assert.equal(readFileSync(join(root, image.path), "base64"), photo);
  fixture.sessions[0].messages = [
    { id: "photo", role: "user", content: "Look", attachments: [
      { ...image, ref: image.path }, { ...image, ref: "../private.jpg" },
      { ...image, ref: "attachments/" + "0".repeat(64) },
    ] },
    { id: "reply", role: "assistant", content: "Done", attachments: [{ ...image, ref: image.path }] },
  ];
  const restored = await fixture.workspace.handle({
    method: "GET", path: "/v1/sessions/s-a1", query: new URLSearchParams(), body: {}, deviceId: "phone",
  }, null);
  assert.deepEqual(restored.messages.items, [
    { id: "photo", role: "user", text: "Look", images: [photo] },
    { id: "reply", role: "assistant", text: "Done" },
  ]);
  assert.equal(restored.modelLabel, "swift-chat");
  assert.equal(replies.get("other").error,"INVALID_OPERATION");
});

test("remote video is reassembled, confined to its session and downloadable from history", async t => {
  const root = mkdtempSync(join(tmpdir(), "pi-remote-video-"));
  const fixture = desktop(root);
  t.after(() => { fixture.workspace.dispose(); rmSync(root, { recursive: true, force: true }); });
  const request = (op, body, session = "s-a1", deviceId = "phone") => fixture.workspace.handle({
    path: "/v1/sessions/" + session + (op ? "/" + op : ""), deviceId,
    method: op ? "POST" : "GET", body, query: new URLSearchParams(),
  }, null);
  const bytes = Buffer.concat([Buffer.from("000000186674797069736f6d", "hex"), Buffer.alloc(80000, 5)]);
  const size = bytes.length;
  const {id, offset} = await request("video_upload", { size, offset: 0, data: bytes.subarray(0,65536).toString("base64") });
  const last = { id, size, offset, data: bytes.subarray(65536).toString("base64") };
  await assert.rejects(request("video_upload", last, "s-a1", "other"), { code: "INVALID_ARGUMENT" });
  await assert.rejects(request("video_upload", last, "s-b1"), { code: "INVALID_ARGUMENT" });
  await request("video_upload", last);
  const turn = { text: "test", video: { id, preview: photo, name: "clip.mp4" } };
  await request("turns", turn);
  await assert.rejects(request("turns", turn), { code: "INVALID_ARGUMENT" });
  const [file] = fixture.turns[0].params.input.attachments;
  assert.equal(file.kind, "file");
  fixture.sessions[0].messages = [{id:"user", role:"user", content:"test", attachments:[{...file, ref:file.path}]}];
  const {video} = (await request("", {})).messages.items[0];
  assert.equal(video.preview, photo);
  assert.equal(video.name, "clip.mp4");
  await assert.rejects(request("video_download",{id:video.id,offset:0},"s-b1"), {code:"FORBIDDEN"});
  await assert.rejects(request("video_download",{id:"../private",offset:0}), {code:"INVALID_ARGUMENT"});
  assert.deepEqual(Buffer.from((await request("video_download",{id:video.id,offset:0})).data,"base64"), bytes);
});
