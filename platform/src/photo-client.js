// Founder-only photo UX: resize and re-encode pixels, removing original metadata.
export function stripJpegMetadata(bytes){
  if(bytes[0]!==255||bytes[1]!==216)throw Error("Invalid encoded photo.");
  const parts=[bytes.subarray(0,2)];let at=2;
  while(at<bytes.length-2){
    const start=at;
    if(bytes[at++]!==255)throw Error("Invalid JPEG marker.");
    while(bytes[at]===255)at++;
    const marker=bytes[at++];
    if(marker===0xda){parts.push(bytes.subarray(start));return new Blob(parts,{type:"image/jpeg"});}
    if(at+2>bytes.length)throw Error("Invalid JPEG segment.");
    const len=bytes[at]*256+bytes[at+1];
    if(len<2||at+len>bytes.length)throw Error("Invalid JPEG segment length.");
    // Canvas encoders sometimes add ICC or JFIF segments. The canvas pixels
    // are already sRGB; discard all APP and comment segments explicitly.
    if(!(marker>=0xe0&&marker<=0xef)&&marker!==0xfe)parts.push(bytes.subarray(start,at+len));
    at+=len;
  }
  throw Error("JPEG scan missing.");
}
export function photoForm() {
  const form=document.getElementById("photo-form"),input=document.getElementById("photo_file"),status=document.getElementById("photo-status");
  if(!form||!input||!status)return;
  form.addEventListener("submit",async event=>{
    event.preventDefault();
    const file=input.files?.[0],button=form.querySelector("button[type=submit]");
    if(!file)return;
    button.disabled=true;status.textContent="Preparing JPEG…";
    let image;
    try{
      if(file.size>2*1024*1024||!["image/jpeg","image/png","image/webp"].includes(file.type))throw Error("Choose a JPEG, PNG or WebP under 2 MB.");
      image=await createImageBitmap(file);
      if(image.width*image.height>24000000)throw Error("Image dimensions are too large.");
      const scale=Math.min(1,600/Math.max(image.width,image.height));
      const canvas=document.createElement("canvas");canvas.width=Math.max(1,Math.round(image.width*scale));canvas.height=Math.max(1,Math.round(image.height*scale));
      const context=canvas.getContext("2d");context.fillStyle="#ffffff";context.fillRect(0,0,canvas.width,canvas.height);context.drawImage(image,0,0,canvas.width,canvas.height);
      const encoded=await new Promise(resolve=>canvas.toBlob(resolve,"image/jpeg",0.85));
      const blob=encoded?stripJpegMetadata(new Uint8Array(await encoded.arrayBuffer())):null;
      if(!blob||blob.size>262144)throw Error("Unable to prepare a JPEG under 256 KB.");
      const transfer=new DataTransfer();transfer.items.add(new File([blob],"pharmacist.jpg",{type:"image/jpeg"}));input.files=transfer.files;
      status.textContent="Uploading new photograph…";form.submit();
    }catch(error){status.textContent=error instanceof Error?error.message:"Unable to process this picture.";button.disabled=false;}
    finally{image?.close();}
  });
}
export const PHOTO_JS=stripJpegMetadata.toString()+"\n"+photoForm.toString()+"\nphotoForm();";
