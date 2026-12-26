import test from "node:test";
import assert from "node:assert/strict";
import worker, {parseCsvSafe,renderPublicHtml} from "../src/worker.js";

const env={SUPABASE_URL:"https://database.example",SUPABASE_ANON_KEY:"test-placeholder",FALLBACK_HOST:"portal.example"};
const header="medicine_name,strength,manufacturer,quantity\n";
test("CSV supports escaped quotes and quoted commas",()=>{
  const r=parseCsvSafe(header+'"Medicine, A",500mg,"Acme ""Labs""",12\r\n');
  assert.equal(r.rows[0].medicine_name,"Medicine, A");
  assert.equal(r.rows[0].manufacturer,'Acme "Labs"');
});
test("rejects malformed, duplicate and unsafe CSV",()=>{
  for(const row of ['"A"x,1mg,B,2','A"b,1mg,B,2','A,1mg,B,2,extra','A,1mg,B,-1','=A,1mg,B,2','<b>A</b>,1mg,B,2','A,1mg,B,2\n a,1mg,b,3','"A,1mg,B,2']){
    assert.ok(parseCsvSafe(header+row).error,row);
  }
  assert.ok(parseCsvSafe(header+"A,1mg,B,1000001").error);
  assert.ok(parseCsvSafe("medicine_name,strength,manufacturer,quantity,quantity\nA,1,B,1,1").error);
});
test("public markup renders escaped stock without JS and keeps search accessible",()=>{
  const html=renderPublicHtml({slug:"demo",public_profile:{pharmacy_name:"<script>x</script>"},inventory:[{medicine_name:"<img>",strength:"1",manufacturer:"B",quantity:2}]});
  assert.ok(html.includes("&lt;script&gt;"));
  assert.ok(html.includes("&lt;img&gt;"));
  assert.ok(!html.includes("<img>"));
  assert.ok(html.includes('aria-live="polite"'));
});
test("dashboard is restricted to configured host and uses secure cookies",async()=>{
  const denied=await worker.fetch(new Request("https://other.example/dashboard"),env);
  assert.equal(denied.status,404);
  const login=await worker.fetch(new Request("https://portal.example/dashboard"),env);
  assert.equal(login.status,200);
  assert.match(login.headers.get("set-cookie"),/__Host-pharmacy_csrf=.*HttpOnly; Secure; SameSite=Strict/);
  assert.match(login.headers.get("cache-control"),/no-store/);
});
test("mutating routes reject cross-origin and invalid CSRF",async()=>{
  const body=new URLSearchParams({csrf_token:"bad"});
  for(const origin of ["https://evil.example","https://portal.example"]){
    const res=await worker.fetch(new Request("https://portal.example/dashboard/logout",{method:"POST",headers:{origin,cookie:"__Host-pharmacy_csrf=good"},body}),env);
    assert.equal(res.status,403);
  }
});
test("oversized form rejected before upstream calls",async()=>{
  const res=await worker.fetch(new Request("https://portal.example/dashboard/login",{method:"POST",headers:{origin:"https://portal.example"},body:"x".repeat(17000)}),env);
  assert.equal(res.status,413);
});
test("publish requires confirmation and delegates to database RPC",async()=>{
  const original=globalThis.fetch;
  let called=0;
  globalThis.fetch=async(url,options)=>{
    called++;
    assert.match(String(url),/\/rpc\/confirm_owner_inventory$/);
    assert.equal(JSON.parse(options.body).p_confirm_deletions,true);
    return Response.json({ok:true});
  };
  try{
    const form={csrf_token:"good",draft_id:"12345678-1234-1234-1234-123456789012",confirm_publish:"on",confirm_mass_deletion:"on"};
    const res=await worker.fetch(new Request("https://portal.example/dashboard/publish",{method:"POST",headers:{origin:"https://portal.example",cookie:"__Host-pharmacy_csrf=good; __Host-sb_access_token=test"},body:new URLSearchParams(form)}),env);
    assert.equal(res.status,303);
    assert.equal(called,1);
  }finally{globalThis.fetch=original;}
});

test("dashboard rate protection fails closed and returns 429 on limit",async()=>{
  const request=()=>new Request("https://portal.example/dashboard/login",{method:"POST",headers:{origin:"https://portal.example","CF-Connecting-IP":"192.0.2.10"},body:"test"});
  const absent=await worker.fetch(request(),{...env,REQUIRE_RATE_LIMITS:"true"});
  assert.equal(absent.status,503);
  let key;
  const limited=await worker.fetch(request(),{...env,AUTH_RATE:{limit:async args=>{key=args.key;return {success:false};}}});
  assert.equal(limited.status,429);
  assert.equal(key,"192.0.2.10");
});
test("custom domains use hostname RPC, fallback uses slug RPC",async()=>{
  const old=globalThis.fetch,paths=[];
  globalThis.fetch=async(url,options)=>{paths.push([String(url),JSON.parse(options.body)]);return Response.json({slug:"demo",public_profile:{pharmacy_name:"Demo"},inventory:[]});};
  try{
    const publicResponse=await worker.fetch(new Request("https://portal.example/p/demo"),env);
    assert.equal(publicResponse.status,200);
    assert.match(publicResponse.headers.get("content-security-policy"),/style-src 'self';/);
    assert.equal((await worker.fetch(new Request("https://demo.example/"),env)).status,200);
    assert.equal((await worker.fetch(new Request("https://demo.example/p/other"),env)).status,404);
    assert.match(paths[0][0],/get_public_pharmacy$/);
    assert.equal(paths[0][1].p_slug,"demo");
    assert.match(paths[1][0],/get_public_pharmacy_by_host$/);
    assert.equal(paths[1][1].p_hostname,"demo.example");
  }finally{globalThis.fetch=old;}
});
