import test from "node:test";
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {deflateRawSync} from "node:zlib";
import {chromium} from "playwright-core";
import worker,{renderPublicHtml,renderDashboardHtml,founderListing,parseCsvSafe,validJpeg} from "../src/worker.js";
import {DASHBOARD_IMPORT_JS} from "../src/xlsx-client.js";
import {PHOTO_JS} from "../src/photo-client.js";

const pharmacy={id:"20000000-0000-0000-0000-000000000001",slug:"sunrise-rx",status:"active",public_profile:{pharmacy_name:"Sunrise Medical",address:"Lucknow",pharmacist_name:"Demo Pharmacist"},active_inventory_version_id:"10000000-0000-0000-0000-000000000001"};
const inventory=[{medicine_name:"Paracetamol",strength:"500mg",manufacturer:"Example Pharma",quantity:20},{medicine_name:"Cetirizine",strength:"10mg",manufacturer:"Example Labs",quantity:10}];
const env={FALLBACK_HOST:"portal.example",SUPABASE_URL:"https://supabase.example",SUPABASE_ANON_KEY:"ci-only"};
function crc32(data){let crc=0xffffffff;for(const b of data){crc^=b;for(let j=0;j<8;j++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}return (crc^0xffffffff)>>>0;}
function zip(entries){
  const pieces=[],directory=[];let offset=0;
  for(const [name,text] of Object.entries(entries)){
    const fname=Buffer.from(name),raw=Buffer.from(text),packed=deflateRawSync(raw),crc=crc32(raw);
    const local=Buffer.alloc(30);local.writeUInt32LE(0x04034b50);local.writeUInt16LE(20,4);local.writeUInt16LE(8,8);local.writeUInt32LE(crc,14);local.writeUInt32LE(packed.length,18);local.writeUInt32LE(raw.length,22);local.writeUInt16LE(fname.length,26);
    const entry=Buffer.alloc(46);entry.writeUInt32LE(0x02014b50);entry.writeUInt16LE(20,4);entry.writeUInt16LE(20,6);entry.writeUInt16LE(8,10);entry.writeUInt32LE(crc,16);entry.writeUInt32LE(packed.length,20);entry.writeUInt32LE(raw.length,24);entry.writeUInt16LE(fname.length,28);entry.writeUInt32LE(offset,42);
    pieces.push(local,fname,packed);directory.push(entry,fname);offset+=local.length+fname.length+packed.length;
  }
  const central=Buffer.concat(directory),end=Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);end.writeUInt16LE(Object.keys(entries).length,8);end.writeUInt16LE(Object.keys(entries).length,10);end.writeUInt32LE(central.length,12);end.writeUInt32LE(offset,16);
  return Buffer.concat([...pieces,central,end]);
}
function workbook(formula=false,external=false){
  const ns="http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const relns="http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const cell=(ref,value)=>'<c r="'+ref+'" t="inlineStr"><is><t>'+value+'</t></is></c>';
  const header=["medicine_name","strength","manufacturer","quantity"].map((v,i)=>cell("ABCD"[i]+"1",v)).join("");
  const row=cell("A2","Paracetamol")+cell("B2","500mg")+cell("C2","Example Pharma")+(formula?'<c r="D2"><f>10+10</f><v>20</v></c>':'<c r="D2"><v>20</v></c>');
  return zip({
    "[Content_Types].xml":'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>',
    "xl/workbook.xml":'<workbook xmlns="'+ns+'" xmlns:r="'+relns+'"><sheets><sheet name="Inventory" sheetId="1" r:id="rId1"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels":'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="'+relns+'/worksheet" Target="worksheets/sheet1.xml"/>'+(external?'<Relationship Id="rId2" Type="x" Target="https://example.org" TargetMode="External"/>':'')+'</Relationships>',
    "xl/worksheets/sheet1.xml":'<worksheet xmlns="'+ns+'"><sheetData><row r="1">'+header+'</row><row r="2">'+row+'</row></sheetData></worksheet>'
  });
}
test("responsive pages, Excel conversion and pharmacist photo normalization",async()=>{
  let uploaded=null,photo=null;
  const server=createServer(async(req,res)=>{
    try{
      if(req.method==="POST"){
        const chunks=[];for await(const chunk of req)chunks.push(chunk);
        const request=new Request("https://portal.example"+req.url,{method:"POST",headers:req.headers,body:Buffer.concat(chunks)});
        const form=await request.formData();
        if(req.url==="/dashboard/upload")uploaded=parseCsvSafe(await form.get("csv_file").text());
        if(req.url==="/dashboard/founder/photo")photo=new Uint8Array(await form.get("photo_file").arrayBuffer());
        res.end("Uploaded");return;
      }
      let html,contentType="text/html; charset=utf-8";
      if(req.url==="/owner")html=renderDashboardHtml(pharmacy,inventory,[],"",false,"csrf");
      else if(req.url==="/founder")html=founderListing([pharmacy],"csrf");
      else if(req.url==="/dashboard/import.js"){html=DASHBOARD_IMPORT_JS;contentType="application/javascript";}
      else if(req.url==="/dashboard/photo.js"){html=PHOTO_JS;contentType="application/javascript";}
      else if(req.url==="/public.js"||req.url==="/public.css"){
        const response=await worker.fetch(new Request("https://portal.example"+req.url),env);html=await response.text();contentType=response.headers.get("content-type");
      }else {
        // Exercise the actual Worker response and production CSP instead of a permissive mock.
        const previousFetch=globalThis.fetch;
        try{
          globalThis.fetch=async()=>Response.json({slug:pharmacy.slug,public_profile:pharmacy.public_profile,inventory,active_updated_at:"2026-12-26"});
          const response=await worker.fetch(new Request("https://portal.example/p/"+pharmacy.slug),env);
          assert.equal(response.status,200);
          res.setHeader("Content-Type",response.headers.get("content-type"));
          res.setHeader("Content-Security-Policy",response.headers.get("content-security-policy"));
          res.end(await response.text());return;
        }finally{globalThis.fetch=previousFetch;}
      }
      res.setHeader("Content-Type",contentType);
      res.setHeader("Content-Security-Policy","default-src 'none'; style-src 'unsafe-inline' 'self'; script-src 'self'; img-src 'self' data: blob:; form-action 'self'; connect-src 'self'");
      res.end(html);
    }catch(error){res.statusCode=500;res.end(String(error));}
  });
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  let browser;
  try{
    browser=await chromium.launch({headless:true});
    const page=await browser.newPage({viewport:{width:390,height:844}});
    const base="http://127.0.0.1:"+server.address().port;
    for(const route of ["/","/owner","/founder"]){
      await page.goto(base+route);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),"horizontal viewport overflow "+route);
      assert.equal(await page.locator("h1").count(),1);
    }
    await page.goto(base+"/");
    assert.equal(await page.evaluate(()=>getComputedStyle(document.body).backgroundColor),"rgb(244, 247, 251)","public CSS must load under actual CSP");
    assert.equal(await page.locator(".hero").evaluate(el=>getComputedStyle(el).borderRadius),"16px");
    await page.locator("#search").fill("Cetirizine");
    await page.waitForFunction(()=>document.querySelector("#result-count").textContent==="1 item(s)");
    assert.match(await page.locator("#inventory-body").innerText(),/Cetirizine/);
    assert.doesNotMatch(await page.locator("#inventory-body").innerText(),/Paracetamol/);
    await page.goto(base+"/owner");
    await page.locator("#csv_file").setInputFiles({name:"formula.xlsx",mimeType:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",buffer:workbook(true)});
    await page.getByRole("button",{name:"Preview changes"}).click();
    await page.waitForFunction(()=>document.querySelector("#import-status").textContent.includes("Formulas"));
    await page.locator("#csv_file").setInputFiles({name:"external.xlsx",mimeType:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",buffer:workbook(false,true)});
    await page.getByRole("button",{name:"Preview changes"}).click();
    await page.waitForFunction(()=>document.querySelector("#import-status").textContent.includes("External"));
    await page.locator("#csv_file").setInputFiles({name:"valid.xlsx",mimeType:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",buffer:workbook()});
    await Promise.all([page.waitForURL("**/dashboard/upload"),page.getByRole("button",{name:"Preview changes"}).click()]);
    assert.equal(uploaded.rows[0].quantity,20);
    await page.goto(base+"/founder");
    const png=await page.evaluate(()=>{const c=document.createElement("canvas");c.width=32;c.height=32;const x=c.getContext("2d");x.fillStyle="green";x.fillRect(0,0,32,32);return c.toDataURL("image/png").split(",")[1];});
    const form=page.locator("#photo-form");
    await form.locator("select").selectOption(pharmacy.id);
    await form.locator("#photo_file").setInputFiles({name:"demo.png",mimeType:"image/png",buffer:Buffer.from(png,"base64")});
    await form.locator("input[type=checkbox]").check();
    await Promise.all([page.waitForURL("**/dashboard/founder/photo"),form.getByRole("button",{name:"Publish photograph"}).click()]);
    assert.ok(validJpeg(photo),"browser normalized JPEG must pass server guard");
  }finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
});
