// A Supabase invitation/recovery redirect puts a short-lived token in the
// fragment. Remove it from the URL immediately; never put tokens into query strings.
export function setupPassword(){
  const form=document.getElementById("password-setup"),status=document.getElementById("setup-status");
  if(!form||!status)return;
  const params=new URLSearchParams(location.hash.slice(1));
  const token=params.get("access_token"),type=params.get("type");
  history.replaceState(null,"",location.pathname);
  if(!token||!["invite","recovery"].includes(type)){status.textContent="This setup link is missing or expired. Request a new invitation or reset link.";form.hidden=true;return;}
  form.addEventListener("submit",async event=>{
    event.preventDefault();
    const data=new FormData(form),button=form.querySelector("button");
    if(data.get("password")!==data.get("confirm_password")){status.textContent="Passwords do not match.";return;}
    button.disabled=true;data.set("access_token",token);
    try{
      const response=await fetch("/dashboard/setup",{method:"POST",body:data,credentials:"same-origin",redirect:"error"});
      if(!response.ok)throw Error("Password setup failed or link expired. Request a fresh link.");
      form.reset();form.hidden=true;status.textContent="Password updated. You can now sign in.";
    }catch(error){status.textContent=error.message;button.disabled=false;}
  });
}
export const PASSWORD_SETUP_JS=setupPassword.toString()+"\nsetupPassword();";
