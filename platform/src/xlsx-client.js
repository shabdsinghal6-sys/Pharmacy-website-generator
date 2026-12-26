// Browser-only XLSX import. The server still validates the resulting CSV and
// the database validates every staged row. No spreadsheet formulas are executed.
export async function readXlsx(bytes, parseXml = (s) => new DOMParser().parseFromString(s,"application/xml")) {
  const MAX = 2*1024*1024, MAX_RAW = 12*1024*1024;
  if (!(bytes instanceof Uint8Array) || bytes.length > MAX || bytes.length < 22) throw Error("Invalid or oversized XLSX.");
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const u16=i=>view.getUint16(i,true),u32=i=>view.getUint32(i,true);
  const decode=b=>new TextDecoder("utf-8",{fatal:true}).decode(b);
  let end=-1;
  for(let i=bytes.length-22;i>=Math.max(0,bytes.length-65557);i--) {
    if(u32(i)===0x06054b50 && i+22+u16(i+20)===bytes.length){end=i;break;}
  }
  if(end<0 || u16(end+4)||u16(end+6)||u16(end+8)!==u16(end+10)) throw Error("Invalid or multi-volume ZIP.");
  const count=u16(end+10),cdSize=u32(end+12),cdStart=u32(end+16);
  if(!count||count>128||cdStart+cdSize!==end) throw Error("Unsupported XLSX archive.");
  const entries=new Map(),ranges=[];let pos=cdStart,total=0;
  for(let k=0;k<count;k++){
    if(pos+46>end||u32(pos)!==0x02014b50) throw Error("Invalid ZIP directory.");
    const flags=u16(pos+8),method=u16(pos+10),crc=u32(pos+16),compressed=u32(pos+20),raw=u32(pos+24),n=u16(pos+28),x=u16(pos+30),c=u16(pos+32),offset=u32(pos+42);
    if(pos+46+n+x+c>end||(flags&0x2041)||![0,8].includes(method)||u16(pos+34)!==0||raw>MAX_RAW||compressed>MAX||raw>Math.max(100000,compressed*250)) throw Error("Unsafe ZIP entry.");
    const name=decode(bytes.subarray(pos+46,pos+46+n));
    if(!name||!/^[A-Za-z0-9_.\/\[\]-]+$/.test(name)||name.startsWith("/")||name.split("/").includes("..")||entries.has(name)) throw Error("Unsafe or duplicate ZIP filename.");
    if(/vbaProject|externalLinks|embeddings|activeX|\.bin$/i.test(name)) throw Error("Macros, embedded objects and external links are not allowed.");
    if(offset+30>cdStart||u32(offset)!==0x04034b50||u16(offset+6)!==flags||u16(offset+8)!==method) throw Error("Invalid ZIP local header.");
    const localNameLength=u16(offset+26),start=offset+30+localNameLength+u16(offset+28);
    if(start+compressed>cdStart||decode(bytes.subarray(offset+30,offset+30+localNameLength))!==name) throw Error("Invalid ZIP entry bounds.");
    if(ranges.some(([a,b])=>offset<b&&start+compressed>a)) throw Error("Overlapping ZIP entries.");
    ranges.push([offset,start+compressed]);total+=raw;
    if(total>MAX_RAW) throw Error("XLSX expands beyond the safe limit.");
    entries.set(name,{method,compressed,raw,start,crc});
    pos+=46+n+x+c;
  }
  if(pos!==end) throw Error("Invalid ZIP directory length.");
  function checkCrc(data, expected) {
    let crc=0xffffffff;
    for(const b of data){crc^=b;for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}
    if(((crc^0xffffffff)>>>0)!==expected)throw Error("ZIP checksum mismatch.");
  }
  async function read(name) {
    const entry=entries.get(name);if(!entry) throw Error("Required workbook data missing.");
    const packed=bytes.subarray(entry.start,entry.start+entry.compressed);
    if(entry.method===0){if(packed.length!==entry.raw)throw Error("ZIP length mismatch.");checkCrc(packed,entry.crc);return decode(packed);}
    const reader=new Blob([packed]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
    let size=0;const chunks=[];
    try{
      while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>entry.raw||size>MAX_RAW)throw Error("Excessive ZIP expansion.");chunks.push(value);}
    }finally{await reader.cancel().catch(()=>{});}
    if(size!==entry.raw)throw Error("ZIP length mismatch.");
    const out=new Uint8Array(size);let at=0;for(const chunk of chunks){out.set(chunk,at);at+=chunk.length;}checkCrc(out,entry.crc);return decode(out);
  }
  function xml(source){
    if(/<!DOCTYPE|<!ENTITY/i.test(source))throw Error("XML DTDs and entities are prohibited.");
    const doc=parseXml(source);
    if(!doc?.documentElement||doc.getElementsByTagName("parsererror").length)throw Error("Malformed workbook XML.");
    return doc;
  }
  const all=(doc,name)=>Array.from(doc.getElementsByTagNameNS("*",name));
  for(const name of entries.keys())if(name.endsWith(".rels")){
    const doc=xml(await read(name));
    if(all(doc,"Relationship").some(r=>r.getAttribute("TargetMode")?.toLowerCase()==="external"))throw Error("External workbook links are prohibited.");
  }
  const types=xml(await read("[Content_Types].xml"));
  if(all(types,"Override").some(x=>/macroEnabled|vbaProject/i.test(x.getAttribute("ContentType")||"")))throw Error("Macro-enabled workbooks are prohibited.");
  const book=xml(await read("xl/workbook.xml"));
  if(all(book,"sheet").length!==1)throw Error("Use a workbook with exactly one inventory worksheet.");
  const sheetId=all(book,"sheet")[0].getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships","id");
  const rel=xml(await read("xl/_rels/workbook.xml.rels"));
  const target=all(rel,"Relationship").find(x=>x.getAttribute("Id")===sheetId&&x.getAttribute("Type")?.endsWith("/worksheet"))?.getAttribute("Target");
  if(!target)throw Error("Worksheet relationship missing.");
  const path=target.startsWith("/")?target.slice(1):"xl/"+target;
  if(!/^xl\/worksheets\/[A-Za-z0-9_-]+\.xml$/.test(path))throw Error("Unsupported worksheet path.");
  let shared=[];
  if(entries.has("xl/sharedStrings.xml")){
    shared=all(xml(await read("xl/sharedStrings.xml")),"si").map(si=>all(si,"t").map(t=>t.textContent).join(""));
    if(shared.length>30000)throw Error("Too many shared strings.");
  }
  const sheet=xml(await read(path));
  if(all(sheet,"f").length||all(sheet,"mergeCell").length)throw Error("Formulas and merged cells are not supported. Paste values into a new sheet.");
  const rows=all(sheet,"row");
  if(rows.length>5001)throw Error("At most 5,000 medicine rows are allowed.");
  const matrix=[];
  for(const row of rows){
    const cells=all(row,"c"),values=[],used=new Set();
    for(const cell of cells){
      const ref=cell.getAttribute("r")||"",m=/^([A-Z]{1,2})[1-9]\d*$/.exec(ref);
      if(!m)throw Error("Unsupported cell reference.");
      const column=[...m[1]].reduce((n,ch)=>n*26+ch.charCodeAt(0)-64,0)-1;
      if(column>=32||used.has(column))throw Error("Too many or duplicate columns.");used.add(column);
      const type=cell.getAttribute("t")||"n",v=all(cell,"v")[0]?.textContent||"";
      if(type==="s"){
        if(!/^\d+$/.test(v)||Number(v)>=shared.length)throw Error("Invalid shared string index.");
        values[column]=shared[Number(v)];
      }else if(type==="inlineStr")values[column]=all(cell,"t").map(t=>t.textContent).join("");
      else if(type==="n"||type==="str")values[column]=v;
      else throw Error("Unsupported cell type; use plain text and integers.");
      if(values[column].length>1000)throw Error("Cell is too long.");
    }
    if(values.some(v=>v?.trim()))matrix.push(values);
  }
  if(matrix.length<2)throw Error("Include headers and at least one medicine.");
  const width=matrix[0].length;
  if(matrix.some(row=>row.length>width))throw Error("Rows exceed the header width.");
  const csv=matrix.map(row=>Array.from({length:width},(_,i)=>'"'+String(row[i]??"").replaceAll('"','""')+'"').join(",")).join("\n");
  if(new TextEncoder().encode(csv).length>MAX)throw Error("Converted inventory exceeds 2 MB.");
  return csv;
}

export function dashboardImport() {
  const form=document.getElementById("inventory-upload"),input=document.getElementById("csv_file"),status=document.getElementById("import-status");
  if(!form||!input||!status)return;
  input.accept=".csv,.xlsx";
  form.addEventListener("submit",async event=>{
    const file=input.files?.[0];
    if(!file||!file.name.toLowerCase().endsWith(".xlsx"))return;
    event.preventDefault();
    const button=form.querySelector("button[type=submit]");
    button.disabled=true;status.textContent="Reading Excel workbook…";
    try{
      if(file.size>2*1024*1024)throw Error("XLSX exceeds 2 MB.");
      const csv=await readXlsx(new Uint8Array(await file.arrayBuffer()));
      const transfer=new DataTransfer();
      transfer.items.add(new File([csv],"inventory.csv",{type:"text/csv"}));
      input.files=transfer.files;
      status.textContent="Workbook converted. Validating stock…";
      form.submit();
    }catch(error){status.textContent=error instanceof Error?error.message:"Unable to read this workbook.";button.disabled=false;}
  });
}

export const DASHBOARD_IMPORT_JS = readXlsx.toString()+"\n"+dashboardImport.toString()+"\ndashboardImport();";
